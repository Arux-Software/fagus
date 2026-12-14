/**
 * A platform the release builds a binary for, and the npm package that brings it. The packages
 * are optional dependencies of `fagus`; npm installs the one whose `os`, `cpu` and `libc` match
 * the machine.
 *
 * @internal
 */
export interface Target {
  /** The Rust target the release builds, as `tools/pin-binaries.php` lists it. */
  readonly triple: string;
  /** The npm package with the binary. */
  readonly package: string;
  /** `process.platform` of the machines it runs on: the `os` of the package. */
  readonly os: NodeJS.Platform;
  /** `process.arch` of the machines it runs on: the `cpu` of the package. */
  readonly cpu: string;
  /** The C library of the Linux machines it is for: the `libc` of the package. */
  readonly libc?: 'glibc' | 'musl';
  /** The file of the binary in the package, next to its package.json. */
  readonly binary: 'fagus' | 'fagus.exe';
  /** The file of the binary among the files of a GitHub release. */
  readonly asset: string;
}

/**
 * Every target, the one place that names them: the binary lookup, the script that makes the
 * platform packages and the tests read it.
 *
 * @internal
 */
export const TARGETS: readonly Target[] = [
  { triple: 'aarch64-apple-darwin', package: '@nforst/fagus-darwin-arm64', os: 'darwin', cpu: 'arm64', binary: 'fagus', asset: 'fagus-aarch64-apple-darwin' },
  { triple: 'x86_64-apple-darwin', package: '@nforst/fagus-darwin-x64', os: 'darwin', cpu: 'x64', binary: 'fagus', asset: 'fagus-x86_64-apple-darwin' },
  { triple: 'x86_64-unknown-linux-gnu', package: '@nforst/fagus-linux-x64-gnu', os: 'linux', cpu: 'x64', libc: 'glibc', binary: 'fagus', asset: 'fagus-x86_64-unknown-linux-gnu' },
  { triple: 'aarch64-unknown-linux-gnu', package: '@nforst/fagus-linux-arm64-gnu', os: 'linux', cpu: 'arm64', libc: 'glibc', binary: 'fagus', asset: 'fagus-aarch64-unknown-linux-gnu' },
  { triple: 'x86_64-unknown-linux-musl', package: '@nforst/fagus-linux-x64-musl', os: 'linux', cpu: 'x64', libc: 'musl', binary: 'fagus', asset: 'fagus-x86_64-unknown-linux-musl' },
  { triple: 'aarch64-unknown-linux-musl', package: '@nforst/fagus-linux-arm64-musl', os: 'linux', cpu: 'arm64', libc: 'musl', binary: 'fagus', asset: 'fagus-aarch64-unknown-linux-musl' },
  { triple: 'x86_64-pc-windows-msvc', package: '@nforst/fagus-win32-x64', os: 'win32', cpu: 'x64', binary: 'fagus.exe', asset: 'fagus-x86_64-pc-windows-msvc.exe' },
  { triple: 'x86_64-unknown-freebsd', package: '@nforst/fagus-freebsd-x64', os: 'freebsd', cpu: 'x64', binary: 'fagus', asset: 'fagus-x86_64-unknown-freebsd' },
];

/**
 * The targets whose binaries run on a platform, the best first: on Linux the one of its C library,
 * then the one of the other. The musl binary is static and runs under glibc as well; a glibc
 * binary runs on musl only with a compatibility layer, but it is worth a try before giving up.
 * Empty for a platform without binaries.
 *
 * @internal
 */
export function targetsFor(os: string, cpu: string, musl: boolean): Target[] {
  const matching = TARGETS.filter((target) => target.os === os && target.cpu === cpu);
  const preferred = musl ? 'musl' : 'glibc';

  return matching.sort((a, b) => Number(b.libc === preferred) - Number(a.libc === preferred));
}

/**
 * Whether Node runs on Linux with musl, as in Alpine. Node reports the version of glibc it runs
 * with, and nothing where there is none. The report is made once, without the network interfaces,
 * which can take long to list.
 *
 * @internal
 */
export function isMusl(): boolean {
  if (process.platform !== 'linux') {
    return false;
  }
  if (musl === undefined) {
    // `excludeNetwork` came with Node 22.13; before, the report lists the interfaces regardless.
    const report = process.report as NodeJS.ProcessReport & { excludeNetwork?: boolean };
    const excludeNetwork = report.excludeNetwork;
    if (excludeNetwork !== undefined) {
      report.excludeNetwork = true;
    }
    try {
      musl = usesMusl(report.getReport());
    } finally {
      if (excludeNetwork !== undefined) {
        report.excludeNetwork = excludeNetwork;
      }
    }
  }

  return musl;
}

let musl: boolean | undefined;

/**
 * Whether a diagnostic report of Node (`process.report.getReport()`) is one of Linux with musl.
 *
 * @internal
 */
export function usesMusl(report: unknown): boolean {
  const header = typeof report === 'object' && report !== null ? (report as { header?: unknown }).header : undefined;
  if (typeof header !== 'object' || header === null) {
    return false;
  }

  return (header as { glibcVersionRuntime?: unknown }).glibcVersionRuntime === undefined;
}
