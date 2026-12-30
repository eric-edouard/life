import "./only-in-tests";
import type { z } from "zod";

import { Intent } from "../core/replay-intent";
import { WakePointer } from "../core/replay-wake";
import { DesignRevision } from "../host/design/design-basics";
import { StyleWant } from "../memory/communication-styles/style-wants";
import { OwnerInstruction } from "../memory/matters/instructions";
import { MeaningHit } from "../memory/observer/meaning-waits";
import { SubmittedRequestEvent as OwnerRequestLine } from "../memory/owner-requests/submitted-request-events";
import { Appointments } from "../records/appointment";
import { AppointmentEvent } from "../records/appointment-event";
import { AreasFile } from "../records/areas";
import { FilterReadingsFile } from "../records/chat-filter-reading";
import { ChatMarksFile } from "../records/chat-mark";
import { ChatReadThroughFile } from "../records/chat-read-through";
import { ChatsFile } from "../records/chats";
import { Closeness } from "../records/closeness-line";
import { CommunicationStyle } from "../records/communication-style";
import { ContactPerson } from "../records/contact-person";
import { Correction } from "../records/correction";
import { Episode } from "../records/episode";
import { EvalScore } from "../records/eval-score";
import { Extracted } from "../records/extracted";
import { FactCheck } from "../records/fact-check";
import { FactCheckAnswer } from "../records/fact-check-answer";
import { FileEntry } from "../records/file-entry";
import { History } from "../records/history";
import { IconPick } from "../records/icon-pick";
import { Imported } from "../records/imported";
import { InferredPerson } from "../records/inferred-person";
import { LearnedSkillEvent } from "../records/learned-skill";
import { LedgerEntry } from "../records/ledger-entry";
import { MatterEvent } from "../records/matter-event";
import { MemoryLabel } from "../records/memory-label";
import { ModelAnalysisResult } from "../records/model-analysis-result";
import { Observation } from "../records/observation";
import { OrganizationsFile } from "../records/organizations";
import { OwnerChange } from "../records/owner-change";
import { PeopleFile } from "../records/people-file";
import { Persona } from "../records/persona";
import { PluginSource } from "../records/plugin-source";
import { Project } from "../records/project";
import { Published } from "../records/publication";
import { Situation } from "../records/situation";
import { SourceEvent } from "../records/source";
import { Supersession } from "../records/supersession";
import { Unit } from "../records/unit";
import { Unresolved } from "../records/unresolved";
import { Verdict } from "../records/verdict";
import { Zone } from "../records/zone";
import { action, madeBy, unit, verdict } from "./record-fixtures";

// Every schema `docs/SCHEMA.md` lists as stored has a row: one line it accepts and the same line, one required field
// broken, which it refuses. A schema exported from `records/` with neither a row nor a reason below fails the second test.

export const AT = "2026-10-09T10:00:00.000Z";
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
  row(
    "WakePointer",
    WakePointer,
    {
      agent: "made-up-agent",
      arrivals: [],
      at: AT,
      dollars: 0,
      path: "made-up-session.jsonl",
      session: "made-up-session",
    },
    "session"
  ),
  row(
    "Intent",
    Intent,
    { agent: "made-up-agent", args: {}, at: AT, tool: "made-up-tool" },
    "at"
  ),
  row(
    "StyleWant",
    StyleWant,
    { at: AT, ref: "person:avery", sample: "made-up-chat" },
    "sample"
  ),
  row(
    "OwnerRequestLine",
    OwnerRequestLine,
    {
      at: AT,
      id: "dec_0123456789ab",
      kind: "answered",
      options: ["yes"],
      schemaVersion: 3,
      via: "session",
    },
    "options"
  ),
  row(
    "OwnerInstruction",
    OwnerInstruction,
    {
      at: AT,
      id: "ins_0123456789ab",
      said: "Keep these made-up words short.",
      schemaVersion: 2,
      scope: "everything",
      text: "Keep it short.",
    },
    "said"
  ),
  row(
    "MeaningHit",
    MeaningHit,
    {
      at: AT,
      channel: "whatsapp",
      meaningKey: SHA,
      ref: "made-up-message",
      waitId: "asg_0123456789ab",
    },
    "ref"
  ),
  row(
    "Observation",
    Observation,
    {
      area: null,
      at: AT,
      confidence: 1,
      date: "2026-10-09",
      id: "obs_0123456789ab",
      importance: 1,
      madeBy: { ...madeBy, unitHash: SHA },
      quote: "A made-up quote.",
      schemaVersion: 1,
      source: { channel: "whatsapp", ref: "made-up-message" },
      speaker: "person:made-up-ann",
      subjects: ["person:made-up-ann"],
      text: "A made-up fact.",
      type: "about_a_person",
      tz: "UTC",
      unit: unitLine.id,
      validFrom: null,
      validTo: null,
      when: null,
    },
    "text"
  ),
  row(
    "Extracted",
    Extracted,
    {
      at: AT,
      observations: 0,
      prompt: "memory-extract.v1",
      run: "made-up-run",
      schemaVersion: 1,
      unit: unitLine.id,
      unitHash: SHA,
    },
    "unit"
  ),
  row(
    "Unresolved",
    Unresolved,
    {
      at: AT,
      date: "2026-10-09",
      nameAsWritten: "A made-up name",
      schemaVersion: 1,
      unit: unitLine.id,
      via: "model",
    },
    "nameAsWritten"
  ),
  row(
    "Supersession",
    Supersession,
    {
      at: AT,
      by: "obs_0123456789ab",
      madeBy,
      observation: "obs_0123456789ac",
      schemaVersion: 1,
      validTo: "2026-10-09",
      why: "A made-up update",
    },
    "observation"
  ),
  row(
    "Correction",
    Correction,
    {
      at: AT,
      kind: "outdated",
      observations: ["obs_0123456789ab"],
      schemaVersion: 1,
    },
    "observations"
  ),
  row(
    "InferredPerson",
    InferredPerson,
    {
      area: null,
      at: AT,
      confidence: 0.5,
      evidence: [{ quote: "A made-up quote", unit: unitLine.id }],
      id: "inf_made-up",
      madeBy,
      name: "A made-up person",
      namesAndHandles: ["made-up-handle"],
      project: null,
      relation: "a made-up relation",
      schemaVersion: 1,
    },
    "evidence"
  ),
  row(
    "ContactPerson",
    ContactPerson,
    {
      at: AT,
      card: "made-up-card",
      handles: ["made-up-handle"],
      name: "A made-up person",
      schemaVersion: 1,
    },
    "card"
  ),
  row(
    "Imported",
    Imported,
    {
      at: AT,
      conversation: "made-up-conversation",
      keep: true,
      madeBy,
      schemaVersion: 1,
      why: "A made-up reason",
    },
    "conversation"
  ),
  row(
    "Closeness",
    Closeness,
    {
      at: AT,
      counts: "made-up-counts",
      madeBy,
      person: "person:made-up-ann",
      personal: "regular",
      schemaVersion: 1,
      service: false,
      why: "A made-up reason",
      work: "acquaintance",
    },
    "person"
  ),
  row(
    "MatterEvent",
    MatterEvent,
    {
      at: AT,
      by: "owner",
      id: "mev_0123456789ab",
      kind: "step",
      matterId: "matter_0123456789ab",
      owes: "owner",
      refs: [],
      text: "A made-up step",
    },
    "matterId"
  ),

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
    "ModelAnalysisResult",
    ModelAnalysisResult,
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
  row(
    "LearnedSkillEvent",
    LearnedSkillEvent,
    {
      at: AT,
      description:
        "Keep scheduling replies to Sam short with one concrete time.",
      id: "lsk_0123456789ab",
      kind: "learned",
      madeBy: { ...madeBy, prompt: "memory-learned-skills.v2" },
      reason: "Avery shortened multi-option scheduling drafts to Sam.",
      refs: ["dec_0123456789ab"],
      schemaVersion: 1,
      scope: { channel: "whatsapp", person: "person:sam" },
      sources: ["whatsapp"],
      text: "Propose one concrete time in one or two short lines.",
    },
    "refs"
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
  row(
    "FilterReadingsFile",
    FilterReadingsFile,
    { calls: [], chats: {} },
    "calls"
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
  row(
    "DesignRevision",
    DesignRevision,
    {
      kind: "set",
      name: "thread.body.size",
      previous: "15",
      value: "17",
    },
    "name"
  ),
  row(
    "PluginSource",
    PluginSource,
    {
      at: AT,
      kind: "chat",
      label: "Made-up chat",
      name: "made-up-plugin",
    },
    "label"
  ),
];
