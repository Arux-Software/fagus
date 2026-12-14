import type { EngineOptions } from '../engine.ts';

/**
 * The key of the option that runs the binary through another program, for the tests: they start
 * a stand-in for the worker written in JavaScript with `[process.execPath]`, as Windows cannot run
 * a script by its path. A symbol of this module rather than a named option, so that it cannot come
 * in with configuration spread into `new Engine({...})`: only code that imports this module, which
 * the package does not export, can set it.
 *
 * @internal
 */
export const RUNNER: unique symbol = Symbol('fagus.runner');

/**
 * The options of an engine with the program, with its first arguments, that runs `binary`, which
 * follows them.
 *
 * @internal
 */
export interface RunnerOptions extends EngineOptions {
  readonly [RUNNER]?: readonly string[] | undefined;
}
