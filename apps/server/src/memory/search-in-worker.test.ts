import { expect, spyOn, test } from "bun:test";
import { Worker } from "node:worker_threads";
import { searchInWorker } from "./search-in-worker";

const READER = { id: "agt_one", kind: "agent" as const };

test("concurrent searches receive their own replies, and a stopped worker is replaced", async () => {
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
    expect(a.worker).toBe(b.worker);
    // What the reader may not see crosses with the words.
    expect(post.mock.calls[0]?.[0]).toMatchObject({ reader: READER });
    // Replies can arrive in the opposite order to their requests.
    b.worker.emit("message", { id: b.id, result: b.words });
    a.worker.emit("message", { id: a.id, result: a.words });
    expect(await Promise.all([first, second])).toEqual(["first", "second"]);

    const failed = Promise.allSettled([
      searchInWorker("third", {}, READER),
      searchInWorker("fourth", {}, READER),
    ]);
    await a.worker.terminate();
    for (const reply of await failed) {
      expect(reply).toMatchObject({
        reason: new Error("Life's search worker stopped: read again."),
        status: "rejected",
      });
    }

    const recovered = searchInWorker("recovered", {}, READER);
    const c = sent.at(4);
    if (!c) {
      throw new Error("the recovered search must be sent");
    }
    expect(c.worker).not.toBe(a.worker);
    c.worker.emit("message", { id: c.id, result: c.words });
    expect(await recovered).toBe("recovered");
  } finally {
    post.mockRestore();
    await Promise.all(
      [...new Set(sent.map((s) => s.worker))].map((w) => w.terminate())
    );
  }
});
