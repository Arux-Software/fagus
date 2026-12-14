import { Engine } from '../engine.ts';

/** The engine documents render with unless one is given, once there is one. */
let shared: Engine | undefined;

/** Whether this module made the shared engine, rather than `useSharedEngine()` set it. */
let made = false;

/**
 * The engine documents render with unless one is given: the one set with `Fagus.useEngine()`,
 * or one with the binary from FAGUS_BINARY, the platform package or the PATH, made with the first
 * call. It lives here rather than in `Fagus`, so that `Document` reaches it without importing the
 * module that imports `Document`.
 *
 * @internal
 */
export function sharedEngine(): Engine {
  if (shared === undefined) {
    shared = new Engine();
    made = true;
  }

  return shared;
}

/**
 * Sets the shared engine, or forgets it with null, so that the next call makes one. An engine
 * this module made is closed when it is replaced, as nothing else would end its worker before the
 * process ends; one that was given belongs to whoever gave it.
 *
 * @internal
 */
export function useSharedEngine(engine: Engine | null): void {
  const previous = shared;
  if (made && previous !== undefined && previous !== engine) {
    previous.close().catch(() => {});
  }
  shared = engine ?? undefined;
  made = false;
}
