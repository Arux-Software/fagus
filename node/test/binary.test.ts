import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { after, describe, it } from 'node:test';
import { EngineError } from '../src/errors.ts';
import { locateBinary, type Lookup } from '../src/internal/binary.ts';
import { isMusl, targetsFor, usesMusl } from '../src/internal/targets.ts';

const windows = process.platform === 'win32';
const name = windows ? 'fagus.exe' : 'fagus';

const root = mkdtempSync(join(tmpdir(), 'fagus-binary-'));
after(() => rmSync(root, { recursive: true, force: true }));

let count = 0;

/** A file in a new directory, executable unless said otherwise. */
function file(fileName = name, executable = true): string {
  const directory = join(root, String(++count));
  mkdirSync(directory);
  const path = join(directory, fileName);
  writeFileSync(path, '');
  chmodSync(path, executable ? 0o755 : 0o644);

  return path;
}

/** The installed packages by name, each a directory with its binary. */
function packages(...installed: [string, string, boolean?][]): (name: string) => string | undefined {
  const directories = new Map<string, string>();
  for (const [packageName, binary, executable] of installed) {
    const directory = join(root, String(++count), packageName);
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, 'package.json'), '{}');
    writeFileSync(join(directory, binary), '');
    chmodSync(join(directory, binary), executable === false ? 0o644 : 0o755);
    directories.set(packageName, directory);
  }

  return (packageName) => directories.get(packageName);
}

/** A lookup on Linux x64 with glibc, with nothing installed and an empty PATH. */
function linux(overrides: Lookup = {}): Lookup {
  return { env: {}, platform: 'linux', arch: 'x64', musl: false, resolvePackage: () => undefined, ...overrides };
}

describe('targets', () => {
  it('map each platform to the package of its binary', () => {
    const packageOf = (os: string, cpu: string, musl = false): string[] => targetsFor(os, cpu, musl).map((target) => target.package);

    assert.deepEqual(packageOf('darwin', 'arm64'), ['@nforst/fagus-darwin-arm64']);
    assert.deepEqual(packageOf('darwin', 'x64'), ['@nforst/fagus-darwin-x64']);
    assert.deepEqual(packageOf('win32', 'x64'), ['@nforst/fagus-win32-x64']);
    assert.deepEqual(packageOf('freebsd', 'x64'), ['@nforst/fagus-freebsd-x64']);
    // On Linux the binary of its C library first, the other one after.
    assert.deepEqual(packageOf('linux', 'x64'), ['@nforst/fagus-linux-x64-gnu', '@nforst/fagus-linux-x64-musl']);
    assert.deepEqual(packageOf('linux', 'x64', true), ['@nforst/fagus-linux-x64-musl', '@nforst/fagus-linux-x64-gnu']);
    assert.deepEqual(packageOf('linux', 'arm64', true), ['@nforst/fagus-linux-arm64-musl', '@nforst/fagus-linux-arm64-gnu']);
    // No binaries.
    assert.deepEqual(packageOf('win32', 'arm64'), []);
    assert.deepEqual(packageOf('freebsd', 'arm64'), []);
    assert.deepEqual(packageOf('linux', 'ia32'), []);
    assert.deepEqual(packageOf('aix', 'ppc64'), []);
  });

  it('tell musl by the missing glibc version in the report of Node', () => {
    assert.equal(usesMusl({ header: { glibcVersionRuntime: '2.39', glibcVersionCompiler: '2.28' } }), false);
    assert.equal(usesMusl({ header: { osName: 'Linux' } }), true);
    assert.equal(usesMusl(undefined), false);
    assert.equal(usesMusl({}), false);
    assert.equal(typeof isMusl(), 'boolean');
    if (process.platform !== 'linux') {
      assert.equal(isMusl(), false);
    }
  });
});

describe('binary', () => {
  it('is the one given, which must exist', () => {
    const binary = file();

    assert.equal(locateBinary(binary, linux({ env: { FAGUS_BINARY: file() } })), binary);
    const missing = join(root, 'missing', name);
    assert.throws(
      () => locateBinary(missing, linux()),
      new EngineError(`The fagus binary \`${missing}\` could not be started. It does not exist or is not executable.`),
    );
  });

  it('is the one in FAGUS_BINARY, which must exist', () => {
    const binary = file();

    assert.equal(locateBinary(undefined, linux({ env: { FAGUS_BINARY: binary } })), binary);
    assert.throws(() => locateBinary(undefined, linux({ env: { FAGUS_BINARY: join(root, 'missing') } })), EngineError);
    // An empty variable counts as none.
    assert.throws(() => locateBinary(undefined, linux({ env: { FAGUS_BINARY: '' } })), /was not found/);
  });

  it('given with a relative path is taken from the current directory, never from the PATH', (t) => {
    // Below the current directory: on Windows the temporary directory may be on another drive,
    // where no relative path leads.
    const local = mkdtempSync(join(process.cwd(), '.fagus-binary-'));
    t.after(() => rmSync(local, { recursive: true, force: true }));
    const binary = join(local, name);
    writeFileSync(binary, '');
    chmodSync(binary, 0o755);
    const relativePath = relative(process.cwd(), binary);
    assert.ok(!isAbsolute(relativePath));

    assert.equal(locateBinary(relativePath, linux()), binary);
    assert.equal(locateBinary(undefined, linux({ env: { FAGUS_BINARY: relativePath } })), binary);

    // A bare name is a file in the current directory, even with a binary of that name on the PATH.
    const onPath = file(`fagus-${count}`);
    const bare = basename(onPath);
    const PATH = dirname(onPath);
    const inCwd = resolve(bare);
    assert.throws(
      () => locateBinary(bare, linux({ env: { PATH } })),
      new EngineError(`The fagus binary \`${inCwd}\` could not be started. It does not exist or is not executable.`),
    );
    assert.throws(() => locateBinary(undefined, linux({ env: { PATH, FAGUS_BINARY: bare } })), new EngineError(`The fagus binary \`${inCwd}\` could not be started. It does not exist or is not executable.`));
  });

  it('given must be executable', { skip: windows && 'Windows has no executable bit.' }, () => {
    const binary = file(name, false);

    assert.throws(() => locateBinary(binary, linux()), /could not be started\. It does not exist or is not executable\./);
  });

  it('is the one of the platform package', () => {
    const resolvePackage = packages(['@nforst/fagus-linux-x64-gnu', 'fagus'], ['@nforst/fagus-linux-x64-musl', 'fagus']);

    assert.match(locateBinary(undefined, linux({ resolvePackage })), /@nforst[/\\]fagus-linux-x64-gnu[/\\]fagus$/);
    assert.match(locateBinary(undefined, linux({ resolvePackage, musl: true })), /@nforst[/\\]fagus-linux-x64-musl[/\\]fagus$/);
    assert.match(
      locateBinary(undefined, linux({ resolvePackage: packages(['@nforst/fagus-win32-x64', 'fagus.exe']), platform: 'win32' })),
      /@nforst[/\\]fagus-win32-x64[/\\]fagus\.exe$/,
    );
  });

  it('of the other C library serves where the one of the system is missing', () => {
    assert.match(
      locateBinary(undefined, linux({ resolvePackage: packages(['@nforst/fagus-linux-x64-musl', 'fagus']) })),
      /fagus-linux-x64-musl[/\\]fagus$/,
    );
    assert.match(
      locateBinary(undefined, linux({ musl: true, resolvePackage: packages(['@nforst/fagus-linux-x64-gnu', 'fagus']) })),
      /fagus-linux-x64-gnu[/\\]fagus$/,
    );
  });

  it('of a package that lost its mode is made executable', { skip: windows && 'Windows has no executable bit.' }, () => {
    const resolvePackage = packages(['@nforst/fagus-darwin-arm64', 'fagus', false]);
    const binary = locateBinary(undefined, linux({ platform: 'darwin', arch: 'arm64', resolvePackage }));

    assert.equal(statSync(binary).mode & 0o777, 0o755);
  });

  it('is the one on the PATH, without the quotes Windows allows', () => {
    // The name of the binary on Linux, which the lookup is for.
    const binary = file('fagus');
    const directory = join(binary, '..');
    const PATH = [join(root, 'empty'), '', `"${directory}"`].join(delimiter);

    assert.equal(locateBinary(undefined, linux({ env: { PATH } })), binary);
    // The platform package comes before the PATH.
    const resolvePackage = packages(['@nforst/fagus-linux-x64-gnu', 'fagus']);
    assert.match(locateBinary(undefined, linux({ env: { PATH }, resolvePackage })), /fagus-linux-x64-gnu/);
  });

  it('that is missing is explained with the usual causes', () => {
    const error = ((): unknown => {
      try {
        return locateBinary(undefined, linux());
      } catch (error) {
        return error;
      }
    })();

    assert.ok(error instanceof EngineError);
    assert.match(error.message, /^The fagus binary was not found\. It comes with the package @nforst\/fagus-linux-x64-gnu, an optional dependency/);
    assert.match(error.message, /`--omit=optional` or `--no-optional`/);
    assert.match(error.message, /node_modules or package-lock\.json come from another platform/);
    assert.match(error.message, /set FAGUS_BINARY to the path of a fagus binary, or put one on the PATH\.$/);
  });

  it('for a platform without binaries is explained', () => {
    assert.throws(
      () => locateBinary(undefined, linux({ platform: 'win32', arch: 'arm64' })),
      new EngineError(
        'There is no fagus binary for win32-arm64; fagus brings binaries for darwin-arm64, darwin-x64, linux-x64, linux-arm64, '
          + 'win32-x64 and freebsd-x64. Build it from source with `cargo build --release` and set FAGUS_BINARY to it, or put it on the PATH.',
      ),
    );
    // One built from source serves.
    const binary = file('fagus.exe');
    assert.equal(locateBinary(undefined, linux({ platform: 'win32', arch: 'arm64', env: { PATH: join(binary, '..') } })), binary);
  });

  it('is looked for from this package by default', () => {
    // None of the platform packages is installed in a checkout.
    assert.throws(() => locateBinary(undefined, { env: {} }), EngineError);
  });
});
