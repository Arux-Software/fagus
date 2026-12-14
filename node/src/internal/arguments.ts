import { readFileSync } from 'node:fs';
import { FagusError, InvalidArgumentError, typeName } from '../errors.ts';

/**
 * Data given as a string, encoded as UTF-8, or as bytes, which are not copied.
 *
 * @internal
 */
export function data(value: unknown, what: string): Uint8Array {
  if (typeof value === 'string') {
    return Buffer.from(value, 'utf8');
  }
  if (value instanceof Uint8Array) {
    return value;
  }
  throw new TypeError(`${what} must be a string or a Uint8Array, not ${typeName(value)}.`);
}

/**
 * Data that only bytes can be, such as a PDF file or a key: a string would be encoded as UTF-8,
 * which breaks binary data. The bytes are not copied.
 *
 * @internal
 */
export function bytes(value: unknown, what: string): Uint8Array {
  if (value instanceof Uint8Array) {
    return value;
  }
  throw new TypeError(`${what} must be a Uint8Array (or a Buffer), not ${typeName(value)}.`);
}

/** @internal */
export function string(value: unknown, what: string): string {
  if (typeof value !== 'string') {
    throw new TypeError(`${what} must be a string, not ${typeName(value)}.`);
  }

  return value;
}

/**
 * A string, or undefined for null or undefined.
 *
 * @internal
 */
export function optionalString(value: unknown, what: string): string | undefined {
  return value === undefined || value === null ? undefined : string(value, what);
}

/** @internal */
export function flag(value: unknown, what: string): boolean {
  if (typeof value !== 'boolean') {
    throw new TypeError(`${what} takes a boolean, not ${typeName(value)}.`);
  }

  return value;
}

/**
 * Checks that a callback is a function.
 *
 * @param what the method it is given to, as `timestamp()`
 * @internal
 */
export function callback(value: unknown, what: string): void {
  if (typeof value !== 'function') {
    throw new TypeError(`${what} takes a function, not ${typeName(value)}.`);
  }
}

/**
 * One of the values of an option, given in any case. Anything else, a value of another type too,
 * is an unknown value of the option: an InvalidArgumentError that lists the values.
 *
 * @internal
 */
export function oneOf<T extends string>(value: unknown, values: readonly T[], what: string, plural: string): T {
  if (typeof value !== 'string') {
    throw InvalidArgumentError.notOneOf(what, plural, value, values);
  }
  const lower = value.toLowerCase();
  const known = values.find((candidate) => candidate === lower);
  if (known === undefined) {
    throw InvalidArgumentError.unknown(what, plural, value, values);
  }

  return known;
}

/**
 * The path of a file to write, such as that of `save()`: a string that is not empty and has no
 * NUL character, which no file system takes. Checked before anything is rendered, so that a path
 * that cannot be written to does not waste a render.
 *
 * @internal
 */
export function filePath(value: unknown, what: string): string {
  string(value, what);
  if (value === '' || (value as string).includes('\0')) {
    throw InvalidArgumentError.invalidPath(what, value as string);
  }

  return value as string;
}

/**
 * The name of a file in the PDF, such as that of an attachment: a string with something besides
 * white space, and without control characters, which viewers cannot show.
 *
 * @internal
 */
export function fileName(value: unknown, what: string): string {
  string(value, what);
  if ((value as string).trim() === '' || /[\x00-\x1F\x7F]/.test(value as string)) {
    throw InvalidArgumentError.invalidFileName(what, value as string);
  }

  return value as string;
}

/**
 * A date as the protocol takes it: in UTC, to the second (`2026-11-02T12:00:00Z`). As a string,
 * since a Date could still change after it was given.
 *
 * @param method the method it is given to, as `created`
 * @param what the date, as messages name it: `The creation date`
 * @internal
 */
export function utc(date: unknown, method: string, what: string): string {
  if (!(date instanceof Date)) {
    throw new TypeError(`${method}() takes a Date, not ${typeName(date)}.`);
  }
  if (Number.isNaN(date.getTime())) {
    throw InvalidArgumentError.invalidDate(what);
  }

  return date.toISOString().replace(/\.\d+Z$/, 'Z');
}

/**
 * The bytes of the PDF file at `path`, read now, as the PHP package reads it.
 *
 * @throws FagusError when it cannot be read
 * @internal
 */
export function readPdf(path: unknown): Uint8Array {
  string(path, 'The path of a PDF file');
  try {
    return readFileSync(path as string);
  } catch (error) {
    throw new FagusError(`The PDF file \`${String(path)}\` could not be read.`, { cause: error });
  }
}
