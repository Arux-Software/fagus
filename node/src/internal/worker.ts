import { type ChildProcess, spawn } from 'node:child_process';
import type { Sandbox } from '../engine.ts';
import { EngineError } from '../errors.ts';
import { Channel } from './channel.ts';

/**
 * The most of the worker's error output that goes into a message, in bytes.
 */
const MAX_OUTPUT = 4096;

/**
 * One `fagus worker` process: its channel, what its hello said, and the end of its error output.
 *
 * @internal
 */
export class Worker {
  /** The path of the binary, as messages name it. */
  readonly binary: string;
  readonly channel: Channel;
  version = '';
  sandbox: Sandbox = 'off';
  /** The documents it has answered. */
  documents = 0;

  readonly #child: ChildProcess;
  readonly #closed: Promise<void>;
  #exit: { code: number | null; signal: NodeJS.Signals | null } | undefined;
  #spawnError: Error | undefined;

  /**
   * The last bytes of the error output, since it was last taken. In memory rather than in a file
   * as in the PHP package: Node reads the pipe as the worker writes, so it never fills up.
   */
  #errors: Buffer[] = [];
  #errorsLength = 0;

  private constructor(child: ChildProcess, binary: string, timeout: number) {
    this.#child = child;
    this.binary = binary;
    // Node creates the three pipes that spawn() asks for, also for a process that fails to start.
    const { stdin, stdout, stderr } = child;
    if (stdin === null || stdout === null || stderr === null) {
      throw EngineError.notStarted(binary, 'It has no pipes.');
    }
    this.channel = new Channel(stdout, stdin, timeout);
    stderr.on('data', (chunk: Buffer) => this.#collect(chunk));
    // The error output only adds to messages; that it fails must not end the process of the caller.
    stderr.on('error', () => {});
    let started = false;
    child.once('spawn', () => {
      started = true;
    });
    this.#closed = new Promise((resolve) => {
      child.once('close', (code, signal) => {
        this.#exit = { code, signal };
        this.channel.fail(EngineError.stopped());
        resolve();
      });
      child.on('error', (error) => {
        // Only a process that could not be started ends with this; an error in killing one
        // that runs leaves it running.
        if (!started) {
          this.#spawnError = error;
          this.channel.fail(EngineError.notStarted(binary, error.message, error));
          resolve();
        }
      });
    });
  }

  /**
   * Starts a process. The binary and its arguments go to the system as they are, without a shell,
   * so that paths with spaces need no quotes, on Windows too.
   *
   * @param command the program to run: the binary, or a program that runs it (a test's stand-in)
   * @param binary the path of the binary, as messages name it
   * @param timeout seconds to wait for each answer
   */
  static spawn(command: string, args: readonly string[], binary: string, timeout: number): Worker {
    let child: ChildProcess;
    try {
      child = spawn(command, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    } catch (error) {
      throw EngineError.notStarted(binary, error instanceof Error ? error.message : String(error), error);
    }

    return new Worker(child, binary, timeout);
  }

  /** Whether it can take a request: it runs, and its channel has not failed. */
  get alive(): boolean {
    return this.#exit === undefined && this.#spawnError === undefined && !this.channel.failed;
  }

  /** How it ended, once it has. */
  get exit(): { readonly code: number | null; readonly signal: NodeJS.Signals | null } | undefined {
    return this.#exit;
  }

  /** Why it could not be started, if it could not. */
  get spawnError(): Error | undefined {
    return this.#spawnError;
  }

  /**
   * Whether it has ended within `milliseconds`. The wait keeps Node running unless `ref` is false,
   * for a worker that ends in the background.
   */
  settled(milliseconds: number, ref = true): Promise<boolean> {
    if (this.#exit !== undefined || this.#spawnError !== undefined) {
      return Promise.resolve(true);
    }

    return new Promise((resolve) => {
      const timer = setTimeout(() => resolve(false), milliseconds);
      if (!ref) {
        timer.unref();
      }
      void this.#closed.then(() => {
        clearTimeout(timer);
        resolve(true);
      });
    });
  }

  /**
   * Closes its input; a worker ends when it has read everything before. Nothing is sent or read
   * after.
   */
  end(): void {
    this.channel.fail(EngineError.stopped());
    this.#child.stdin?.end();
  }

  /**
   * Terminates it at once, for a worker that may be busy or stuck. A waiting read or write fails
   * with `reason`.
   */
  kill(reason: unknown = EngineError.stopped()): void {
    this.channel.fail(reason);
    if (this.#exit === undefined && this.#spawnError === undefined) {
      this.#child.kill('SIGKILL');
    }
  }

  /**
   * Lets Node end while the worker idles (`ref(false)`), or keeps it running while a request
   * needs the worker. The process and each of its pipes count on their own.
   */
  ref(keep: boolean): void {
    const child = this.#child;
    for (const handle of [child, child.stdin, child.stdout, child.stderr]) {
      const counted = handle as { ref?: () => void; unref?: () => void } | null;
      if (keep) {
        counted?.ref?.();
      } else {
        counted?.unref?.();
      }
    }
  }

  /** The error output since it was last taken, at most its last 4096 bytes. */
  takeErrors(): string {
    const output = Buffer.concat(this.#errors);
    this.#errors = [];
    this.#errorsLength = 0;

    return output.subarray(Math.max(0, output.length - MAX_OUTPUT)).toString('utf8');
  }

  #collect(chunk: Buffer): void {
    this.#errors.push(chunk);
    this.#errorsLength += chunk.length;
    // Drops the chunks the last 4096 bytes no longer need.
    let first = this.#errors[0];
    while (first !== undefined && this.#errorsLength - first.length >= MAX_OUTPUT) {
      this.#errors.shift();
      this.#errorsLength -= first.length;
      first = this.#errors[0];
    }
  }
}
