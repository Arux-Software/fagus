// Makes the npm packages of a release from its binaries (.github/workflows/npm.yml,
// docs/releasing.md):
//
//     node scripts/platform-packages.mjs VERSION RELEASE_DIR OUT_DIR [--package DIR]
//
// RELEASE_DIR holds the files of the GitHub release v<VERSION> as `gh release download` writes
// them, among them the binary of each target (`fagus-<target>`, `fagus-<target>.exe` for
// Windows). OUT_DIR gets one directory per package, ready for `npm pack`: the eight platform
// packages, each with its binary, and `fagus`, a copy of this package (or the one in DIR) that
// depends on them. The package must be built (`npm run build`) and be at VERSION.
//
// The platform packages are optional dependencies of `fagus`, at exactly its version, and npm
// installs the one whose os, cpu and libc match the machine. The committed package.json does not
// list them: `npm ci` fails on a lockfile that cannot hold packages missing from the registry,
// and a release's platform packages are published only after it is prepared. So they are added
// here, to the copy that is packed.
//
//     node scripts/platform-packages.mjs --placeholder OUT_DIR
//
// writes the nine packages as placeholders at 0.0.0, to be published once by hand: npm lets a
// trusted publisher be set up only for a package that exists.
//
// The targets come from src/internal/targets.ts, which Node runs as it is from 22.18 on.
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TARGETS } from '../src/internal/targets.ts';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const PACKAGE = fileURLToPath(new URL('../', import.meta.url));
const LICENSES = ['LICENSE-MIT', 'LICENSE-APACHE'];

const SYSTEMS = { darwin: 'macOS', linux: 'Linux', win32: 'Windows', freebsd: 'FreeBSD' };

function fail(message, code = 1) {
  process.stderr.write(`${message}\n`);
  process.exit(code);
}

function usage() {
  fail(
    'Usage: node scripts/platform-packages.mjs VERSION RELEASE_DIR OUT_DIR [--package DIR]\n'
      + '       node scripts/platform-packages.mjs --placeholder OUT_DIR',
    2,
  );
}

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

function writeJson(path, value) {
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

/** A new directory for the packages; one with files in it could mix in those of another run. */
function prepareOut(out) {
  if (existsSync(out) && readdirSync(out).length > 0) {
    fail(`${out} is not empty; give a new or empty directory.`);
  }
  mkdirSync(out, { recursive: true });
}

/** The directory of a package in OUT_DIR: its name without the scope. */
function directoryOf(out, name) {
  return join(out, name.replace(/^@[^/]+\//, ''));
}

/** The platform of a target in words: "Linux arm64 with musl". */
function platformOf(target) {
  const system = `${SYSTEMS[target.os] ?? target.os} ${target.cpu}`;

  return target.libc === undefined ? system : `${system} with ${target.libc}`;
}

/** What every package says about where it comes from. npm's trusted publishing compares `repository`. */
function common(manifest) {
  return {
    homepage: manifest.homepage,
    bugs: manifest.bugs,
    repository: manifest.repository,
    license: manifest.license,
    author: manifest.author,
  };
}

function platformPackage(target, version, manifest) {
  return {
    name: target.package,
    version,
    description: `The fagus binary for ${platformOf(target)}: the engine of the fagus package, which installs it.`,
    ...common(manifest),
    os: [target.os],
    cpu: [target.cpu],
    ...(target.libc === undefined ? {} : { libc: [target.libc] }),
    // Only the manifest is there to import, for the lookup of the binary next to it.
    exports: { './package.json': './package.json' },
    files: [target.binary, ...LICENSES, 'THIRD-PARTY-NOTICES', 'README.md'],
    // Package managers that keep packages in archives (Yarn's Plug'n'Play) unpack this one, as a
    // binary cannot be started from inside an archive.
    preferUnplugged: true,
    publishConfig: { access: 'public' },
  };
}

function platformReadme(target, version) {
  return `# ${target.package}

The \`fagus\` binary of [Fagus](https://fagus.niklasforst.de) ${version} for ${platformOf(target)}: the
engine that renders HTML and CSS to PDF. It is not meant to be installed by itself. Install the
package \`fagus\`, which depends on this package and the others of its release, and npm installs the
one for your platform:

\`\`\`sh
npm install fagus
\`\`\`

MIT or Apache-2.0, at your option. \`THIRD-PARTY-NOTICES\` lists the licenses of the code and data of
others in the binary.
`;
}

function placeholderReadme(name) {
  const what = name === 'fagus'
    ? 'the Node.js package of Fagus'
    : 'a binary of Fagus, which the Node.js package `fagus` installs';

  return `# ${name}

This name is reserved for ${what}: [Fagus](https://fagus.niklasforst.de) renders HTML and CSS to
PDF. This version 0.0.0 holds nothing; the package comes with a release of Fagus.
`;
}

function placeholders(out) {
  const manifest = readJson(join(PACKAGE, 'package.json'));
  prepareOut(out);
  for (const name of [manifest.name, ...TARGETS.map((target) => target.package)]) {
    const directory = directoryOf(out, name);
    mkdirSync(directory);
    writeJson(join(directory, 'package.json'), {
      name,
      version: '0.0.0',
      description: 'Reserved for Fagus, HTML and CSS to PDF.',
      ...common(manifest),
      files: ['README.md'],
      publishConfig: { access: 'public' },
    });
    writeFileSync(join(directory, 'README.md'), placeholderReadme(name));
  }
  process.stdout.write(`Wrote ${TARGETS.length + 1} placeholder packages at 0.0.0 to ${out}.\n`);
}

function release(version, releaseDir, out, packageDir) {
  if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(version)) {
    fail(`${version} is not a version (1.5.0, 1.5.0-rc.1).`);
  }
  const manifest = readJson(join(packageDir, 'package.json'));
  if (manifest.version !== version) {
    fail(`${join(packageDir, 'package.json')} is at version ${manifest.version}, not ${version}.`);
  }
  const missing = TARGETS.filter((target) => !existsSync(join(releaseDir, target.asset))).map((target) => target.asset);
  if (missing.length > 0) {
    fail(`${releaseDir} lacks ${missing.join(', ')}.`);
  }
  const files = manifest.files ?? [];
  for (const file of files.filter((file) => !LICENSES.includes(file))) {
    if (!existsSync(join(packageDir, file))) {
      fail(`${join(packageDir, file)} does not exist; build the package first (npm run build).`);
    }
  }

  prepareOut(out);
  for (const target of TARGETS) {
    const directory = directoryOf(out, target.package);
    mkdirSync(directory);
    writeJson(join(directory, 'package.json'), platformPackage(target, version, manifest));
    writeFileSync(join(directory, 'README.md'), platformReadme(target, version));
    copyFileSync(join(releaseDir, target.asset), join(directory, target.binary));
    // npm keeps the mode of a file in the tarball and on installation; without it the worker
    // would not start (the lookup tries to set it, which fails in a read-only node_modules).
    chmodSync(join(directory, target.binary), 0o755);
    for (const name of [...LICENSES, 'THIRD-PARTY-NOTICES']) {
      copyFileSync(join(ROOT, name), join(directory, name));
    }
  }

  // The package as it is published: with the platform packages, at exactly its own version, and
  // without the scripts, which build it from sources the copy does not hold.
  const directory = directoryOf(out, manifest.name);
  mkdirSync(directory);
  const { scripts: _scripts, ...published } = manifest;
  published.optionalDependencies = Object.fromEntries(TARGETS.map((target) => [target.package, version]).sort());
  writeJson(join(directory, 'package.json'), published);
  for (const file of files) {
    // The licenses live once, at the root of the repository (scripts/licenses.mjs).
    const source = LICENSES.includes(file) ? join(ROOT, file) : join(packageDir, file);
    cpSync(source, join(directory, file), { recursive: true });
  }

  process.stdout.write(`Wrote ${manifest.name} ${version} and its ${TARGETS.length} platform packages to ${out}.\n`);
}

const args = process.argv.slice(2);
if (args[0] === '--placeholder') {
  if (args.length !== 2) {
    usage();
  }
  placeholders(resolve(args[1]));
} else {
  const option = args.indexOf('--package');
  let packageDir = PACKAGE;
  if (option !== -1) {
    if (args[option + 1] === undefined) {
      usage();
    }
    packageDir = resolve(args[option + 1]);
    args.splice(option, 2);
  }
  if (args.length !== 3 || args.some((arg) => arg.startsWith('--'))) {
    usage();
  }
  release(args[0], resolve(args[1]), resolve(args[2]), packageDir);
}
