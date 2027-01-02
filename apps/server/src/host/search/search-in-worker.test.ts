import { expect, jest, spyOn, test } from "bun:test";
import { Worker } from "node:worker_threads";

import { searchInWorker } from "./search-in-worker";

test("concurrent searches fan out across the worker pool, and a stopped worker is replaced", async () => {
  const sent: { id: number; words: string; worker: Worker }[] = [];
  const post = spyOn(Worker.prototype, "postMessage").mockImplementation(
    function postMessage(
      this: Worker,
      { id, words }: { id: number; words: string }
    ) {
      sent.push({ id, words, worker: this });
    }
  );
  try {
    const first = searchInWorker("first", {});
    const second = searchInWorker("second", {});
    const [a, b] = sent;
    if (!(a && b)) {
      throw new Error("both searches must be sent");
    }
    // Concurrent searches use distinct workers so they do not queue head-of-line.
    expect(a.worker).not.toBe(b.worker);
    // Replies can arrive in the opposite order to their requests.
    b.worker.emit("message", { id: b.id, result: b.words });
    a.worker.emit("message", { id: a.id, result: a.words });
    expect(await Promise.all([first, second])).toEqual(["first", "second"]);

    // Terminating one worker rejects only its own pending request, not a healthy peer's.
    const third = searchInWorker("third", {});
    const fourth = searchInWorker("fourth", {});
    const c = sent[2];
    const d = sent[3];
    if (!(c && d)) {
      throw new Error("third and fourth searches must be sent");
    }
    await c.worker.terminate();
    d.worker.emit("message", { id: d.id, result: d.words });
    const [thirdResult, fourthResult] = await Promise.allSettled([
      third,
      fourth,
    ]);
    expect(thirdResult).toMatchObject({
      reason: new Error("Life's search worker stopped: read again."),
      status: "rejected",
    });
    expect(fourthResult).toEqual({ status: "fulfilled", value: "fourth" });

    // Next search still succeeds using a live worker (never the terminated one).
    const recovered = searchInWorker("recovered", {});
    const e = sent.at(4);
    if (!e) {
      throw new Error("the recovered search must be sent");
    }
    expect(e.worker).not.toBe(c.worker);
    e.worker.emit("message", { id: e.id, result: e.words });
    expect(await recovered).toBe("recovered");
  } finally {
    post.mockRestore();
    await Promise.all(
      [...new Set(sent.map((s) => s.worker))].map((w) => w.terminate())
    );
  }
});

// Regression (spare-search-workers, 2 Jan 2027): every burst left three workers for good, 400 MB more in each process.
test("spare-search-workers: once idle the spares end, and one stays warm", async () => {
  jest.useFakeTimers();
  const sent: { id: number; worker: Worker }[] = [];
  const ended: Worker[] = [];
  const post = spyOn(Worker.prototype, "postMessage").mockImplementation(
    function postMessage(this: Worker, { id }: { id: number }) {
      sent.push({ id, worker: this });
    }
  );
  const end = spyOn(Worker.prototype, "terminate").mockImplementation(
    function terminate(this: Worker) {
      ended.push(this);
      return Promise.resolve(0);
    }
  );
  const answer = (s: (typeof sent)[number]) =>
    s.worker.emit("message", { id: s.id, result: "" });
  try {
    const burst = ["a", "b", "c"].map((w) => searchInWorker(w, {}));
    const [first, second, third] = [...sent];
    if (!(first && second && third)) {
      throw new Error("the three searches must be sent");
    }
    answer(first);
    answer(second);
    jest.advanceTimersByTime(3 * 60_000);
    // The third still reads: only the idle spare ended.
    expect(ended).toEqual([second.worker]);
    answer(third);
    await Promise.all(burst);
    jest.advanceTimersByTime(3 * 60_000);
    expect(ended).toEqual([second.worker, third.worker]);
    const after = searchInWorker("d", {});
    expect(sent.at(-1)?.worker).toBe(first.worker);
    answer(sent.at(-1) ?? first);
    await after;
  } finally {
    post.mockRestore();
    end.mockRestore();
    jest.useRealTimers();
    await Promise.all(
      [...new Set(sent.map((s) => s.worker))].map((w) => w.terminate())
    );
  }
});
