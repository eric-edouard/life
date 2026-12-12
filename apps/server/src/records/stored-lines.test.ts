import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { HISTORICAL_STORED_LINES } from "../test-data/stored-record-fixtures";
import { ROWS } from "../test-data/stored-record-schemas";

export const NOT_STORED: Record<string, string> = {
  AgentChange: "a change asked of the desk's store, never a line",
  AgentWait: "the desk store's wait, not a file's line",
  Appointment: "a part of Appointments",
  AppointmentId: "an id inside Appointments and its events",
  AppointmentOccurrence: "a part of AppointmentEvent",
  Area: "an entry of AreasFile",
  ArrivalAppointmentReply: "one case of ModelAnalysisResult",
  ArrivalConfirmReply: "one case of ModelAnalysisResult",
  ArrivalTriggerReply: "one case of ModelAnalysisResult",
  Bcp47: "a language tag inside a person",
  Birthday: "a birthday field",
  Chat: "an entry of ChatsFile",
  ChatMarks: "the marks of one chat, inside ChatMarksFile",
  ChatNotify: "an enum inside chat marks",
  ClosenessLevel: "the closeness enum",
  CommunicationStyleLine: "a part of CommunicationStyle",
  ContentHash: "a hash field",
  ContextMarkdown: "a text field",
  Cut: "one cut in Correction",
  DayRecord:
    "the reply inside a DayRecordReply, one case of ModelAnalysisResult",
  DayRecordReply: "one case of ModelAnalysisResult",
  EpisodeId: "an episode id field",
  EventFilter: "a filter inside a wait",
  FoundQuote: "one quote inside a stored record",
  GoalText: "a goal field",
  Handles: "handles inside PeopleFile and OrganizationsFile",
  HistoryPart: "a part of History",
  Importance: "an importance field",
  InstructionId: "an instruction id field",
  LeftForHim: "a part of a LeftReply",
  LeftReply: "a reply inside a ModelAnalysisResult",
  LocalTime: "a time inside Episode and appointments",
  MadeBy: "provenance inside a stored record",
  MaterialChange: "a strict component of a MatterEvent",
  MatterControl: "a strict component of a MatterEvent",
  MatterControlAxis: "a strict component of a MatterEvent",
  MatterDelivery: "a strict component of a MatterEvent",
  MatterEnding: "a strict component of a MatterEvent",
  MatterEventBy: "a strict component of a MatterEvent",
  MatterEventId: "a strict component of a MatterEvent",
  MatterEvidence: "a strict component of a MatterEvent",
  MatterFeedback: "a strict component of a MatterEvent",
  MatterImpact: "a strict component of a MatterEvent",
  MatterLifecycle: "a strict component of a MatterEvent",
  MatterMode: "a strict component of a MatterEvent",
  MatterOrigin: "a strict component of a MatterEvent",
  MatterStepKind: "a strict component of a MatterEvent",
  MatterWatch: "a strict component of a MatterEvent",
  MemoryType: "an enum inside Unit, Verdict and MemoryLabel",
  Modality: "the observation modality enum",
  MoveReply: "one case of ModelAnalysisResult",
  NamedVoice: "a part of a VoiceNamingReply",
  NextStep: "a matter next-step component",
  NextStepKind: "the next-step kind enum",
  ObservationId: "an observation id field",
  Organization: "an entry of OrganizationsFile",
  OrganizationPerson: "a part of Organization",
  OwnerChangeFrom: "an enum inside OwnerChange",
  PageSection: "the page-section enum",
  Person: "an entry of PeopleFile",
  PersonaLine: "a part of Persona",
  PersonRef: "a person reference field",
  Photo: "a part of SourceEvent",
  PictureFrom: "an enum inside a person",
  QuietLine: "a line the agent says, never stored",
  RawRef: "a strict component of a MatterEvent",
  RecordingKind: "an enum inside Verdict",
  SituationPart: "a part of Situation",
  SourceFile: "a part of SourceEvent",
  SubjectRef: "a subject reference field",
  SummaryReply: "one case of ModelAnalysisResult",
  UnitId: "a unit id field",
  VoiceNamingReply: "one case of ModelAnalysisResult",
  WaitFilter: "a filter inside a wait",
  WritableCorrection: "writer validation of Correction, not a second record",
};

const RECORDS_DIR = join(import.meta.dir);
const EXPORTED_SCHEMA = /^export const ([A-Z]\w*) =\s*(?:z\b|[A-Z]\w*\.)/gm;

const exportedSchemas = () => [
  "Intent",
  "WakePointer",
  "StyleWant",
  "DecisionLine",
  "ComplaintRow",
  "OwnerInstruction",
  ...readdirSync(RECORDS_DIR)
    .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"))
    .flatMap((f) =>
      [
        ...readFileSync(join(RECORDS_DIR, f), "utf8").matchAll(EXPORTED_SCHEMA),
      ].map((m) => m[1] as string)
    ),
];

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
  test("every stored root retains its literal pre-B-BASE line and rejects its malformed counterpart", () => {
    expect(
      [...new Set<string>(HISTORICAL_STORED_LINES.map((f) => f.name))].sort()
    ).toEqual(ROWS.map((r) => r.name).sort());
    for (const fixture of HISTORICAL_STORED_LINES) {
      const stored = ROWS.find((r) => r.name === fixture.name);
      expect(stored).toBeDefined();
      if (!stored) {
        throw new Error(fixture.name);
      }
      expect([
        fixture.name,
        stored.schema.safeParse(JSON.parse(fixture.line)).success,
      ]).toEqual([fixture.name, true]);
      expect([
        fixture.name,
        stored.schema.safeParse(JSON.parse(fixture.reject)).success,
      ]).toEqual([fixture.name, false]);
    }
  });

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
