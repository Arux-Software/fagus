/**
 * The release of this package, which is the release of the binary it works with: both are
 * released together, with one version number. Written here rather than read from package.json, so
 * that the code still works where a bundler has moved it away from that file. `npm version` writes
 * it (scripts/version.mjs), and a test checks it against package.json and Cargo.toml.
 *
 * @internal
 */
export const VERSION = '1.5.0';

/**
 * The protocol of the worker (docs/protocol.md) that this package speaks.
 *
 * @internal
 */
export const PROTOCOL = 1;

/**
 * The first releases of the binary that know a message or field which an older binary would
 * answer with an `E` without `id`, or ignore (docs/protocol.md, "Versions").
 *
 * @internal
 */
export const SINCE = {
  /** `M`, merging PDFs. */
  merge: '1.2.0',
  /** `keepLinks` and `keepTags` of `M`. */
  mergeKeep: '1.3.0',
  /** `G`, signing a finished PDF. */
  sign: '1.4.0',
} as const;

/**
 * Whether a binary of `version` knows what came with release `since`. A binary that names this
 * package's version does, even while that is older, as before a release: it is built from the same
 * source. A binary of that version that does not, after all, answers with an `E` without `id`,
 * which the caller refuses as well.
 *
 * @internal
 */
export function supports(version: string, since: string): boolean {
  return version === VERSION || compareVersions(version, since) >= 0;
}

/**
 * Compares two versions as `1.4.0` or `1.5.0-rc.1`: by their numbers, and a prerelease before its
 * release. A version that is not of that form sorts before every other, so that a binary that
 * names none is taken as old.
 *
 * @internal
 */
export function compareVersions(a: string, b: string): number {
  const left = parseVersion(a);
  const right = parseVersion(b);
  if (left === undefined || right === undefined) {
    return left === right ? 0 : left === undefined ? -1 : 1;
  }
  for (let i = 0; i < 3; i++) {
    const difference = (left.numbers[i] ?? 0) - (right.numbers[i] ?? 0);
    if (difference !== 0) {
      return Math.sign(difference);
    }
  }
  if (left.prerelease === right.prerelease) {
    return 0;
  }
  if (left.prerelease === '') {
    return 1;
  }
  if (right.prerelease === '') {
    return -1;
  }

  return comparePrereleases(left.prerelease, right.prerelease);
}

function parseVersion(version: string): { numbers: number[]; prerelease: string } | undefined {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(version);
  if (match === null) {
    return undefined;
  }

  return { numbers: [Number(match[1]), Number(match[2]), Number(match[3])], prerelease: match[4] ?? '' };
}

/** Compares the prereleases of one version as SemVer does: numbers by value, before words. */
function comparePrereleases(a: string, b: string): number {
  const left = a.split('.');
  const right = b.split('.');
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    const x = left[i];
    const y = right[i];
    if (x === undefined || y === undefined) {
      return x === undefined ? -1 : 1;
    }
    if (x === y) {
      continue;
    }
    const numeric = /^\d+$/;
    if (numeric.test(x) && numeric.test(y)) {
      return Math.sign(Number(x) - Number(y));
    }
    if (numeric.test(x) !== numeric.test(y)) {
      return numeric.test(x) ? -1 : 1;
    }

    return x < y ? -1 : 1;
  }

  return 0;
}
