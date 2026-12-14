// Checks the dist-tag that a release is published with (.github/workflows/npm.yml,
// docs/releasing.md):
//
//     node scripts/dist-tag.mjs VERSION TAG [DIST_TAGS_JSON]
//
// TAG is one of
//
//   - `latest`, what `npm install fagus` installs: a release, not lower than the one it has now;
//   - `latest-<major>.<minor>`, as `latest-1.4`, for a patch release of an older minor version,
//     which must not take `latest` from a newer one: a release of that minor version, not lower
//     than the one the tag has now;
//   - `next`, for a release candidate or a release that is tried out before it becomes `latest`.
//
// Any other name is refused, above all one that npm reads as a version range, as `v1.4` or
// `1.4`: `npm install fagus@v1.4` would not install what the tag names.
//
// The dist-tags that the package has now come from the registry (`npm view fagus dist-tags`; a
// package that is not there has none), or from DIST_TAGS_JSON, a file with them, for the tests.
// The versions compare as src/internal/version.ts compares them, which Node runs as it is from
// 22.18 on.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { compareVersions } from '../src/internal/version.ts';

function fail(message, code = 1) {
  process.stderr.write(`${message}\n`);
  process.exit(code);
}

const args = process.argv.slice(2);
if (args.length < 2 || args.length > 3) {
  fail('Usage: node scripts/dist-tag.mjs VERSION TAG [DIST_TAGS_JSON]', 2);
}
const [version, tag, file] = args;

const release = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(version);
if (release === null) {
  fail(`${version} is not a version (1.5.0, 1.5.0-rc.1).`);
}
const [, major, minor, , prerelease] = release;

if (!/^(latest|next|latest-\d+\.\d+)$/.test(tag)) {
  fail(
    `The dist-tag ${JSON.stringify(tag)} is none of those a release is published with: latest, next, or latest-<major>.<minor> `
      + `for a patch release of an older minor version (latest-${major}.${minor}). A name like v1.4 or 1.4 would be read as a `
      + 'version range by npm install.',
  );
}
if (tag === 'next') {
  process.stdout.write(`${version} goes out with the dist-tag next.\n`);
  process.exit(0);
}
if (prerelease !== undefined) {
  fail(`${version} is a prerelease; publish it with the dist-tag next, not ${tag}.`);
}
if (tag !== 'latest' && tag !== `latest-${major}.${minor}`) {
  fail(`${version} is not of ${tag.slice('latest-'.length)}; its dist-tag for an older minor version is latest-${major}.${minor}.`);
}

const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const tags = file === undefined ? fromRegistry(manifest.name) : JSON.parse(readFileSync(file, 'utf8'));
const current = tags[tag];
if (typeof current === 'string' && compareVersions(version, current) < 0) {
  fail(`${tag} of ${manifest.name} is ${current} on npm, a newer version than ${version}; publish ${version} with another dist-tag (latest-${major}.${minor}).`);
}
process.stdout.write(`${version} goes out with the dist-tag ${tag}, which is ${current ?? 'not set'} now.\n`);

/** The dist-tags of the package on the registry; none for a package that is not there. */
function fromRegistry(name) {
  const result = spawnSync('npm', ['view', name, 'dist-tags', '--json', '--prefer-online'], { encoding: 'utf8' });
  let output;
  try {
    output = result.stdout.trim() === '' ? {} : JSON.parse(result.stdout);
  } catch {
    fail(`npm view ${name} dist-tags gave no JSON:\n${result.stdout}${result.stderr}`);
  }
  if (result.status === 0 && output.error === undefined) {
    return output;
  }
  if (output.error?.code === 'E404') {
    process.stdout.write(`${name} is not on npm yet.\n`);

    return {};
  }
  fail(`npm view ${name} dist-tags failed:\n${result.stderr}`);
}
