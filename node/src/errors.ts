import type { Diagnostic } from './diagnostic.ts';
import { TARGETS } from './internal/targets.ts';
import { PROTOCOL, SINCE, VERSION } from './internal/version.ts';

/**
 * Anything that goes wrong in Fagus.
 */
export class FagusError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = new.target.name;
  }
}

/**
 * The engine could not be found, started or talked to.
 */
export class EngineError extends FagusError {
  /**
   * @param name the package that brings the binary for the platform
   * @internal
   */
  static binaryNotFound(name: string): EngineError {
    return new EngineError(
      `The fagus binary was not found. It comes with the package ${name}, an optional dependency of fagus, which is not installed. `
        + 'The usual causes: the dependencies were installed with `--omit=optional` or `--no-optional`, which leave it out '
        + '(install them without); or node_modules or package-lock.json come from another platform, as when a Docker image '
        + 'for Linux is built from files made on macOS (install the dependencies where the code runs, with `npm ci` in the image, '
        + 'and keep node_modules out of what is copied into it). '
        + 'Otherwise set FAGUS_BINARY to the path of a fagus binary, or put one on the PATH.',
    );
  }

  /** @internal */
  static unsupportedPlatform(os: string, cpu: string): EngineError {
    const platforms = [...new Set(TARGETS.map((target) => `${target.os}-${target.cpu}`))];
    const listed = `${platforms.slice(0, -1).join(', ')} and ${platforms.at(-1) ?? ''}`;

    return new EngineError(
      `There is no fagus binary for ${os}-${cpu}; fagus brings binaries for ${listed}. `
        + 'Build it from source with `cargo build --release` and set FAGUS_BINARY to it, or put it on the PATH.',
    );
  }

  /** @internal */
  static notStarted(binary: string, reason = '', cause?: unknown): EngineError {
    return new EngineError(`The fagus binary \`${binary}\` could not be started. ${reason}`.trim(), { cause });
  }

  /** @internal */
  static notExecutable(binary: string, reason: string): EngineError {
    return new EngineError(
      `The fagus binary \`${binary}\` is not executable, and it could not be made so: ${reason}. `
        + `Make it executable (\`chmod 755\`), or set FAGUS_BINARY to a binary that is.`,
    );
  }

  /** @internal */
  static fontDirectoryNotFound(directory: string): EngineError {
    return new EngineError(
      `The font directory \`${directory}\` does not exist. Create it or remove it from the engine's font directories.`,
    );
  }

  /** @internal */
  static stopped(): EngineError {
    return new EngineError('The fagus worker stopped.');
  }

  /** @internal */
  static timedOut(seconds: number): EngineError {
    return new EngineError(`The fagus worker did not answer within ${seconds} seconds and was stopped.`);
  }

  /**
   * A callback that did not answer a question of the worker within the engine's `timeout`.
   *
   * @param kind the question: `?`, `Q`, `S`, `T` or `V`
   * @internal
   */
  static unanswered(kind: string, seconds: number): EngineError {
    const what = QUESTIONS[kind] ?? `the message \`${kind}\``;

    return new EngineError(
      `The callback that answers ${what} did not answer within ${seconds} seconds, the engine's \`timeout\`, `
        + 'and the fagus worker was stopped. Let the callback give up sooner, with an AbortSignal for what it waits for '
        + '(`AbortSignal.timeout()`), or raise `timeout`.',
    );
  }

  /**
   * @param protocol the protocol the binary named in its greeting, undefined if it named none
   * @param binary the path of the binary
   * @param version the version of the binary, if it named one
   * @internal
   */
  static incompatible(protocol: unknown, binary?: string, version?: string): EngineError {
    const speaks = protocol === undefined ? 'does not greet as a fagus worker' : `speaks protocol ${JSON.stringify(protocol)}`;

    return new EngineError(
      `${which(binary, version)} ${speaks}; this package, fagus ${VERSION}, needs protocol ${PROTOCOL}. ${installHint()}`,
    );
  }

  /**
   * The message for a binary of another release than this package, which speaks its protocol.
   *
   * @internal
   */
  static otherRelease(binary: string, version: string): string {
    return `The fagus binary \`${binary}\` is version ${version}, this package fagus ${VERSION}. `
      + `Both speak protocol ${PROTOCOL}, so documents render, but a binary of another release ignores options `
      + `newer than itself and may lay out differently. ${installHint()}`;
  }

  /** @internal */
  static withoutEncryption(): EngineError {
    return new EngineError(
      'The fagus binary cannot encrypt PDFs and wrote the PDF without a password. Install the binary of the same release.',
    );
  }

  /** @internal */
  static withoutSignature(): EngineError {
    return new EngineError(
      'The fagus binary cannot sign PDFs and wrote the PDF without a signature. Install the binary of the same release.',
    );
  }

  /** @internal */
  static withoutForms(): EngineError {
    return new EngineError(
      'The fagus binary cannot make form fields and wrote the controls as they look. Install the binary of the same release.',
    );
  }

  /**
   * The message for a binary older than merging, which answers the merge request as a message it
   * does not know.
   *
   * @internal
   */
  static cannotMerge(binary?: string, version?: string): EngineError {
    return new EngineError(
      `${which(binary, version)} cannot merge PDFs, which needs version ${SINCE.merge} or later. ${installHint()}`,
    );
  }

  /**
   * The message for a binary older than keeping the links and tags of merged PDFs, which would
   * merge without them.
   *
   * @param keeps the fields of the request it does not know: `keepLinks`, `keepTags`
   * @internal
   */
  static cannotKeep(binary: string | undefined, version: string | undefined, keeps: readonly string[]): EngineError {
    const what = keeps.map((keep) => (keep === 'keepLinks' ? 'links' : 'tags')).join(' and ');

    return new EngineError(
      `${which(binary, version)} cannot keep the ${what} of merged PDFs, which needs version ${SINCE.mergeKeep} or later. ${installHint()}`,
    );
  }

  /** @internal */
  static cannotSign(binary?: string, version?: string): EngineError {
    return new EngineError(
      `${which(binary, version)} cannot sign finished PDFs, which needs version ${SINCE.sign} or later. ${installHint()}`,
    );
  }

  /** @internal */
  static unexpected(kind: string): EngineError {
    return new EngineError(`The fagus worker sent an unexpected message \`${kind}\`.`);
  }
}

/**
 * The worker answered a request with an `E` without `id`: it does not know the message, as a
 * binary older than the message does, and goes on with the next request. The callers of
 * `Engine.exchange()` that send messages newer than protocol 1 (`M`, `G`) turn it into the
 * message that names the release they need.
 *
 * @internal
 */
export class UnknownMessageError extends EngineError {
  /** The message the worker did not know. */
  readonly kind: string;

  constructor(kind: string, binary: string, version: string, reason: string) {
    super(`${which(binary, version)} does not know the message \`${kind}\` (${reason}). ${installHint()}`);
    this.kind = kind;
  }
}

/**
 * A document could not be rendered, or had diagnostics in strict mode. Either way,
 * {@link RenderError.diagnostics} lists the diagnostics found.
 */
export class RenderError extends FagusError {
  /**
   * The diagnostics of the document: those that strict mode refused, or those found before
   * rendering failed, which often explain the failure.
   */
  readonly diagnostics: readonly Diagnostic[];

  constructor(message: string, diagnostics: readonly Diagnostic[] = []) {
    super(message);
    this.diagnostics = diagnostics;
  }

  /** @internal */
  static strict(diagnostics: readonly Diagnostic[]): RenderError {
    const lines = diagnostics.map(String).join('\n');
    const noun = diagnostics.length === 1 ? 'diagnostic' : 'diagnostics';

    return new RenderError(`${diagnostics.length} ${noun} in strict mode:\n${lines}`, diagnostics);
  }
}

/**
 * A value given to Fagus that it cannot use, such as an unknown PDF/A level.
 */
export class InvalidArgumentError extends FagusError {
  /**
   * An option of the engine of the wrong type or out of range.
   *
   * @param expected what it must be, as `a whole number of at least 1`
   * @internal
   */
  static engineOption(name: string, expected: string, value: unknown): InvalidArgumentError {
    return new InvalidArgumentError(`The engine's ${name} must be ${expected}, or left out, not ${shown(value)}.`);
  }

  /** @internal */
  static engineOptions(options: unknown): InvalidArgumentError {
    return new InvalidArgumentError(`The engine's options must be an object, or left out, not ${typeName(options)}.`);
  }

  /** @internal */
  static frameTooLong(length: number): InvalidArgumentError {
    return new InvalidArgumentError(
      `The request is ${length} bytes, more than the 1 GiB the worker reads in one message.`,
    );
  }

  /**
   * A value that is none of those an option takes, as an unknown PDF/A level or permission:
   * "Unknown PDF/A level '4z'. The levels are '1b', '2b', …".
   *
   * @param what the option, as `PDF/A level`
   * @param plural the last word of `what` in the plural, as `levels`
   * @internal
   */
  static unknown(what: string, plural: string, value: unknown, values: readonly string[]): InvalidArgumentError {
    const listed = values.map((known) => `'${known}'`).join(', ');

    return new InvalidArgumentError(`Unknown ${what} ${quoted(value)}. The ${plural} are ${listed}.`);
  }

  /**
   * A value of another type than a string where an option takes one of its names: "The
   * permission must be a string, not number. The permissions are 'print', …".
   *
   * @internal
   */
  static notOneOf(what: string, plural: string, value: unknown, values: readonly string[]): InvalidArgumentError {
    const listed = values.map((known) => `'${known}'`).join(', ');

    return new InvalidArgumentError(`The ${what} must be a string, not ${typeName(value)}. The ${plural} are ${listed}.`);
  }

  /**
   * @param what the path, as `The path to save the PDF to`
   * @internal
   */
  static invalidPath(what: string, path: string): InvalidArgumentError {
    return new InvalidArgumentError(path === '' ? `${what} is empty.` : `${what} ${JSON.stringify(path)} has a NUL character.`);
  }

  /**
   * @param what the name, as `The name of an attachment`
   * @internal
   */
  static invalidFileName(what: string, name: string): InvalidArgumentError {
    return new InvalidArgumentError(`${what} must have more than white space and no control characters, not ${JSON.stringify(name)}.`);
  }

  /** @internal */
  static noPassword(): InvalidArgumentError {
    return new InvalidArgumentError('Encryption needs a user password or an owner password.');
  }

  /** @internal */
  static invalidZoom(zoom: unknown): InvalidArgumentError {
    return new InvalidArgumentError(
      `The zoom must be a number of percent above 0, 'fit-page' or 'fit-width', not ${typeof zoom === 'number' ? String(zoom) : quoted(zoom)}.`,
    );
  }

  /** @internal */
  static invalidPage(page: number): InvalidArgumentError {
    return new InvalidArgumentError(`The page to open at must be at least 1, not ${page}.`);
  }

  /** @internal */
  static imageQuality(quality: number): InvalidArgumentError {
    return new InvalidArgumentError(`The image quality must be between 1 and 100 or null, not ${quality}.`);
  }

  /** @internal */
  static emptyInvoiceField(field: string): InvalidArgumentError {
    return new InvalidArgumentError(`The invoice ${field} must not be empty.`);
  }

  /**
   * @param what the date, as `The creation date`
   * @internal
   */
  static invalidDate(what = 'The creation date'): InvalidArgumentError {
    return new InvalidArgumentError(`${what} is an invalid Date.`);
  }

  /** @internal */
  static invalidPages(pages: string, reason: string): InvalidArgumentError {
    return new InvalidArgumentError(`Invalid pages \`${pages}\`: ${reason}.`);
  }

  /** @internal */
  static nothingToMerge(): InvalidArgumentError {
    return new InvalidArgumentError('There are no PDFs to merge; add them with add() or addFile().');
  }

  /** @internal */
  static pkcs12NotReadable(path: string): InvalidArgumentError {
    return new InvalidArgumentError(`The PKCS#12 file \`${path}\` cannot be read.`);
  }

  /** @internal */
  static emptyPkcs12(): InvalidArgumentError {
    return new InvalidArgumentError('The PKCS#12 data is empty.');
  }

  /** @internal */
  static noCertificate(): InvalidArgumentError {
    return new InvalidArgumentError('A signature needs the certificate of its signer.');
  }

  /** @internal */
  static invalidArea(): InvalidArgumentError {
    return new InvalidArgumentError('A signature needs a page from 1 and an area that is not empty.');
  }

  /** @internal */
  static digestLength(): InvalidArgumentError {
    return new InvalidArgumentError('A SHA-256 digest is 32 bytes long.');
  }

  /**
   * The worker asks a signature for what only a callback it lacks gives.
   *
   * @param callback `signer`, `timestamp` or `revocation`
   * @internal
   */
  static noCallback(callback: string): InvalidArgumentError {
    return new InvalidArgumentError(`This signature has no ${callback} callback.`);
  }
}

/**
 * The name of a value's type, as messages about a value of the wrong type name it: `null`,
 * `array`, `number`, the class of an object.
 *
 * @internal
 */
export function typeName(value: unknown): string {
  if (value === null) {
    return 'null';
  }
  if (Array.isArray(value)) {
    return 'array';
  }
  if (typeof value === 'object') {
    return (value as object).constructor?.name ?? 'object';
  }

  return typeof value;
}

/** The questions of the worker that callbacks answer, by their message, as messages name them. */
const QUESTIONS: Readonly<Record<string, string>> = {
  '?': 'a request for a resource (`resolver()`)',
  Q: 'a request for resources (`resolver()` or `resolveMany()`)',
  S: 'a request for a signature (`Signature.withSigner()`)',
  T: 'a request for a timestamp (`Signature.timestamp()`)',
  V: 'a request for revocation data (`Signature.revocation()`)',
};

/** A string in quotes, or the type of any other value, as messages name a given value. */
function quoted(value: unknown): string {
  return typeof value === 'string' ? `'${value}'` : typeName(value);
}

/** A number or boolean as it is, a string in quotes, or the type of any other value. */
function shown(value: unknown): string {
  return typeof value === 'number' || typeof value === 'boolean' ? String(value) : quoted(value);
}

/** The binary as messages name it: with its path and version where they are known. */
function which(binary?: string, version?: string): string {
  const named = binary === undefined ? 'The fagus binary' : `The fagus binary \`${binary}\``;

  return version === undefined || version === '' ? named : `${named} (version ${version})`;
}

function installHint(): string {
  return 'Use the binary that comes with the package (leave out the `binary` option and FAGUS_BINARY), '
    + `or point them at the binary of version ${VERSION}.`;
}
