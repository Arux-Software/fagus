import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Engine, type EngineOptions, type ExchangeOptions } from '../../src/engine.ts';
import type { Frame } from '../../src/internal/channel.ts';
import { RUNNER, type RunnerOptions } from '../../src/internal/runner.ts';
import { VERSION } from '../../src/internal/version.ts';
import type { Answer, Settings } from './fake-worker.ts';

const worker = pathToFileURL(fileURLToPath(new URL('fake-worker.ts', import.meta.url))).href;

const directory = mkdtempSync(join(tmpdir(), 'fagus-fake-'));
process.on('exit', () => rmSync(directory, { recursive: true, force: true }));

let count = 0;

/**
 * Writes a module that runs the stand-in worker with `settings` and returns its path, which the
 * engine runs with Node ({@link nodeEngine}). The stand-in is of this package's release unless the settings
 * say otherwise.
 */
export function fake(settings: Settings = {}): string {
  const path = join(directory, `fake-${++count}.mjs`);
  const all = { version: VERSION, ...settings };
  writeFileSync(path, `import { serve } from ${JSON.stringify(worker)};\nawait serve(${JSON.stringify(all)});\n`);

  return path;
}

/** An engine whose worker is a stand-in with `settings`. */
export function fakeEngine(settings: Settings = {}, options: EngineOptions = {}): Engine {
  return nodeEngine(fake(settings), options);
}

/**
 * An engine that runs `binary`, a module of {@link fake}, with Node, or with `runner` (the program
 * and its first arguments), through the option the package keeps for its tests.
 */
export function nodeEngine(binary: string, options: EngineOptions = {}, runner: readonly string[] = [process.execPath]): Engine {
  const all: RunnerOptions = { binary, ...options, [RUNNER]: runner };

  return new Engine(all);
}

/** What a PDF of the stand-in tells about the request it answered. */
export interface Report {
  /** The process that wrote it. */
  readonly pid: number;
  /** The number of the document in that process, from 1. */
  readonly n: number;
  /** The request it answered: `R`, `M` or `G`. */
  readonly kind: string;
  /** The `memoryBudget` and `timeLimit` of the request. */
  readonly limits: Record<string, number>;
  /** The answers to its questions, by URL; null for a resource that was not found. */
  readonly answers: Record<string, string | null>;
  /** The answers to the questions of `signing`, in order. */
  readonly signing: readonly Answer[];
  /** The fonts the process was given, as text. */
  readonly fonts: string[];
  /** The arguments of the process. */
  readonly args: string[];
  /** The header of the request. */
  readonly header: Record<string, unknown>;
}

export function parse(pdf: Uint8Array | undefined): Report {
  const text = Buffer.from(pdf ?? []).toString();
  const match = /^%PDF-fake pid=(\d+) n=(\d+)\n(.*)$/s.exec(text);
  if (match === null) {
    throw new Error(`Not a PDF of the stand-in: ${text}`);
  }

  return { pid: Number(match[1]), n: Number(match[2]), ...(JSON.parse(match[3] ?? '{}') as Omit<Report, 'pid' | 'n'>) };
}

/** Renders `<p>x</p>` and returns what the stand-in tells about it. */
export async function render(engine: Engine, header: Record<string, unknown> = {}, options: ExchangeOptions = {}): Promise<Report> {
  const frame: Frame = await engine.exchange('R', { html: 0, ...header }, [Buffer.from('<p>x</p>')], options);

  return parse(frame.blobs[0]);
}

/** Whether a process runs, as far as this user may see it. */
export function running(pid: number): boolean {
  try {
    process.kill(pid, 0);

    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** Waits until a process has ended, at most `milliseconds`; whether it has. */
export async function ended(pid: number, milliseconds = 3000): Promise<boolean> {
  const deadline = Date.now() + milliseconds;
  while (running(pid)) {
    if (Date.now() > deadline) {
      return false;
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }

  return true;
}
