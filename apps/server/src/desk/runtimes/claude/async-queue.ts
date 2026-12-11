/** A single-consumer async iterable fed by `push`: `end` closes it once what was pushed is read; a later push is dropped. */
export function asyncQueue<T>() {
  const queued: T[] = [];
  let waiting: ((r: IteratorResult<T>) => void) | undefined;
  let isClosed = false;
  const iterable: AsyncIterable<T> = {
    [Symbol.asyncIterator]: () => ({
      next() {
        const next = queued.shift();
        if (next !== undefined) {
          return Promise.resolve({ done: false, value: next });
        }
        if (isClosed) {
          return Promise.resolve({ done: true, value: undefined });
        }
        return new Promise((resolve) => {
          waiting = resolve;
        });
      },
    }),
  };
  return {
    end() {
      isClosed = true;
      waiting?.({ done: true, value: undefined });
      waiting = undefined;
    },
    iterable,
    push(value: T) {
      if (isClosed) {
        return;
      }
      if (waiting) {
        const resolve = waiting;
        waiting = undefined;
        resolve({ done: false, value });
      } else {
        queued.push(value);
      }
    },
  };
}
