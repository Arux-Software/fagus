// Writes the version of package.json into src/internal/version.ts. npm runs it as the `version`
// script, after `npm version 1.5.0 --no-git-tag-version` has set the version of package.json and
// package-lock.json, so that one command sets all three (docs/releasing.md). The code holds the
// version as a constant rather than reading package.json, which a bundler may leave behind;
// test/package.test.ts checks that the two agree, and that they agree with Cargo.toml.
import { readFileSync, writeFileSync } from 'node:fs';

const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const file = new URL('../src/internal/version.ts', import.meta.url);
const source = readFileSync(file, 'utf8');
const line = /^export const VERSION = '[^']*';$/m;
if (!line.test(source)) {
  process.stderr.write('src/internal/version.ts has no line `export const VERSION = \'…\';` to set.\n');
  process.exit(1);
}
writeFileSync(file, source.replace(line, `export const VERSION = '${manifest.version}';`));
process.stdout.write(`src/internal/version.ts: VERSION = '${manifest.version}'\n`);
