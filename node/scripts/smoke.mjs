// Installs fagus into an empty project as a user would and renders a PDF with it
// (.github/workflows/npm.yml):
//
//     node scripts/smoke.mjs VERSION TARBALL_DIR   the packed packages, before they are published
//     node scripts/smoke.mjs VERSION               fagus@VERSION from the registry
//
// From the tarballs, npm installs offline: `overrides` points each platform package at its
// tarball, so that npm chooses among all eight by os, cpu and libc, as it does from the registry.
// The tarballs are copied into the project and named by paths relative to it, with forward
// slashes (`file:tarballs/fagus-1.5.0.tgz`), which npm reads the same on every system: an absolute
// path may have backslashes and a drive letter on Windows, or a space, which npm does not take
// back from the `%20` of a `file:` URL.
// From the registry, the install is tried a few times, as a version takes a moment to show
// everywhere, and `npm audit signatures` checks the signatures and provenance of what it got.
//
// Either way, exactly the platform package of this machine must be installed, its binary must be
// executable as unpacked (the lookup would otherwise set the mode and hide that the tarball lost
// it), and the PDF must come from that binary: FAGUS_BINARY and PATH are cleared for the render.
//
// The render uses the public API as documented: `Fagus.html(html).render()` gives a PDF whose
// `bytes` are a Uint8Array.
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { isMusl, targetsFor } from '../src/internal/targets.ts';

const [version, tarballs] = process.argv.slice(2);
if (version === undefined || process.argv.length > 4) {
  process.stderr.write('Usage: node scripts/smoke.mjs VERSION [TARBALL_DIR]\n');
  process.exit(2);
}

function fail(message) {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}

const windows = process.platform === 'win32';

/**
 * Runs npm in the project. On Windows npm is a batch file, which only a shell starts: there it
 * goes as one command line (the arguments are fixed words), as Node warns about arguments given
 * apart to a shell.
 */
function npm(project, ...args) {
  process.stdout.write(`> npm ${args.join(' ')}\n`);
  const options = { cwd: project, stdio: 'inherit' };
  const result = windows
    ? spawnSync(['npm', ...args].join(' '), { ...options, shell: true })
    : spawnSync('npm', args, options);

  return result.status === 0;
}

const [target] = targetsFor(process.platform, process.arch, isMusl());
if (target === undefined) {
  fail(`Fagus has no binary for ${process.platform} ${process.arch}.`);
}

const project = mkdtempSync(join(tmpdir(), 'fagus-smoke-'));
const manifest = { name: 'fagus-smoke', private: true, type: 'module', dependencies: {} };
if (tarballs === undefined) {
  manifest.dependencies.fagus = version;
} else {
  const directory = resolve(tarballs);
  mkdirSync(join(project, 'tarballs'));
  // The file `npm pack` writes for a package: `nforst-fagus-linux-x64-gnu-1.5.0.tgz`.
  const tarball = (name) => {
    const file = `${name.replace(/^@/, '').replace('/', '-')}-${version}.tgz`;
    if (!existsSync(join(directory, file))) {
      fail(`${join(directory, file)} does not exist.`);
    }
    copyFileSync(join(directory, file), join(project, 'tarballs', file));

    return `file:tarballs/${file}`;
  };
  manifest.dependencies.fagus = tarball('fagus');
  const platformPackages = readdirSync(directory)
    .filter((file) => file.startsWith('nforst-fagus-') && file.endsWith(`-${version}.tgz`))
    .map((file) => `@nforst/${file.slice('nforst-'.length, -`-${version}.tgz`.length)}`);
  if (platformPackages.length !== 8 || !platformPackages.includes(target.package)) {
    fail(`${directory} does not hold the eight platform packages of ${version}.`);
  }
  manifest.overrides = Object.fromEntries(platformPackages.map((name) => [name, tarball(name)]));
}
writeFileSync(join(project, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`);
process.stdout.write(`Project in ${project}\n`);

if (tarballs !== undefined) {
  if (!npm(project, 'install', '--offline', '--no-audit', '--no-fund')) {
    fail('The packages do not install.');
  }
} else {
  let installed = false;
  for (let attempt = 1; attempt <= 6 && !installed; attempt++) {
    if (attempt > 1) {
      process.stdout.write('Waiting for the registry.\n');
      await new Promise((done) => setTimeout(done, 30_000));
    }
    installed = npm(project, 'install', '--prefer-online', '--no-audit', '--no-fund');
  }
  if (!installed) {
    fail(`fagus@${version} does not install from the registry.`);
  }
  if (!npm(project, 'audit', 'signatures')) {
    fail('The signatures of the installed packages do not hold.');
  }
}

const installed = JSON.parse(readFileSync(join(project, 'node_modules', 'fagus', 'package.json'), 'utf8'));
if (installed.version !== version) {
  fail(`fagus ${installed.version} is installed, not ${version}.`);
}
const platforms = readdirSync(join(project, 'node_modules', '@nforst')).map((name) => `@nforst/${name}`);
if (platforms.length !== 1 || platforms[0] !== target.package) {
  fail(`npm installed ${platforms.join(', ') || 'no platform package'}, not just ${target.package}.`);
}
const binary = join(project, 'node_modules', target.package, target.binary);
if (!windows && (statSync(binary).mode & 0o111) === 0) {
  fail(`${binary} is not executable as installed.`);
}

writeFileSync(join(project, 'render.mjs'), `import { Fagus } from 'fagus';

const pdf = await Fagus.html('<h1>Fagus</h1>').render();
if (!(pdf.bytes instanceof Uint8Array) || new TextDecoder().decode(pdf.bytes.subarray(0, 5)) !== '%PDF-') {
  throw new Error('The engine gave no PDF.');
}
console.log(\`Rendered a PDF of \${pdf.bytes.length} bytes.\`);
`);
const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => name !== 'FAGUS_BINARY' && name.toUpperCase() !== 'PATH'));
const render = spawnSync(process.execPath, ['render.mjs'], { cwd: project, env, stdio: 'inherit', timeout: 120_000 });
if (render.status !== 0) {
  fail('fagus does not render.');
}
process.stdout.write(`fagus ${version} renders with ${target.package}.\n`);
