import type { Readable, Writable } from 'node:stream';
import { EngineError, InvalidArgumentError } from '../errors.ts';

/**
 * The longest frame either side reads, in bytes: the length of the rest of the frame, after its
 * first four bytes (docs/protocol.md, "Frames").
 *
 * @internal
 */
export const MAX_FRAME = 2 ** 30;

/**
 * The JSON header of a frame.
 *
 * @internal
 */
export type Header = Record<string, unknown>;

/**
 * A message of the worker protocol: its type, its header and its data blocks. The data blocks of
 * a frame that was read are views into the bytes read, not copies.
 *
 * @internal
 */
export interface Frame {
  readonly kind: string;
  readonly header: Header;
  readonly blobs: readonly Uint8Array[];
}

/**
 * A copy of a data block of a frame that was read, to hand out: a Buffer of exactly its length,
 * at the start of a memory block of its own. The data block is a view into the bytes read, which
 * hold the header and the other data blocks too, and a small Buffer from `Buffer.from()` is a view
 * into Node's shared pool: whoever passes `.buffer` on would pass those along.
 *
 * @internal
 */
export function own(blob: Uint8Array): Buffer {
  const copy = Buffer.allocUnsafeSlow(blob.byteLength);
  copy.set(blob);

  return copy;
}

/**
 * The bytes of a frame, in parts that are written one after the other: the first holds the
 * lengths, the type and the header, the others are the data blocks as given. The header's `blobs`
 * are set from the data blocks.
 *
 * @throws InvalidArgumentError when the frame would be longer than the worker reads
 * @internal
 */
export function encodeFrame(kind: string, header: Header, blobs: readonly Uint8Array[] = []): Uint8Array[] {
  if (kind.length !== 1 || kind.charCodeAt(0) > 0x7f) {
    throw new EngineError(`The message type \`${kind}\` is not one ASCII character.`);
  }
  let json: Buffer;
  try {
    json = Buffer.from(JSON.stringify(blobs.length > 0 ? { ...header, blobs: blobs.map((blob) => blob.byteLength) } : header));
  } catch (error) {
    throw new EngineError(`The request could not be encoded: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
  const length = blobs.reduce((sum, blob) => sum + blob.byteLength, 1 + 4 + json.length);
  if (length > MAX_FRAME) {
    throw InvalidArgumentError.frameTooLong(length);
  }
  const head = Buffer.allocUnsafe(9 + json.length);
  head.writeUInt32LE(length, 0);
  head.write(kind, 4, 'latin1');
  head.writeUInt32LE(json.length, 5);
  json.copy(head, 9);

  return [head, ...blobs];
}

/**
 * Reads frames from the chunks of a stream as they come, however the stream cuts them. A frame
 * that lies in one chunk is read from it without a copy; one spread over chunks is copied once,
 * into a buffer of its length.
 *
 * @internal
 */
export class FrameParser {
  /** The first bytes of a frame's length, while fewer than four have come. */
  readonly #prefix = Buffer.alloc(4);
  #prefixLength = 0;

  /** The frame being filled from several chunks. */
  #body: Buffer | undefined;
  #filled = 0;

  /**
   * The frames that the chunk completes, in order.
   *
   * @throws EngineError when the chunk holds a frame that cannot be read; the parser is of no
   *                     further use then, as the stream has lost its frame boundaries
   */
  push(chunk: Buffer): Frame[] {
    const frames: Frame[] = [];
    let offset = 0;
    while (offset < chunk.length) {
      if (this.#body === undefined) {
        let length: number;
        if (this.#prefixLength === 0 && chunk.length - offset >= 4) {
          length = chunk.readUInt32LE(offset);
          offset += 4;
        } else {
          const taken = chunk.copy(this.#prefix, this.#prefixLength, offset, Math.min(chunk.length, offset + 4 - this.#prefixLength));
          this.#prefixLength += taken;
          offset += taken;
          if (this.#prefixLength < 4) {
            break;
          }
          this.#prefixLength = 0;
          length = this.#prefix.readUInt32LE(0);
        }
        if (length < 5 || length > MAX_FRAME) {
          throw new EngineError(`The worker sent a frame of ${length} bytes.`);
        }
        if (chunk.length - offset >= length) {
          frames.push(decode(chunk.subarray(offset, offset + length)));
          offset += length;
          continue;
        }
        this.#body = Buffer.allocUnsafe(length);
        this.#filled = 0;
      }
      const copied = chunk.copy(this.#body, this.#filled, offset);
      this.#filled += copied;
      offset += copied;
      if (this.#filled === this.#body.length) {
        frames.push(decode(this.#body));
        this.#body = undefined;
      }
    }

    return frames;
  }
}

/** A frame from its bytes after the length: the type, the header's length, the header, the data. */
function decode(body: Buffer): Frame {
  const kind = String.fromCharCode(body[0] ?? 0);
  const headerLength = body.readUInt32LE(1);
  const end = 5 + headerLength;
  if (end > body.length) {
    throw new EngineError('The worker sent a header longer than its frame.');
  }
  let header: unknown;
  try {
    header = JSON.parse(body.toString('utf8', 5, end));
  } catch (error) {
    throw new EngineError('The worker sent a header that is not JSON.', { cause: error });
  }
  if (typeof header !== 'object' || header === null || Array.isArray(header)) {
    throw new EngineError('The worker sent a header that is not an object.');
  }
  const lengths = (header as Header)['blobs'] ?? [];
  if (!Array.isArray(lengths) || !lengths.every((length) => Number.isSafeInteger(length) && length >= 0)) {
    throw new EngineError('The worker sent a header whose `blobs` are not lengths.');
  }
  const blobs: Uint8Array[] = [];
  let offset = end;
  for (const length of lengths as number[]) {
    if (offset + length > body.length) {
      throw new EngineError('The worker sent data blocks longer than its frame.');
    }
    blobs.push(body.subarray(offset, offset + length));
    offset += length;
  }

  return { kind, header: header as Header, blobs };
}

/**
 * The delay of a timer for the engine's `timeout`, in seconds: what the worker gets for each
 * answer, and a callback for each of its questions.
 *
 * @internal
 */
export function delay(seconds: number): number {
  // Timers longer than 2^31 - 1 milliseconds fire at once; that long is as good as no limit.
  return Math.min(seconds * 1000, 2 ** 31 - 1);
}

/**
 * The frames of the worker protocol over the pipes of the worker process. One frame is read at a
 * time; each read and each write waits at most the engine's timeout for the worker. Once the
 * channel has failed (the worker's output ended, a frame could not be read, the worker did not
 * answer in time, or it was stopped), every read and write fails with the same error.
 *
 * @internal
 */
export class Channel {
  readonly #output: Writable;
  readonly #timeout: number;
  readonly #parser = new FrameParser();

  /** Frames that came before they were read. */
  readonly #frames: Frame[] = [];

  #reader: { resolve: (frame: Frame) => void; reject: (error: unknown) => void } | undefined;
  #writer: { reject: (error: unknown) => void } | undefined;
  #failure: { error: unknown } | undefined;

  /**
   * @param input the worker's standard output
   * @param output the worker's standard input
   * @param timeout seconds to wait for the worker before giving up
   */
  constructor(input: Readable, output: Writable, timeout: number) {
    this.#output = output;
    this.#timeout = timeout;
    input.on('data', (chunk: Buffer) => this.#receive(chunk));
    input.on('end', () => this.fail(EngineError.stopped()));
    input.on('error', (error) => this.fail(EngineError.stopped(), error));
    // Writing to a worker that has ended fails with EPIPE, which must not go unhandled.
    output.on('error', (error) => this.fail(EngineError.stopped(), error));
  }

  get failed(): boolean {
    return this.#failure !== undefined;
  }

  /**
   * Ends the conversation with an error, which the waiting read or write and every later one
   * fails with. The first failure is the one reported.
   */
  fail(error: unknown, cause?: unknown): void {
    if (this.#failure !== undefined) {
      return;
    }
    if (cause !== undefined && error instanceof Error && error.cause === undefined) {
      error.cause = cause;
    }
    this.#failure = { error };
    const reader = this.#reader;
    const writer = this.#writer;
    this.#reader = undefined;
    this.#writer = undefined;
    reader?.reject(error);
    writer?.reject(error);
  }

  /** The next frame of the worker. */
  read(): Promise<Frame> {
    const frame = this.#frames.shift();
    if (frame !== undefined) {
      return Promise.resolve(frame);
    }
    if (this.#failure !== undefined) {
      return Promise.reject(this.#failure.error);
    }
    if (this.#reader !== undefined) {
      return Promise.reject(new EngineError('The fagus worker is read by two requests at once.'));
    }

    return new Promise((resolve, reject) => {
      const timer = this.#timer();
      this.#reader = {
        resolve: (frame) => {
          clearTimeout(timer);
          resolve(frame);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      };
    });
  }

  /** Writes a frame; see {@link encodeFrame}. */
  async write(kind: string, header: Header, blobs: readonly Uint8Array[] = []): Promise<void> {
    await this.send(encodeFrame(kind, header, blobs));
  }

  /**
   * Writes the parts of a frame from {@link encodeFrame}, and waits until the worker has taken
   * them where the pipe is full: a merge of large PDFs does not pile up in memory, and a worker
   * that stops reading is noticed.
   */
  async send(parts: readonly Uint8Array[]): Promise<void> {
    if (this.#failure !== undefined) {
      throw this.#failure.error;
    }
    const output = this.#output;
    let flowing = true;
    output.cork();
    for (const part of parts) {
      if (part.byteLength > 0) {
        flowing = output.write(part) && flowing;
      }
    }
    output.uncork();
    if (flowing) {
      return;
    }
    await new Promise<void>((resolve, reject) => {
      const timer = this.#timer();
      const done = (): void => {
        clearTimeout(timer);
        output.off('drain', drained);
        this.#writer = undefined;
      };
      const drained = (): void => {
        done();
        resolve();
      };
      output.on('drain', drained);
      this.#writer = {
        reject: (error) => {
          done();
          reject(error);
        },
      };
    });
  }

  /** A timer that fails the channel when the worker takes longer than the timeout. */
  #timer(): NodeJS.Timeout {
    return setTimeout(() => this.fail(EngineError.timedOut(this.#timeout)), delay(this.#timeout));
  }

  #receive(chunk: Buffer): void {
    if (this.#failure !== undefined) {
      return;
    }
    let frames: Frame[];
    try {
      frames = this.#parser.push(chunk);
    } catch (error) {
      this.fail(error);

      return;
    }
    for (const frame of frames) {
      const reader = this.#reader;
      if (reader === undefined) {
        this.#frames.push(frame);
      } else {
        this.#reader = undefined;
        reader.resolve(frame);
      }
    }
  }
}
