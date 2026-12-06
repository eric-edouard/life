import { expect, spyOn, test } from "bun:test";
import { Worker } from "node:worker_threads";
import { searchInWorker } from "./search-in-worker";

const READER = { id: "agt_one", kind: "agent" as const };

test("concurrent searches fan out across the worker pool, and a stopped worker is replaced", async () => {
  const sent: { id: number; words: string; worker: Worker }[] = [];
  const post = spyOn(Worker.prototype, "postMessage").mockImplementation(
    function (this: Worker, { id, words }: { id: number; words: string }) {
      sent.push({ id, words, worker: this });
    }
  );
  try {
    const first = searchInWorker("first", {}, READER);
    const second = searchInWorker("second", {}, READER);
    const [a, b] = sent;
    if (!(a && b)) {
      throw new Error("both searches must be sent");
    }
    // Concurrent searches use distinct workers so they do not queue head-of-line.
    expect(a.worker).not.toBe(b.worker);
    // What the reader may not see crosses with the words.
    expect(post.mock.calls[0]?.[0]).toMatchObject({ reader: READER });
    // Replies can arrive in the opposite order to their requests.
    b.worker.emit("message", { id: b.id, result: b.words });
    a.worker.emit("message", { id: a.id, result: a.words });
    expect(await Promise.all([first, second])).toEqual(["first", "second"]);

    // Terminating one worker rejects only its own pending request, not a healthy peer's.
    const third = searchInWorker("third", {}, READER);
    const fourth = searchInWorker("fourth", {}, READER);
    const [, , c, d] = sent;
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
    const recovered = searchInWorker("recovered", {}, READER);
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
