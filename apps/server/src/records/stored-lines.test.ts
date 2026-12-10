import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { z } from "zod";
import { action, madeBy, unit, verdict } from "../test-data/record-fixtures";
import { AppointmentEvent, Appointments } from "./appointment";
import { ChatMarksFile, ChatReadThroughFile } from "./chat-mark";
import { CommunicationStyle } from "./communication-style";
import { Episode } from "./episode";
import { EvalScore } from "./eval-score";
import { FactCheck, FactCheckAnswer } from "./fact-check";
import { FileEntry } from "./file-entry";
import { History } from "./history";
import { LedgerEntry } from "./ledger-entry";
import { IconPick } from "./life-icon";
import { MemoryLabel } from "./memory-label";
import { OwnerChange } from "./owner-change";
import { Persona } from "./persona";
import { Published } from "./publication";
import { ReadReply } from "./read-reply";
import { Situation } from "./situation";
import { SourceEvent } from "./source";
import {
  AreasFile,
  ChatsFile,
  OrganizationsFile,
  PeopleFile,
  Project,
} from "./truth";
import { Unit } from "./unit";
import { Verdict } from "./verdict";
import { Zone } from "./zone";

// Every schema `docs/SCHEMA.md` lists as stored has a row: one line it accepts and the same line, one required field
// broken, which it refuses. A schema exported from `records/` with neither a row nor a reason below fails the second test.

const AT = "2026-10-09T10:00:00.000Z";
const SHA = "0123456789abcdef";
const quote = { at: AT, text: "a made-up quote" };

interface Row {
  invalid: unknown;
  name: string;
  schema: z.ZodType;
  valid: unknown;
}

const without = (line: object, key: string) => {
  const { [key]: _gone, ...rest } = line as Record<string, unknown>;
  return rest;
};

const row = (
  name: string,
  schema: z.ZodType,
  valid: object,
  broken: string
): Row => ({ invalid: without(valid, broken), name, schema, valid });

const unitLine = unit();

export const ROWS: Row[] = [
  row("Unit", Unit, unitLine, "hash"),
  row("Verdict", Verdict, verdict(unitLine), "unit"),
  row(
    "FileEntry",
    FileEntry,
    { hash: SHA, ref: "file:made-up", schemaVersion: 1 },
    "ref"
  ),
  row("Zone", Zone, { from: AT, schemaVersion: 1, tz: "Asia/Jakarta" }, "tz"),
  row(
    "MemoryLabel",
    MemoryLabel,
    { important: true, unitId: unitLine.id },
    "unitId"
  ),
  row(
    "Episode",
    Episode,
    {
      copies: [],
      day: "2026-10-09",
      end: null,
      id: "ep_0123456789ab",
      importance: 2,
      madeBy,
      people: [{ ref: "person:made-up-ann", role: "with" }],
      place: null,
      schemaVersion: 1,
      start: "2026-10-09 10:00",
      title: "A made-up dinner",
      units: [unitLine.id],
      what: "A made-up dinner happened.",
      within: null,
    },
    "title"
  ),
  row(
    "Situation",
    Situation,
    {
      built: AT,
      inputs: SHA,
      madeBy,
      parts: [{ cites: ["ep_0123456789ab"], markdown: "A made-up state." }],
      schemaVersion: 2,
      shown: [],
      subject: "person:made-up-ann",
    },
    "subject"
  ),
  row(
    "Persona",
    Persona,
    {
      built: AT,
      gist: "A made-up gist.",
      inputs: SHA,
      lines: [{ facet: "traits", quotes: [quote], text: "A made-up trait." }],
      madeBy,
      page: "person:made-up-ann",
      schemaVersion: 2,
    },
    "gist"
  ),
  row(
    "History",
    History,
    {
      months: [
        {
          built: AT,
          inputs: SHA,
          madeBy,
          month: "2026-09",
          parts: [
            {
              quotes: [{ ...quote, writer: "owner" }],
              summary: "A made-up month.",
            },
          ],
        },
      ],
      schemaVersion: 1,
      story: null,
    },
    "months"
  ),
  row(
    "CommunicationStyle",
    CommunicationStyle,
    {
      built: AT,
      inputs: SHA,
      lines: [
        {
          kind: null,
          quotes: [quote],
          text: "A made-up habit.",
          writer: "owner",
        },
      ],
      madeBy,
      page: "person:made-up-ann",
      schemaVersion: 2,
    },
    "page"
  ),
  row(
    "Published",
    Published,
    {
      at: AT,
      from: "2026-10-01",
      schemaVersion: 1,
      sources: ["voice"],
      to: "2026-10-09",
    },
    "to"
  ),
  row(
    "ReadReply",
    ReadReply,
    {
      at: AT,
      madeBy,
      messages: ["whatsapp|made-up-1"],
      promptDigest: SHA,
      read: "conversation_summary",
      reply: { summary: "A made-up summary." },
      schemaVersion: 1,
      starts: [0],
    },
    "promptDigest"
  ),
  row(
    "Appointments",
    Appointments,
    {
      appointments: [
        {
          allDay: false,
          end: "2026-10-12 11:00",
          id: "apt_0123456789ab",
          observations: ["obs_0123456789ab"],
          place: null,
          start: "2026-10-12 10:00",
          timeGuessed: false,
          title: "A made-up meeting",
          zone: null,
        },
      ],
      built: AT,
      inputs: SHA,
      madeBy,
      schemaVersion: 1,
    },
    "built"
  ),
  row(
    "AppointmentEvent",
    AppointmentEvent,
    {
      appointment: "apt_0123456789ab",
      at: AT,
      calendar: "made-up-calendar",
      event: "made-up-event",
      observations: ["obs_0123456789ab"],
      op: "created",
      schemaVersion: 1,
    },
    "appointment"
  ),
  row("LedgerEntry", LedgerEntry, action(), "target"),
  row(
    "OwnerChange",
    OwnerChange,
    {
      act: "setting",
      allowedBy: "his tap",
      at: AT,
      ref: "made-up.key",
      schemaVersion: 1,
      what: "a made-up change",
    },
    "ref"
  ),
  row(
    "FactCheck",
    FactCheck,
    {
      at: AT,
      date: "2026-10-12",
      group: "episodes",
      kind: "fact",
      ref: "obs_00000000000a",
      schemaVersion: 1,
      source: "whatsapp",
      text: "A made-up statement.",
      units: [unitLine.id],
    },
    "ref"
  ),
  row(
    "FactCheckAnswer",
    FactCheckAnswer,
    { answer: "true", at: AT, ref: "obs_00000000000a", schemaVersion: 1 },
    "ref"
  ),
  row(
    "EvalScore",
    EvalScore,
    {
      answered: 1,
      at: AT,
      contradicted: 0,
      gone: 0,
      held: 1,
      missed: 0,
      restated: 0,
      run: "r1",
      schemaVersion: 1,
      trues: 1,
      ungraded: 0,
    },
    "run"
  ),
  row(
    "IconPick",
    IconPick,
    { at: AT, icon: null, inputs: SHA, madeBy, schemaVersion: 1 },
    "inputs"
  ),
  row(
    "ChatMarksFile",
    ChatMarksFile,
    { changed: [], chats: {}, people: {}, seq: 0, sources: {} },
    "seq"
  ),
  row("ChatReadThroughFile", ChatReadThroughFile, { chats: {}, seq: 0 }, "seq"),
  row(
    "SourceEvent",
    SourceEvent,
    {
      at: AT,
      chat: "made-up-chat",
      fromMe: false,
      id: "made-up-1",
      sender: "made-up-sender",
      source: "whatsapp",
      text: "A made-up message.",
    },
    "chat"
  ),
  row("PeopleFile", PeopleFile, { people: [], schemaVersion: 1 }, "people"),
  row(
    "OrganizationsFile",
    OrganizationsFile,
    { organizations: [], schemaVersion: 1 },
    "organizations"
  ),
  row("ChatsFile", ChatsFile, { chats: [], schemaVersion: 1 }, "chats"),
  row("AreasFile", AreasFile, { areas: [], schemaVersion: 1 }, "areas"),
  row(
    "Project",
    Project,
    {
      area: "made-up-area",
      id: "made-up-project",
      name: "A made-up project",
      schemaVersion: 1,
      status: "active",
    },
    "status"
  ),
];

// Files whose schemas this test does not cover, and why.
export const SKIPPED_FILES: Record<string, string> = {
  "fields.ts": "field shapes the records share, never a line",
  "main-session-wire.ts": "the main session's wire, never stored",
  "matter-event.ts": "the matters rebuild owns it",
  "matter-version.ts": "the matters rebuild owns it",
  "matter.ts": "the matters rebuild owns it",
  "observation.ts": "the matters rebuild owns it",
};

// Exported schemas that are not a stored line, and why.
export const NOT_STORED: Record<string, string> = {
  AgentChange: "a change asked of the desk's store, never a line",
  AgentWait: "the desk store's wait, not a file's line",
  AgentWaitAsk: "a wait asked through the connector",
  AnswerIcon: "an enum of icons",
  Appointment: "a part of Appointments",
  AppointmentId: "an id inside Appointments and its events",
  AppointmentOccurrence: "a part of AppointmentEvent",
  Area: "an entry of AreasFile",
  ArrivalAppointmentReply: "one case of ReadReply",
  ArrivalConfirmReply: "one case of ReadReply",
  ArrivalTriggerReply: "one case of ReadReply",
  Bcp47: "a language tag inside a person",
  Chat: "an entry of ChatsFile",
  ChatMarks: "the marks of one chat, inside ChatMarksFile",
  ChatMarksChange: "a change asked of changeChatMarks",
  ChatNotify: "an enum inside chat marks",
  CommunicationStyleLine: "a part of CommunicationStyle",
  DayRecord: "the reply inside a DayRecordReply, one case of ReadReply",
  DayRecordReply: "one case of ReadReply",
  EventFilter: "a filter inside a wait",
  HistoryPart: "a part of History",
  LeftForHim: "a part of a LeftReply",
  LeftReply: "a reply inside a ReadReply",
  LifeIconKey: "an enum of icons",
  LocalTime: "a time inside Episode and appointments",
  MemoryType: "an enum inside Unit, Verdict and MemoryLabel",
  MoveReply: "one case of ReadReply",
  NamedVoice: "a part of a VoiceNamingReply",
  Organization: "an entry of OrganizationsFile",
  OrganizationPerson: "a part of Organization",
  OwnerChangeFrom: "an enum inside OwnerChange",
  Person: "an entry of PeopleFile",
  PersonaLine: "a part of Persona",
  Photo: "a part of SourceEvent",
  PictureFrom: "an enum inside a person",
  QuietLine: "a line the agent says, never stored",
  RecordingKind: "an enum inside Verdict",
  SituationPart: "a part of Situation",
  SourceFile: "a part of SourceEvent",
  SummaryReply: "one case of ReadReply",
  VoiceNamingReply: "one case of ReadReply",
  WaitFilter: "a filter inside a wait",
};

const RECORDS_DIR = join(import.meta.dir);
const EXPORTED_SCHEMA = /^export const ([A-Z]\w*) =\s*(?:z\b|[A-Z]\w*\.)/gm;

const exportedSchemas = () =>
  readdirSync(RECORDS_DIR)
    .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"))
    .filter((f) => !(f in SKIPPED_FILES))
    .flatMap((f) =>
      [
        ...readFileSync(join(RECORDS_DIR, f), "utf8").matchAll(EXPORTED_SCHEMA),
      ].map((m) => m[1] as string)
    );

/** What is exported but neither a row nor given a reason, and what is given a reason but no longer exported. */
export const unaccountedFor = (
  exported: string[],
  rows: { name: string }[],
  notStored: Record<string, string>
) => {
  const rowed = new Set(rows.map((r) => r.name));
  return {
    missing: exported.filter((n) => !(rowed.has(n) || n in notStored)),
    stale: [...rowed, ...Object.keys(notStored)].filter(
      (n) => !exported.includes(n)
    ),
    twice: [...rowed].filter((n) => n in notStored),
  };
};

describe("stored lines", () => {
  for (const r of ROWS) {
    test(`${r.name} accepts its line and refuses it with a required field broken`, () => {
      expect(r.schema.safeParse(r.valid).success).toBe(true);
      expect(r.schema.safeParse(r.invalid).success).toBe(false);
    });
  }

  test("every exported schema has a row or a reason it is not stored", () => {
    expect(unaccountedFor(exportedSchemas(), ROWS, NOT_STORED)).toEqual({
      missing: [],
      stale: [],
      twice: [],
    });
  });

  test("a schema with no row is reported", () => {
    const found = unaccountedFor(
      [...exportedSchemas(), "MadeUpSchema"],
      ROWS,
      NOT_STORED
    );
    expect(found.missing).toEqual(["MadeUpSchema"]);
  });
});
