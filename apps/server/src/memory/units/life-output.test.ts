import { expect, test } from "bun:test";

import { writeImessageAutomation } from "../../core/imessage-automation";
import { settings, setSettings } from "../../core/settings";
import type { SourceEvent } from "../../records/source";
import { between } from "../lookups/chat-events";
import { messageUnits } from "./build-units";
import { isLifeOutput } from "./units";

// iMessage automation's live test writes into his note-to-self chat: its rows leave memory by id, never by their text.
test("imessage-automation-test-rows: isLifeOutput and the units leave out exactly the test's rows, not his own message saying the same", () => {
  const rows = ["message", "tapback", "untapback", "reply", "edit"].map(
    (r) => `imessage:${r}-guid`
  );
  writeImessageAutomation({ acts: [], provenFor: "", testRows: rows });
  const note = (id: string, text: string): SourceEvent => ({
    at: "2026-12-09T10:00:00.000Z",
    chat: "+15550100",
    fromMe: true,
    id,
    sender: "+15550100",
    source: "imessage",
    text,
  });
  const made = rows.map((id) => note(id, 'Liked "Life automation check"'));
  const his = note("imessage:his-guid", "Life automation check");
  expect(made.map(isLifeOutput)).toEqual([true, true, true, true, true]);
  expect(isLifeOutput(his)).toBe(false);
  const [unit] = messageUnits([...made, his], () => null);
  expect(unit?.messages.map((m) => m.id)).toEqual(["imessage:his-guid"]);
  writeImessageAutomation({ acts: [], provenFor: "", testRows: [] });
});

test("chat ranges use the current Life chat for each batch and exclude the end", () => {
  const old = settings().lifeChat;
  const start = new Date("2026-12-01T10:00:00Z");
  const end = new Date("2026-12-01T11:00:00Z");
  const row = (chat: string, at = start): SourceEvent => ({
    at: at.toISOString(),
    chat,
    id: chat,
    fromMe: true,
    sender: "me",
    source: "telegram",
    text: "hello",
  });
  const events = [row("a"), row("b"), row("c", end)];
  try {
    setSettings({ lifeChat: "a" });
    expect(between(events, start, end)).toEqual([row("b")]);
    setSettings({ lifeChat: "b" });
    expect(between(events, start, end)).toEqual([row("a")]);
  } finally {
    setSettings({ lifeChat: old });
  }
});
