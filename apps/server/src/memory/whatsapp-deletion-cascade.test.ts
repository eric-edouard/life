import { expect, onTestFinished, setSystemTime, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { clock, DAY } from "../core/clock";
import { appendJsonl, writeWhole } from "../core/files";
import { digest } from "../core/hash";
import { setSettings, settings } from "../core/settings";
import { Observation } from "../records/observation";
import { Unit } from "../records/unit";
import { ARCHIVE, archivedMessageId } from "../sources/archived";
import { openWhatsapp } from "../sources/whatsapp";
import { whatsappCopiesDir } from "../sources/whatsapp-copy";
import { line, ME } from "../sources/whatsapp-export-fixture";
import { DECISIONS } from "./decision-lines";
import { decisionsNow, requestDecision } from "./decisions";
import { deleteFromMemory } from "./delete-from-memory";
import { isDeleted, messageRefOf } from "./deletions";
import { findMessage } from "./find-refs";
import {
  CORRECTIONS,
  deletionsNow,
  OBSERVATIONS,
  readObservations,
  readUnitsOf,
  UNITS,
} from "./memory-files";
import { locked } from "./memory-lock";
import { madeBy, unit } from "./record-fixtures";
import { unitId } from "./unit-ids";

test.each(["export", "native", "edited"])(
  "deleting a WhatsApp %s reference previews the exact affected facts and words",
  async (origin) => {
    const { sources } = settings();
    setSettings({ sources: ["whatsapp"] });
    onTestFinished(() => setSettings({ sources }));
    const chat = `writer-${origin}@g.us`;
    const text = `Collect the ${origin} parcel`;
    const at = "2025-03-13T09:04:30.000Z";
    setSystemTime(new Date(at));
    onTestFinished(() => setSystemTime());
    const copy = line("09:04:30", text);
    const hex = digest("sha256", copy, 12);
    const copied = join(whatsappCopiesDir(), `${hex}.txt`);
    const units = join(UNITS, `${at.slice(0, 10)}.jsonl`);
    const facts = join(OBSERVATIONS, `${at.slice(0, 7)}.jsonl`);
    for (const path of [copied, units, facts, DECISIONS, CORRECTIONS]) {
      const saved = existsSync(path) ? readFileSync(path) : undefined;
      onTestFinished(() => {
        if (saved) {
          writeWhole(path, saved);
        } else {
          rmSync(path, { force: true });
        }
      });
    }
    mkdirSync(whatsappCopiesDir(), { recursive: true });
    writeWhole(copied, copy);
    const db = openWhatsapp(ARCHIVE);
    const rows = [`export:${hex}/${Date.parse(at)}/1`, "native-id"];
    onTestFinished(() => {
      db.run("delete from messages where chat = ?", [chat]);
      db.close();
    });
    for (const id of rows) {
      db.run(
        "insert into messages values (?, ?, 'Chat', 'me', ?, 1, ?, 0, ?, '', ?)",
        [id, chat, ME, at, text, at]
      );
    }
    const edited = `The note says: ${text}.`;
    if (origin === "edited") {
      db.run(
        "insert into messages values ('native-id', ?, 'Chat', 'me', ?, 1, ?, 0, ?, '', ?)",
        [chat, ME, at, edited, "2025-03-13T09:05:00.000Z"]
      );
    }
    const [old, live] = rows.map((id) =>
      archivedMessageId("whatsapp", chat, id)
    ) as [string, string];
    for (const message of [old, live]) {
      expect(findMessage({ message, source: "whatsapp" })).toMatchObject({
        event: { id: live, text: origin === "edited" ? edited : text },
        found: true,
      });
    }
    if (origin === "edited") {
      const wholeRef = messageRefOf("whatsapp", old);
      const quote = "Collect the";
      const ask = {
        cuts: [{ quote, ref: wholeRef }],
        said: "Blank one word from the parcel message",
      };
      const preview = await deleteFromMemory(ask);
      if (!("confirm" in preview)) {
        throw new Error("Expected a cut preview");
      }
      expect(preview.cuts).toEqual([
        {
          from: edited.indexOf(quote),
          ref: messageRefOf("whatsapp", live),
          to: edited.indexOf(quote) + quote.length,
        },
        { from: 0, ref: wholeRef, to: quote.length },
      ]);
      const written = await locked(() =>
        deleteFromMemory({ ...ask, confirm: preview.confirm })
      );
      expect(written && "withdrawn" in written).toBe(true);
      const found = findMessage({ message: live, source: "whatsapp" });
      expect(found).toMatchObject({
        event: { text: edited.replace(quote, " ".repeat(quote.length)) },
        found: true,
      });
      return;
    }
    const [asked, cited] = origin === "export" ? [old, live] : [live, old];
    const u = unit({
      date: at.slice(0, 10),
      end: at,
      hash: "dedede0000000001",
      id: unitId("whatsapp", chat, at.slice(0, 10)),
      key: chat,
      refs: ["previous-message", "next-message"],
      source: "whatsapp",
      start: at,
    });
    appendJsonl(units, Unit, [u]);
    const fact = Observation.parse({
      area: null,
      at,
      confidence: 1,
      date: u.date,
      id: "obs_dedede000001",
      importance: 1,
      madeBy: { ...madeBy, unitHash: u.hash },
      quote: text,
      schemaVersion: 1,
      source: { channel: "whatsapp", ref: cited },
      speaker: "person:me",
      subjects: [],
      text,
      type: "to_do",
      tz: "UTC",
      unit: u.id,
      validFrom: null,
      validTo: null,
      when: null,
    });
    appendJsonl(facts, Observation, [fact]);
    const sameHash = unit({
      ...u,
      id: "unit_dedede000007",
      key: "another-chat",
    });
    appendJsonl(units, Unit, [sameHash]);
    const { id: card } = await requestDecision("planner", {
      context: `[Parcel](life:${messageRefOf("whatsapp", cited)})`,
      deadline: new Date(clock().getTime() + DAY).toISOString(),
      links: [],
      onSilence: "wait",
      options: [
        { id: "yes", label: "Collect" },
        { id: "wait", label: "Wait" },
      ],
      question: "Collect the parcel?",
      title: "Parcel",
    });
    expect(readUnitsOf([u.date])).toContainEqual(u);
    expect(await readObservations()).toContainEqual(fact);
    const control = await deleteFromMemory({
      refs: [messageRefOf("whatsapp", cited)],
      said: "Preview the parcel message",
    });
    if (!("confirm" in control)) {
      throw new Error("Expected a deletion preview");
    }
    expect(control.reaches.cards).toContain(card);
    const request = {
      refs: [messageRefOf("whatsapp", asked)],
      said: "Remove the parcel message",
    };
    const preview = await deleteFromMemory(request);
    if (!("confirm" in preview)) {
      throw new Error("Expected a deletion preview");
    }
    const lateFact = {
      ...fact,
      id: "obs_dedede000002",
      source: { channel: "whatsapp" as const, ref: "previous-message" },
    };
    appendJsonl(facts, Observation, [lateFact]);
    const beforeConfirm = deletionsNow();
    const fresh = await deleteFromMemory({
      ...request,
      confirm: preview.confirm,
    });
    if (!("confirm" in fresh)) {
      throw new Error("Expected a fresh preview when the reached facts change");
    }
    expect(fresh.confirm).not.toBe(preview.confirm);
    expect(fresh.reaches.facts).toContain(lateFact.id);
    expect(deletionsNow()).toEqual(beforeConfirm);
    // A held night lock defers the unrelated rebuild. The real writer still appends and withdraws.
    const written = await locked(() =>
      deleteFromMemory({ ...request, confirm: fresh.confirm })
    );
    if (!(written && "withdrawn" in written) || written.reindexed) {
      throw new Error("Expected the confirmed deletion");
    }
    const observed = {
      cardAfterConfirm: decisionsNow().find((d) => d.id === card)?.state,
      factHiddenAfterConfirm: isDeleted(
        { id: fact.id, ref: cited, unit: u.id, unitHash: u.hash },
        deletionsNow()
      ),
      previewCard: preview.reaches.cards.includes(card),
      previewFact: preview.reaches.facts.includes(fact.id),
      previewUnit: preview.reaches.units.includes(u.id),
      sameHashHidden: isDeleted(
        {
          id: "obs_dedede000007",
          ref: "unrelated",
          unit: sameHash.id,
          unitHash: sameHash.hash,
        },
        deletionsNow()
      ),
    };
    expect(observed).toEqual({
      cardAfterConfirm: "withdrawn",
      factHiddenAfterConfirm: true,
      previewCard: true,
      previewFact: true,
      previewUnit: true,
      sameHashHidden: false,
    });
  }
);
