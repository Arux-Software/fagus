import { accessSync, chmodSync, constants, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { delimiter, dirname, join, resolve } from 'node:path';
import { EngineError } from '../errors.ts';
import { isMusl, targetsFor } from './targets.ts';

/**
 * What the lookup looks at, for the tests to set; the machine Node runs on where left out.
 *
 * @internal
 */
export interface Lookup {
  readonly env?: NodeJS.ProcessEnv;
  readonly platform?: string;
  readonly arch?: string;
  readonly musl?: boolean;
  /** The directory of an installed package, undefined if it is not installed. */
  readonly resolvePackage?: (name: string) => string | undefined;
}

/**
 * The fagus binary: the one at `binary` if one is given, else the one in FAGUS_BINARY, else the
 * one of the platform package npm installed with this package, else the one on the PATH. A binary
 * that is given, in `binary` or FAGUS_BINARY, must exist; a relative path is taken from the
 * current directory and made absolute, so that a name without a directory, as `fagus`, never
 * becomes a search of the PATH when the process is started.
 *
 * @internal
 */
export function locateBinary(binary?: string, lookup: Lookup = {}): string {
  const env = lookup.env ?? process.env;
  const environment = env['FAGUS_BINARY'];
  const named = binary ?? (environment === undefined || environment === '' ? undefined : environment);
  if (named !== undefined) {
    const given = resolve(named);
    if (isFile(given) && isExecutable(given)) {
      return given;
    }
    throw EngineError.notStarted(given, 'It does not exist or is not executable.');
  }

  const platform = lookup.platform ?? process.platform;
  const arch = lookup.arch ?? process.arch;
  const targets = targetsFor(platform, arch, lookup.musl ?? isMusl());
  const resolvePackage = lookup.resolvePackage ?? resolveInstalled;
  for (const target of targets) {
    const directory = resolvePackage(target.package);
    const path = directory === undefined ? undefined : join(directory, target.binary);
    if (path !== undefined && isFile(path)) {
      makeExecutable(path);

      return path;
    }
  }

  // A checkout with a binary built from source, or one installed by other means.
  const name = platform === 'win32' ? 'fagus.exe' : 'fagus';
  for (const entry of (env['PATH'] ?? env['Path'] ?? '').split(delimiter)) {
    // Windows allows quotes around the directories of the PATH.
    const directory = entry.replace(/^"(.*)"$/, '$1');
    const path = directory === '' ? undefined : join(directory, name);
    if (path !== undefined && isFile(path) && isExecutable(path)) {
      return path;
    }
  }

  const [target] = targets;
  throw target === undefined ? EngineError.unsupportedPlatform(platform, arch) : EngineError.binaryNotFound(target.package);
}

/** The directory of an installed package, as Node finds it from this package. */
function resolveInstalled(name: string): string | undefined {
  try {
    return dirname(createRequire(import.meta.url).resolve(`${name}/package.json`));
  } catch {
    return undefined;
  }
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/** Whether a file may be run; on Windows every file may, as far as its mode tells. */
function isExecutable(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);

    return true;
  } catch {
    return false;
  }
}

/**
 * Makes the binary of a package executable where it is not: a tool that unpacks or copies
 * packages without the modes of their files leaves it without, and the worker would not start.
 */
function makeExecutable(path: string): void {
  if (process.platform === 'win32' || isExecutable(path)) {
    return;
  }
  try {
    chmodSync(path, 0o755);
  } catch (error) {
    throw EngineError.notExecutable(path, error instanceof Error ? error.message : String(error));
  }
}
