import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, describe, it } from 'node:test';
import { TARGETS } from '../src/internal/targets.ts';

interface Manifest {
  name: string;
  version: string;
  description?: string;
  license?: string;
  author?: string;
  homepage?: string;
  repository?: unknown;
  os?: string[];
  cpu?: string[];
  libc?: string[];
  files?: string[];
  exports?: Record<string, unknown>;
  scripts?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  preferUnplugged?: boolean;
  publishConfig?: { access?: string };
}

const script = fileURLToPath(new URL('../scripts/platform-packages.mjs', import.meta.url));
const root = fileURLToPath(new URL('../../', import.meta.url));
const packageJson = fileURLToPath(new URL('../package.json', import.meta.url));
const windows = process.platform === 'win32';

// npm's trusted publishing compares the repository of a package with the workflow's.
const repository = { type: 'git', url: 'git+https://github.com/nforst/fagus.git', directory: 'node' };

const temp = mkdtempSync(join(tmpdir(), 'fagus-platform-packages-'));
after(() => rmSync(temp, { recursive: true, force: true }));

let count = 0;

function directory(): string {
  const path = join(temp, String(++count));
  mkdirSync(path);

  return path;
}

function run(...args: string[]): { status: number | null; stderr: string } {
  const result = spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });

  return { status: result.status, stderr: result.stderr };
}

function read(path: string): Manifest {
  return JSON.parse(readFileSync(path, 'utf8')) as Manifest;
}

/** A release directory with a stand-in for each binary, as `gh release download` leaves it. */
function releaseFiles(): string {
  const release = directory();
  for (const target of TARGETS) {
    writeFileSync(join(release, target.asset), `binary of ${target.triple}`);
  }
  writeFileSync(join(release, 'SHA256SUMS'), '');

  return release;
}

/** A built copy of this package at a version, with a stand-in for what the build makes. */
function builtPackage(version: string): string {
  const path = directory();
  writeFileSync(join(path, 'package.json'), JSON.stringify({ ...read(packageJson), version }, null, 2));
  writeFileSync(join(path, 'README.md'), '# fagus\n');
  mkdirSync(join(path, 'dist'));
  writeFileSync(join(path, 'dist', 'index.js'), 'export {};\n');

  return path;
}

function directoryOf(name: string): string {
  return name.replace(/^@[^/]+\//, '');
}

describe('platform-packages.mjs', () => {
  const version = '9.8.7-rc.1';

  it('makes a package for each target, with its binary', () => {
    const out = join(directory(), 'packages');
    const result = run(version, releaseFiles(), out, '--package', builtPackage(version));
    assert.equal(result.status, 0, result.stderr);

    assert.deepEqual(readdirSync(out).sort(), ['fagus', ...TARGETS.map((target) => directoryOf(target.package))].sort());
    for (const target of TARGETS) {
      const path = join(out, directoryOf(target.package));
      const manifest = read(join(path, 'package.json'));

      assert.equal(manifest.name, target.package);
      assert.equal(manifest.version, version);
      assert.deepEqual(manifest.os, [target.os]);
      assert.deepEqual(manifest.cpu, [target.cpu]);
      assert.deepEqual(manifest.libc, target.libc === undefined ? undefined : [target.libc]);
      assert.equal(manifest.license, 'MIT OR Apache-2.0');
      assert.deepEqual(manifest.repository, repository);
      assert.equal(manifest.preferUnplugged, true);
      assert.deepEqual(manifest.publishConfig, { access: 'public' });
      // The lookup resolves `<package>/package.json`, which an `exports` map must not hide.
      assert.ok(manifest.exports === undefined || manifest.exports['./package.json'] === './package.json');
      assert.ok(manifest.description !== undefined && manifest.author !== undefined && manifest.homepage !== undefined);

      const files = [target.binary, 'LICENSE-MIT', 'LICENSE-APACHE', 'THIRD-PARTY-NOTICES', 'README.md'];
      assert.deepEqual(manifest.files?.slice().sort(), files.slice().sort());
      assert.deepEqual(readdirSync(path).sort(), [...files, 'package.json'].sort());
      assert.equal(readFileSync(join(path, target.binary), 'utf8'), `binary of ${target.triple}`);
      if (!windows) {
        assert.equal(statSync(join(path, target.binary)).mode & 0o777, 0o755, target.package);
      }
      for (const name of ['LICENSE-MIT', 'LICENSE-APACHE', 'THIRD-PARTY-NOTICES']) {
        assert.ok(readFileSync(join(path, name)).equals(readFileSync(join(root, name))), name);
      }
      assert.match(readFileSync(join(path, 'README.md'), 'utf8'), /npm install fagus/);
    }
  });

  it('stages the package with the platform packages of exactly its version', () => {
    const out = join(directory(), 'packages');
    const built = builtPackage(version);
    const before = readFileSync(join(built, 'package.json'), 'utf8');
    const result = run(version, releaseFiles(), out, '--package', built);
    assert.equal(result.status, 0, result.stderr);

    const manifest = read(join(out, 'fagus', 'package.json'));
    assert.equal(manifest.name, 'fagus');
    assert.equal(manifest.version, version);
    assert.deepEqual(manifest.optionalDependencies, Object.fromEntries(TARGETS.map((target) => [target.package, version]).sort()));
    assert.deepEqual(Object.keys(manifest.optionalDependencies ?? {}), TARGETS.map((target) => target.package).sort());
    // The copy is built already; its prepack would look for the sources.
    assert.equal(manifest.scripts, undefined);
    assert.deepEqual(manifest.repository, repository);
    assert.deepEqual(readdirSync(join(out, 'fagus')).sort(), ['LICENSE-APACHE', 'LICENSE-MIT', 'README.md', 'dist', 'package.json']);
    assert.ok(existsSync(join(out, 'fagus', 'dist', 'index.js')));
    assert.ok(readFileSync(join(out, 'fagus', 'LICENSE-MIT')).equals(readFileSync(join(root, 'LICENSE-MIT'))));
    // The package itself stays as it is.
    assert.equal(readFileSync(join(built, 'package.json'), 'utf8'), before);
  });

  it('refuses a release that lacks a binary', () => {
    const release = releaseFiles();
    rmSync(join(release, 'fagus-x86_64-pc-windows-msvc.exe'));
    const out = join(directory(), 'packages');
    const result = run(version, release, out, '--package', builtPackage(version));

    assert.equal(result.status, 1);
    assert.match(result.stderr, /lacks fagus-x86_64-pc-windows-msvc\.exe/);
    assert.equal(existsSync(out), false);
  });

  it('refuses a package of another version', () => {
    const out = join(directory(), 'packages');
    const result = run(version, releaseFiles(), out, '--package', builtPackage('9.8.7'));

    assert.equal(result.status, 1);
    assert.match(result.stderr, /is at version 9\.8\.7, not 9\.8\.7-rc\.1/);
    assert.equal(existsSync(out), false);
  });

  it('refuses a package that is not built', () => {
    const built = builtPackage(version);
    rmSync(join(built, 'dist'), { recursive: true });
    const result = run(version, releaseFiles(), join(directory(), 'packages'), '--package', built);

    assert.equal(result.status, 1);
    assert.match(result.stderr, /npm run build/);
  });

  it('refuses a directory that holds files already', () => {
    const out = directory();
    writeFileSync(join(out, 'stale'), '');
    const result = run(version, releaseFiles(), out, '--package', builtPackage(version));

    assert.equal(result.status, 1);
    assert.match(result.stderr, /is not empty/);
  });

  it('tells how it is used', () => {
    assert.equal(run().status, 2);
    assert.equal(run(version, releaseFiles()).status, 2);
    assert.equal(run('--placeholder').status, 2);
  });

  it('makes placeholders for the nine names', () => {
    const out = join(directory(), 'placeholders');
    const result = run('--placeholder', out);
    assert.equal(result.status, 0, result.stderr);

    const names = ['fagus', ...TARGETS.map((target) => target.package)];
    assert.deepEqual(readdirSync(out).sort(), names.map(directoryOf).sort());
    for (const name of names) {
      const path = join(out, directoryOf(name));
      const manifest = read(join(path, 'package.json'));

      assert.equal(manifest.name, name);
      assert.equal(manifest.version, '0.0.0');
      assert.deepEqual(manifest.repository, repository);
      assert.equal(manifest.license, 'MIT OR Apache-2.0');
      assert.deepEqual(manifest.publishConfig, { access: 'public' });
      assert.equal(manifest.optionalDependencies, undefined);
      assert.deepEqual(readdirSync(path).sort(), ['README.md', 'package.json']);
      assert.match(readFileSync(join(path, 'README.md'), 'utf8'), /This name is reserved for/);
    }
  });
});
