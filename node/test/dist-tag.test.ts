import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../scripts/dist-tag.mjs', import.meta.url));

const temp = mkdtempSync(join(tmpdir(), 'fagus-dist-tag-'));
after(() => rmSync(temp, { recursive: true, force: true }));

let count = 0;

/** Runs the script with the dist-tags the package has now. */
function check(version: string, tag: string, tags: Record<string, string> = {}): { status: number | null; output: string } {
  const file = join(temp, `${++count}.json`);
  writeFileSync(file, JSON.stringify(tags));
  const result = spawnSync(process.execPath, [script, version, tag, file], { encoding: 'utf8' });

  return { status: result.status, output: result.stdout + result.stderr };
}

describe('dist-tag.mjs', () => {
  it('takes latest for a release not lower than the one latest has', () => {
    assert.equal(check('1.5.0', 'latest').status, 0, 'the first release');
    assert.equal(check('1.5.0', 'latest', { latest: '0.0.0' }).status, 0, 'after the placeholder');
    assert.equal(check('1.5.0', 'latest', { latest: '1.5.0' }).status, 0, 'again, after a run that failed halfway');
    assert.equal(check('1.5.1', 'latest', { latest: '1.5.0', next: '1.6.0-rc.1' }).status, 0);

    const lower = check('1.4.2', 'latest', { latest: '1.5.0' });
    assert.equal(lower.status, 1);
    assert.match(lower.output, /latest of fagus is 1\.5\.0 on npm, a newer version than 1\.4\.2; publish 1\.4\.2 with another dist-tag \(latest-1\.4\)\./);
    assert.match(check('1.5.0-rc.1', 'latest').output, /1\.5\.0-rc\.1 is a prerelease; publish it with the dist-tag next/);
  });

  it('takes latest-<major>.<minor> for a release of that minor version', () => {
    assert.equal(check('1.4.2', 'latest-1.4', { latest: '1.5.0' }).status, 0);
    assert.equal(check('1.4.3', 'latest-1.4', { latest: '1.5.0', 'latest-1.4': '1.4.2' }).status, 0);

    assert.match(check('1.4.2', 'latest-1.3').output, /1\.4\.2 is not of 1\.3; its dist-tag for an older minor version is latest-1\.4\./);
    assert.match(check('1.4.2', 'latest-1.4', { 'latest-1.4': '1.4.3' }).output, /latest-1\.4 of fagus is 1\.4\.3 on npm/);
    assert.equal(check('1.4.2-rc.1', 'latest-1.4').status, 1);
  });

  it('takes next for any version', () => {
    assert.equal(check('1.5.0-rc.1', 'next', { latest: '1.5.0' }).status, 0);
    assert.equal(check('1.5.0', 'next').status, 0);
  });

  it('refuses any other name, above all one that npm reads as a version range', () => {
    for (const tag of ['v1.4', '1.4', '1.4.2', 'latest-1', 'latest-v1.4', 'Latest', 'beta', '']) {
      const { status, output } = check('1.4.2', tag);
      assert.equal(status, 1, tag);
      assert.match(output, /is none of those a release is published with: latest, next, or latest-<major>\.<minor>/, tag);
    }
    assert.match(check('1.5', 'latest').output, /1\.5 is not a version/);
  });
});
