import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";

import { events } from "@voice/db/schema";
import { eq } from "drizzle-orm";
import { z } from "zod";

import {
  CUTTER_AUTH,
  CUTTER_SOURCE,
  createCutterHarness,
  lastEndOf,
  pieceA,
  pieceB,
} from "../../test-support/cutter-harness";
import {
  askIdOfWake,
  readHeyLifeAsk,
} from "../store/conversations/hey-life-asks";
import { setSwitches } from "../store/housekeeping/switches";
import type { Span } from "./cutter";
import { blockFrom } from "./cutter";

const h = createCutterHarness();
beforeAll(() => {
  h.init();
});
afterAll(() => {
  h.drop();
});
beforeEach(() => {
  h.reset();
});

const span = (start: number, kept: number, end = start + kept): Span => ({
  end: end * 1000,
  kept: kept * 1000,
  start: start * 1000,
});

const firstBlock = (
  open: Span[],
  sent: number | null,
  heardAt: number | null,
  now: number
) => blockFrom(open, 0, sent, heardAt, now);

const postWake = (
  app: ReturnType<typeof h.build>,
  source: string,
  start: number,
  end: number
) =>
  app.request(`/sources/${source}/wakes`, {
    body: JSON.stringify({
      end: new Date(end).toISOString(),
      start: new Date(start).toISOString(),
    }),
    headers: { ...CUTTER_AUTH, "Content-Type": "application/json" },
    method: "POST",
  });

test("a wake needs a proven pause after the greeting, even when the phone stops reporting", () => {
  const close = (
    sent: number,
    greeting: { end: number; start: number },
    open = [span(0, 4)]
  ) => blockFrom(open, 0, sent, sent, 8000, [], [greeting]);
  expect(close(4000, { end: 1500, start: 1000 }).last).toBeNull();
  expect(close(5999, { end: 1500, start: 1000 }).last).toBeNull();
  expect(close(6000, { end: 1500, start: 1000 })).toEqual({
    last: 0,
    onSilence: false,
    wakeAt: null,
  });
  expect(close(6000, { end: 5000, start: 4500 }).last).toBeNull();
  expect(
    close(8000, { end: 1500, start: 1000 }, [span(0, 4), span(5, 1)]).last
  ).toBe(1);
  // Regression: detector start 19ms before VAD opens the fragment still matches when [start, end] overlaps.
  expect(close(6000, { end: 600, start: -19 })).toEqual({
    last: 0,
    onSilence: false,
    wakeAt: null,
  });
  // Regression: a nonzero mark ending right as an unrelated segment starts must NOT match it.
  expect(close(6000, { end: 0, start: -500 }).last).toBeNull();
  // Point marks (start === end) still match when contained in the fragment.
  expect(close(6000, { end: 1000, start: 1000 })).toEqual({
    last: 0,
    onSilence: false,
    wakeAt: null,
  });
  // Pre-wake fragments wait until the wake pause completes, then close separately so the wake block stays small.
  expect(
    close(8000, { end: 6200, start: 5500 }, [span(0, 4), span(5, 3)]).last
  ).toBeNull();
  expect(
    close(12_000, { end: 6200, start: 5500 }, [span(0, 4), span(5, 3)])
  ).toEqual({
    last: 0,
    onSilence: false,
    wakeAt: null,
  });
  expect(
    close(123_000, { end: 120_000, start: 119_000 }, [
      span(0, 118),
      span(119, 5),
    ])
  ).toEqual({
    last: 0,
    onSilence: false,
    wakeAt: null,
  });
  // Regression: a greeting spanning two fragments stays in one wake job (never split across the seam).
  expect(
    close(11_000, { end: 5300, start: 3800 }, [span(0, 4), span(4.5, 4.5)])
  ).toEqual({
    last: 1,
    onSilence: false,
    wakeAt: null,
  });
});

test("his speech ending after a wake closes its block at once, with no pause proven", () => {
  // The phone sent nothing past the fragment (sent 4 s): no 2 s pause is proven.
  const close = (speechEnd: number | undefined, open = [span(0, 4)]) =>
    blockFrom(
      open,
      0,
      4000,
      4000,
      8000,
      [],
      [
        {
          end: 1500,
          start: 1000,
          ...(speechEnd !== undefined && { speechEnd }),
        },
      ]
    );
  expect(close(undefined).last).toBeNull();
  // Not yet: the fragment holds kept speech only to 4 s.
  expect(close(4500).last).toBeNull();
  expect(close(3200)).toEqual({ last: 0, onSilence: false, wakeAt: null });
  // Pre-wake speech still goes first as its own block, then the wake's, which closes at the fragment reaching it.
  const open = [span(0, 4), span(5, 3), span(8, 3)];
  const marked = { end: 6200, speechEnd: 7500, start: 5500 };
  expect(blockFrom(open, 0, 8000, 8000, 9000, [], [marked]).last).toBe(0);
  expect(blockFrom(open, 1, 8000, 8000, 9000, [], [marked]).last).toBe(1);
  // His kept speech ended before the speech end: a later fragment starting past it never closes the wake's block.
  expect(
    blockFrom(
      [span(0, 3), span(3.5, 2)],
      0,
      5500,
      5500,
      9000,
      [],
      [
        {
          end: 1500,
          speechEnd: 3200,
          start: 1000,
        },
      ]
    ).last
  ).toBeNull();
  // Without a greeting in the block, a speech end closes nothing.
  expect(
    blockFrom(
      [span(0, 4)],
      0,
      4000,
      4000,
      8000,
      [],
      [
        {
          end: 9500,
          speechEnd: 3000,
          start: 9000,
        },
      ]
    ).last
  ).toBeNull();
});

test("a second wake never keeps the first one's block open", () => {
  const first = { end: 1500, speechEnd: 3200, start: 1000 };
  const second = { end: 9500, start: 9000 };
  const open = [span(0, 4), span(8.5, 3)];
  const close = (from: number, sent: number, greetings = [first, second]) =>
    blockFrom(open, from, sent, sent, 16_000, [], greetings).last;
  // The first closes at its own speech end, the second waits for its own pause.
  expect(close(0, 11_500)).toBe(0);
  expect(close(1, 11_500)).toBeNull();
  expect(close(1, 13_500)).toBe(1);
  // Said twice in one stretch: the first greeting anchors it, so nothing splits between them.
  expect(
    blockFrom(
      [span(0, 4), span(4.5, 3)],
      0,
      9500,
      9500,
      16_000,
      [],
      [
        { end: 1500, start: 1000 },
        { end: 5500, start: 5000 },
      ]
    ).last
  ).toBe(1);
});

test("a closed speech end posted by the phone closes the ask it belongs to, an open one never does", async () => {
  setSwitches(h.env.db, { heyLife: true });
  const app = h.build();
  const greeting = (pieceA.map.segments[1]?.[0] ?? 0) + 500;
  const postEnd = async (at: number, closed?: boolean) => {
    const response = await app.request(
      `/sources/${CUTTER_SOURCE}/wakes/speech-end`,
      {
        body: JSON.stringify({
          closed,
          speechEnd: new Date(at).toISOString(),
          start: new Date(greeting).toISOString(),
        }),
        headers: { ...CUTTER_AUTH, "Content-Type": "application/json" },
        method: "POST",
      }
    );
    expect(await response.json()).toEqual({ accepted: true });
    const ask = askIdOfWake(h.env.db, greeting);
    return ask === null ? null : readHeyLifeAsk(h.env.db, ask)?.closedAt;
  };
  try {
    expect((await h.putFragment(app, pieceA)).status).toBe(200);
    await postWake(app, CUTTER_SOURCE, greeting, greeting + 1000);
    expect(await postEnd(greeting + 2000)).toBeNull();
    expect(await postEnd(greeting + 2500, true)).toEqual(
      new Date(greeting + 2500)
    );
  } finally {
    await app.s.worker.stop();
  }
});

test("a speech end is taken only for the wake the server holds", async () => {
  const postEnd = async (
    app: ReturnType<typeof h.build>,
    start: number,
    at: number,
    source = CUTTER_SOURCE
  ): Promise<unknown> =>
    await (
      await app.request(`/sources/${source}/wakes/speech-end`, {
        body: JSON.stringify({
          speechEnd: new Date(at).toISOString(),
          start: new Date(start).toISOString(),
        }),
        headers: { ...CUTTER_AUTH, "Content-Type": "application/json" },
        method: "POST",
      })
    ).json();
  setSwitches(h.env.db, { heyLife: true });
  const app = h.build();
  const greeting = (pieceA.map.segments[1]?.[0] ?? 0) + 500;
  try {
    expect((await h.putFragment(app, pieceA)).status).toBe(200);
    // No wake held yet.
    expect(await postEnd(app, greeting, greeting + 2000)).toEqual({
      accepted: false,
    });
    expect(
      await (
        await postWake(app, CUTTER_SOURCE, greeting, greeting + 1000)
      ).json()
    ).toEqual({
      accepted: true,
    });
    // Another wake, another source, or an end before the wake: refused.
    expect(await postEnd(app, greeting + 5000, greeting + 6000)).toEqual({
      accepted: false,
    });
    expect(await postEnd(app, greeting, greeting + 2000, "other")).toEqual({
      accepted: false,
    });
    expect(await postEnd(app, greeting, greeting - 1)).toEqual({
      accepted: false,
    });
    // The phone heard on but sent through only the fragment's end: no pause is proven, so the wake's block waits...
    await h.report(app, lastEndOf(pieceA) + 10_000, lastEndOf(pieceA));
    await app.s.worker.work();
    expect(h.jobs()).toHaveLength(0);
    // ...until his speech end, inside the fragment, closes it.
    expect(await postEnd(app, greeting, lastEndOf(pieceA) - 200)).toEqual({
      accepted: true,
    });
    await app.s.worker.work();
    expect(h.jobs()).toMatchObject([{ endedOnSilence: false }]);
  } finally {
    await app.s.worker.stop();
  }
});

test("a wake posted again drops the speech end it had", async () => {
  setSwitches(h.env.db, { heyLife: true });
  const app = h.build();
  const greeting = (pieceA.map.segments[1]?.[0] ?? 0) + 500;
  const wake = async (): Promise<unknown> =>
    await (
      await postWake(app, CUTTER_SOURCE, greeting, greeting + 1000)
    ).json();
  try {
    expect(await wake()).toEqual({ accepted: true });
    expect(
      await (
        await app.request(`/sources/${CUTTER_SOURCE}/wakes/speech-end`, {
          body: JSON.stringify({
            speechEnd: new Date(lastEndOf(pieceA) - 200).toISOString(),
            start: new Date(greeting).toISOString(),
          }),
          headers: { ...CUTTER_AUTH, "Content-Type": "application/json" },
          method: "POST",
        })
      ).json()
    ).toEqual({ accepted: true });
    expect(await wake()).toEqual({ accepted: true });
    await h.report(app, lastEndOf(pieceA) + 10_000, lastEndOf(pieceA));
    expect((await h.putFragment(app, pieceA)).status).toBe(200);
    await app.s.worker.work();
    expect(h.jobs()).toHaveLength(0);
  } finally {
    await app.s.worker.stop();
  }
});

test("a speech end that comes before its fragment closes the block when the fragment lands", async () => {
  setSwitches(h.env.db, { heyLife: true });
  const app = h.build();
  const greeting = (pieceA.map.segments[1]?.[0] ?? 0) + 500;
  try {
    expect(
      await (
        await postWake(app, CUTTER_SOURCE, greeting, greeting + 1000)
      ).json()
    ).toEqual({ accepted: true });
    expect(
      await (
        await app.request(`/sources/${CUTTER_SOURCE}/wakes/speech-end`, {
          body: JSON.stringify({
            speechEnd: new Date(lastEndOf(pieceA) - 200).toISOString(),
            start: new Date(greeting).toISOString(),
          }),
          headers: { ...CUTTER_AUTH, "Content-Type": "application/json" },
          method: "POST",
        })
      ).json()
    ).toEqual({ accepted: true });
    await app.s.worker.work();
    expect(h.jobs()).toHaveLength(0);
    // No pause proven: the phone heard on, sent through the fragment's end only.
    await h.report(app, lastEndOf(pieceA) + 10_000, lastEndOf(pieceA));
    expect((await h.putFragment(app, pieceA)).status).toBe(200);
    await app.s.worker.work();
    expect(h.jobs()).toMatchObject([{ endedOnSilence: false }]);
  } finally {
    await app.s.worker.stop();
  }
});

test("he spoke on after his speech end: the block after the wake's closes at his next one", () => {
  // The wake's block (fragment 0) is a job already; his continuation is fragment 1, 2 s later.
  const greeting = { end: 1500, start: 1000 };
  const later = [span(6, 3), span(9.5, 2)];
  // No speech end in it: it waits for a pause the phone proves.
  expect(
    blockFrom(later, 0, 11_500, 11_500, 12_000, [], [greeting]).last
  ).toBeNull();
  expect(
    blockFrom(
      later,
      0,
      11_500,
      11_500,
      12_000,
      [],
      [
        {
          ...greeting,
          speechEnd: 8800,
        },
      ]
    )
  ).toEqual({ last: 0, onSilence: false, wakeAt: null });
  // A speech end in no fragment of it closes nothing.
  expect(
    blockFrom(
      later,
      0,
      11_500,
      11_500,
      12_000,
      [],
      [
        {
          ...greeting,
          speechEnd: 9200,
        },
      ]
    ).last
  ).toBeNull();
});

test("a speech end after the wake's job is done closes his continuation's block", async () => {
  const postEnd = async (start: number, at: number): Promise<unknown> =>
    await (
      await app.request(`/sources/${CUTTER_SOURCE}/wakes/speech-end`, {
        body: JSON.stringify({
          speechEnd: new Date(at).toISOString(),
          start: new Date(start).toISOString(),
        }),
        headers: { ...CUTTER_AUTH, "Content-Type": "application/json" },
        method: "POST",
      })
    ).json();
  setSwitches(h.env.db, { heyLife: true });
  const app = h.build();
  const greeting = (pieceA.map.segments[1]?.[0] ?? 0) + 500;
  try {
    expect(
      await (
        await postWake(app, CUTTER_SOURCE, greeting, greeting + 1000)
      ).json()
    ).toEqual({ accepted: true });
    await h.report(app, lastEndOf(pieceB) + 10_000, lastEndOf(pieceA));
    expect((await h.putFragment(app, pieceA)).status).toBe(200);
    expect(await postEnd(greeting, lastEndOf(pieceA) - 200)).toEqual({
      accepted: true,
    });
    await app.s.worker.work();
    expect(h.jobs().map((j) => j.state)).toEqual(["completed"]);
    // He spoke on: no pause is proven after it, yet his next speech end closes it at once.
    expect((await h.putFragment(app, pieceB)).status).toBe(200);
    await app.s.worker.work();
    expect(h.jobs()).toHaveLength(1);
    expect(await postEnd(greeting, lastEndOf(pieceB) - 200)).toEqual({
      accepted: true,
    });
    await app.s.worker.work();
    expect(h.jobs().map((j) => j.pages)).toEqual([pieceA.pages, pieceB.pages]);
    // Past the longest an ask listens, no more.
    expect(await postEnd(greeting, greeting + 1000 + 120_001)).toEqual({
      accepted: false,
    });
  } finally {
    await app.s.worker.stop();
  }
});

test("a wake on a later fragment splits pre-wake fragments into their own job", async () => {
  setSwitches(h.env.db, { heyLife: true });
  const app = h.build();
  const greeting = (pieceB.map.segments[0]?.[0] ?? 0) + 100;
  try {
    expect((await h.putFragment(app, pieceA)).status).toBe(200);
    expect((await h.putFragment(app, pieceB)).status).toBe(200);
    expect(
      await (
        await postWake(app, CUTTER_SOURCE, greeting, greeting + 800)
      ).json()
    ).toEqual({ accepted: true });
    // Before the 2 s pause (phone still hearing speech), neither fragment closes so pre-wake won't clog the worker.
    await h.report(app, lastEndOf(pieceB) + 1000, lastEndOf(pieceB));
    await app.s.worker.work();
    expect(h.jobs()).toHaveLength(0);
    // Once the 2 s pause is proven, pre-wake (`a`) and wake (`b`) close as two separate jobs.
    await h.report(app, lastEndOf(pieceB) + 3000, lastEndOf(pieceB) + 2000);
    await app.s.worker.work();
    expect(h.jobs().map((j) => j.pages)).toEqual([pieceA.pages, pieceB.pages]);
    const wakeJob = h
      .jobs()
      .find((j) => JSON.stringify(j.pages) === JSON.stringify(pieceB.pages));
    // Both jobs run at once, so which finishes first is a race: compare the set.
    const completed = h.env.db
      .select()
      .from(events)
      .where(eq(events.name, "mai.completed"))
      .all()
      .map((e) => z.object({ job: z.string() }).parse(e.fields).job);
    expect(completed).toHaveLength(2);
    for (const job of h.jobs()) {
      expect(completed.filter((id) => id === job.id)).toHaveLength(1);
    }
    expect(
      h.env.db
        .select()
        .from(events)
        .where(eq(events.name, "wake.clip"))
        .all()
        .map((e) => e.fields)
    ).toEqual([
      { end: wakeJob?.preparedDurationSeconds, job: wakeJob?.id, start: 0.1 },
    ]);
  } finally {
    await app.s.worker.stop();
  }
});

test("a wake mark needs its end 0 to 5 s after its start", async () => {
  setSwitches(h.env.db, { heyLife: true });
  const app = h.appWith();
  expect((await postWake(app, CUTTER_SOURCE, 10_000, 9999)).status).toBe(400);
  expect((await postWake(app, CUTTER_SOURCE, 10_000, 15_001)).status).toBe(400);
  expect(
    await (await postWake(app, CUTTER_SOURCE, 10_000, 15_000)).json()
  ).toEqual({
    accepted: true,
  });
});

test("a live wake hint only accelerates its own source when the switch is on, without a press, and records its clip", async () => {
  // The greeting starts 500 ms into `a`'s second kept stretch: its first stretch is speech before it.
  const greeting = (pieceA.map.segments[1]?.[0] ?? 0) + 500;
  const hint = async (
    app: ReturnType<typeof h.build>,
    source = CUTTER_SOURCE
  ): Promise<unknown> =>
    await (await postWake(app, source, greeting, greeting + 1000)).json();
  setSwitches(h.env.db, { heyLife: false });
  expect(await hint(h.appWith())).toEqual({ accepted: false });
  setSwitches(h.env.db, { heyLife: true });
  const app = h.build();
  try {
    expect((await h.putFragment(app, pieceA)).status).toBe(200);
    expect(await hint(app, "other")).toEqual({ accepted: true });
    await h.report(app, lastEndOf(pieceA) + 3000, lastEndOf(pieceA) + 2000);
    await app.s.worker.work();
    expect(h.jobs()).toHaveLength(0);
    expect(await hint(app)).toEqual({ accepted: true });
    expect(await hint(app)).toEqual({ accepted: true });
    await app.s.worker.work();
    expect(h.jobs()).toMatchObject([{ endedOnSilence: false }]);
    expect(h.uploads()).toHaveLength(1);
    const [job] = h.jobs();
    expect(job?.state).toBe("completed");
    // In the block's seconds: the first stretch (1 s) and its separator (0.4 s), then 0.5 s.
    expect(
      h.env.db
        .select()
        .from(events)
        .where(eq(events.name, "wake.clip"))
        .all()
        .map((e) => e.fields)
    ).toEqual([
      { end: job?.preparedDurationSeconds, job: job?.id, start: 1.9 },
    ]);
    const changes = z
      .object({
        jobs: z.array(
          z.object({
            id: z.string(),
            wakeRange: z
              .object({
                closed: z.boolean(),
                end: z.string(),
                speechEnd: z.string().nullable(),
                start: z.string(),
              })
              .nullable(),
          })
        ),
        presses: z.array(z.unknown()),
      })
      .parse(
        await (
          await app.request("/changes?since=0&wait=0", { headers: CUTTER_AUTH })
        ).json()
      );
    expect(changes.presses).toEqual([]);
    expect(changes.jobs.find((j) => j.id === job?.id)?.wakeRange).toEqual({
      closed: false,
      end: new Date(greeting + 1000).toISOString(),
      speechEnd: null,
      start: new Date(greeting).toISOString(),
    });
  } finally {
    await app.s.worker.stop();
  }
});

test("close rules: a pause the phone saw closes a block of a minute at 5 s, any block at 30 s", () => {
  const now = 10_000_000;
  expect(firstBlock([span(0, 70)], 76_000, 90_000, now)).toMatchObject({
    last: 0,
    onSilence: false,
  });
  expect(firstBlock([span(0, 40)], 46_000, 90_000, now).last).toBeNull();
  expect(firstBlock([span(0, 40)], 70_000, 90_000, now)).toMatchObject({
    last: 0,
    onSilence: true,
  });
  expect(
    firstBlock([span(0, 70), span(76, 10)], 86_000, 90_000, now).last
  ).toBe(0);
  expect(firstBlock([span(0, 70)], 71_000, 90_000, now).last).toBeNull();
  const late = [span(0, 10), span(5000, 10)];
  expect(firstBlock(late, 5_010_000, 5_020_000, 5_015_000).last).toBe(0);
});

test("close rules: the server's clock closes 30 s after the last speech once the phone had nothing left", () => {
  const end = 40_000;
  // Nothing left on the phone (sent reached heard-through): 30 s later by the server's clock.
  expect(firstBlock([span(0, 40)], end, end, end + 29_000)).toEqual({
    last: null,
    onSilence: false,
    wakeAt: end + 30_000,
  });
  expect(firstBlock([span(0, 40)], end, end, end + 30_000).last).toBe(0);
  // Speech the phone hasn't sent yet: no clock, the phone's next word decides.
  expect(firstBlock([span(0, 40)], end, end + 5000, end + 60_000)).toEqual({
    last: null,
    onSilence: false,
    wakeAt: null,
  });
  // Talk resumed 30 s or more later: it starts the next block.
  const resumed = [span(0, 40), span(75, 5)];
  expect(firstBlock(resumed, 80_000, 80_000, 90_000).last).toBe(0);
  // Nothing said by the phone yet: only the cap.
  expect(firstBlock([span(0, 40)], null, null, end + 60_000).last).toBeNull();
});

test("close rules: 2 minutes cap a block at its widest gap after 1.5; a seam only without a pause", () => {
  const now = 10_000_000;
  // 50 + 50 s, a 4 s pause, 10 s, a seam (gap 0), 20 s: the pause, past 1.5 min, wins.
  const talk = [span(0, 50), span(50, 50), span(104, 10), span(114, 20)];
  expect(firstBlock(talk, 120_000, 200_000, now).last).toBe(1);
  // Talk with no pause: cut at the first seam past 1.5 minutes.
  const seams = [span(0, 60), span(60, 40), span(100, 40)];
  expect(firstBlock(seams, 130_000, 200_000, now).last).toBe(1);
  // One fragment over 2 minutes is a block of its own; the cap says nothing of what followed.
  expect(firstBlock([span(0, 130)], 130_000, 200_000, now)).toMatchObject({
    last: 0,
    onSilence: false,
  });
});
