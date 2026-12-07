/**
 * Lightweight FIFO async mutex for serializing state transitions
 * on a single course offering under concurrent async requests.
 */
export class AsyncMutex {
  #tail = Promise.resolve();

  /**
   * Executes `fn` exclusively after all previously queued tasks finish.
   * @template T
   * @param {() => Promise<T> | T} fn
   * @returns {Promise<T>}
   */
  runExclusive(fn) {
    const run = this.#tail.then(() => fn());
    // Keep the chain alive even if `fn` throws, so subsequent callers are not blocked.
    this.#tail = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  }
}
