import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { TARGETS } from '../src/internal/targets.ts';
import { compareVersions, supports, VERSION } from '../src/internal/version.ts';

function read(path: string): string {
  return readFileSync(new URL(path, import.meta.url), 'utf8');
}

const manifest = JSON.parse(read('../package.json')) as {
  version: string;
  optionalDependencies?: Record<string, string>;
};

describe('package', () => {
  it('is of the release of the binary', () => {
    const cargo = /\[workspace\.package\][^[]*?\nversion = "([^"]+)"/.exec(read('../../Cargo.toml'));

    assert.equal(manifest.version, cargo?.[1]);
    assert.equal(VERSION, manifest.version);
  });

  it('has a binary for each target the release builds', () => {
    const list = /const TARGETS = \[(.*?)\];/s.exec(read('../../tools/pin-binaries.php'))?.[1] ?? '';
    const pinned = [...list.matchAll(/'([^']+)'/g)].map((match) => match[1]);

    assert.equal(pinned.length, 8);
    assert.deepEqual(TARGETS.map((target) => target.triple).sort(), pinned.sort());
    for (const target of TARGETS) {
      const windows = target.triple.includes('windows');
      assert.equal(target.binary, windows ? 'fagus.exe' : 'fagus', target.triple);
      assert.equal(target.asset, `fagus-${target.triple}${windows ? '.exe' : ''}`);
      assert.equal(target.libc === undefined, !target.triple.includes('linux'), target.triple);
    }
    assert.equal(new Set(TARGETS.map((target) => target.package)).size, TARGETS.length);
  });

  it('leaves the platform packages to the release', () => {
    // The packages with the binaries are optional dependencies of the published package, at its
    // exact version, but not of this package.json: `npm ci` fails when the lockfile cannot hold a
    // dependency missing from the registry, and the platform packages of a release are published
    // only after it is prepared. scripts/platform-packages.mjs adds them to the copy that is packed
    // (test/platform-packages.test.ts).
    assert.equal(manifest.optionalDependencies, undefined);
  });
});

describe('versions', () => {
  it('compare by their numbers, a prerelease before its release', () => {
    const ordered = ['', 'x', '0.9.0', '1.1.0', '1.2.0-rc.1', '1.2.0-rc.2', '1.2.0-rc.10', '1.2.0', '1.10.0'];
    for (let i = 0; i < ordered.length; i++) {
      for (let j = 0; j < ordered.length; j++) {
        const expected = (i < 2 && j < 2) ? 0 : Math.sign(i - j);
        assert.equal(compareVersions(ordered[i] ?? '', ordered[j] ?? ''), expected, `${ordered[i]} against ${ordered[j]}`);
      }
    }
  });

  it('tell what a binary knows', () => {
    assert.equal(supports('1.1.9', '1.2.0'), false);
    assert.equal(supports('1.2.0', '1.2.0'), true);
    assert.equal(supports('1.2.0-rc.1', '1.2.0'), false);
    assert.equal(supports('', '1.2.0'), false);
    // The binary of this package's release knows what this package sends, also before it is released.
    assert.equal(supports(VERSION, '99.0.0'), true);
  });
});
