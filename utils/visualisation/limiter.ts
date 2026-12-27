/**
 * Runs at most `max` jobs at a time, the others in the order they came. A job
 * whose signal is aborted while it waits never starts.
 */
export function createLimiter(max: number) {
  let running = 0;
  const waiting: (() => void)[] = [];

  const next = () => {
    while (running < max && waiting.length > 0) waiting.shift()!();
  };

  return function run<T>(job: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const stopped = () => {
        const at = waiting.indexOf(start);
        if (at >= 0) waiting.splice(at, 1);
        reject(new DOMException("Aborted", "AbortError"));
      };
      const start = () => {
        signal?.removeEventListener("abort", stopped);
        running += 1;
        // a job that throws before its promise is a failed job too
        Promise.resolve()
          .then(job)
          .then(resolve, reject)
          .finally(() => {
            running -= 1;
            next();
          });
      };
      if (signal?.aborted) return stopped();
      signal?.addEventListener("abort", stopped, { once: true });
      waiting.push(start);
      next();
    });
  };
}
