import { expect, test } from "bun:test";

import { AccountPlanUsage } from "../agent-service-reads/agent-choices";
import type { AgentServiceRead } from "../agent-service-reads/agent-service-read";
import type { HandedKind } from "../agent-service-reads/agent-service-turn-reads";
import type { MatterWorkLease } from "../agent-service-reads/move-read";
import { AgentRole } from "../core/agent-role";
import { RequestForOwnerGroup } from "../core/request-for-owner-group";
import type { AgentSwitchPhase } from "../host/agents/agents-now";
import type { changeRegisteredAgent } from "../host/agents/change-registered-agent";
import type {
  RegisteredAgents,
  WakeLine,
} from "../host/agents/registered-agents";
import type { AIAccountChanged } from "../host/http/tools/ai-account-tools";
import type { IntegrationState } from "../host/integrations/integration-health";
import type { Integration } from "../host/integrations/integrations";
import type { NetworkSetup } from "../host/integrations/network-setup";
import { REPLY_ABOUT_KINDS } from "../host/life-thread/reply-about";
import type { ChatChange } from "../host/messaging/chat-changes";
import type { UnreadFrom } from "../host/messaging/chat-fold";
import type { ChatRow } from "../host/messaging/chat-list";
import type { NetworkReach } from "../host/messaging/network-reach";
import type { removeAppointment } from "../host/outputs/appointments-calendar";
import type { readOwnerRequestResult } from "../host/owner-requests/answer-result-view";
import type { AtLevel } from "../host/owner-requests/yesterday-at-levels";
import type { YesterdayNotification } from "../host/owner-requests/yesterday-notifications";
import type {
  PhoneSearchKind,
  PhoneSearchTier,
} from "../host/search/phone-search";
import {
  AI_OVERVIEW_SOURCES,
  AI_OVERVIEW_SWITCH_STATUSES,
} from "../host/settings/ai-accounts-overview";
import type { DestinationAccessState } from "../host/setup/destination-access";
import type { RequestNeed } from "../memory/asks/needs";
import { NEED_KINDS } from "../memory/asks/needs";
import { Party } from "../memory/identity/party";
import type {
  MatterReading,
  MatterStepNow,
} from "../memory/matters/matter-steps";
import type { MatterView, nextStepNow } from "../memory/matters/matters";
import type { revisionShownOf } from "../memory/needs-owner/submitted-request-summary";
import { Option } from "../memory/owner-requests/request-submission";
import type {
  OwnerAnswerOption,
  RequestForOwner,
} from "../memory/owner-requests/requests-for-owner";
import { DoneSeen } from "../memory/owner-requests/submitted-request-events";
import type { PersonNow } from "../memory/pages/person-now-pass";
import type { DetailLine } from "../memory/people/details";
import type { LatestExchange } from "../memory/reads/person-now";
import type { LifeLinkKind } from "../memory/refs/refs";
import type { FileKind } from "../memory/units/read-files";
import { asData } from "../memory/units/unit-lines";
import { ChatNotify } from "../records/chat-mark";
import { ClosenessLevel } from "../records/closeness-line";
import {
  MatterControlAxis,
  MatterEnding,
  MatterEventBy,
  MatterLifecycle,
} from "../records/matter-event";
import { Project } from "../records/project";
import { expectWire } from "../test-data/connector/wire-fixture";
import type { ProjectedAgentStatus } from "../wire/agent-status";
import { BLOCKS } from "../wire/answer-blocks";
import { ANSWER_ICONS } from "../wire/answer-icon";
import type { ChatMessage } from "../wire/chat-message";
import { ChatFile, ChatMessageKind, StickerFormat } from "../wire/chat-message";
import type { LoadLevel } from "../wire/computer-load-wire";
import type { MainSessionAnswer } from "../wire/main-session-wire";
import {
  FAILURE_ACTIONS,
  MAIN_SESSION_ACT_KINDS,
  MAIN_SESSION_LINE_KINDS,
} from "../wire/main-session-wire";
import type { automationLevelOf } from "../wire/settings/automation-level";
import { MAC_STEP_STATUSES } from "../wire/settings/mac-step-catalog";
import type {
  controlOf,
  SettingRule,
} from "../wire/settings/setting-definitions";
import { SETUP_STEPS } from "../wire/settings/setup-step-catalog";
import { SETUP_INTERVIEW } from "./main-session/main-session-prompt";

// Every closed list of words his phone decodes, as the server's own code has it: one fixture, `server_enums.json`,
// keyed by the phone's name for each. The phone checks its enums against it (`LifesEnumsTests.swift`, and
// `scripts/gates/swift-enums.test.ts` without a Swift compiler), so a value added here fails there instead of reading
// as `unknown`.

/** The values of a TypeScript union, each once: one missing or no longer in `T` does not compile. */
const valuesOf = <T extends string>(values: Record<T, true>): string[] =>
  Object.keys(values);

type Need<K extends RequestNeed["kind"]> = Extract<RequestNeed, { kind: K }>;
type Failed = Extract<MainSessionAnswer, { kind: "error" }>;
type AgentChangeState = Awaited<
  ReturnType<typeof changeRegisteredAgent>
>["state"];
type SendState = NonNullable<
  Awaited<ReturnType<typeof readOwnerRequestResult>>["send"]
>["state"];

const ENUMS: Record<string, readonly string[]> = {
  "AIAccountChanged.Result": valuesOf<AIAccountChanged["result"]>({
    done: true,
    unsure: true,
  }),
  "AIAccountsOverview.Source": AI_OVERVIEW_SOURCES,
  "AIAccountsOverview.SwitchStatus": AI_OVERVIEW_SWITCH_STATUSES,
  "AccountPlanUsage.Unavailable":
    AccountPlanUsage.shape.unavailable.unwrap().options,
  "AccountPlanUsage.Window.Kind":
    AccountPlanUsage.shape.windows.element.shape.kind.options,
  "AgentChangeResult.State": valuesOf<AgentChangeState>({
    asked: true,
    done: true,
    not_started: true,
    started: true,
    unconfirmed: true,
  }),
  AgentStatus: valuesOf<ProjectedAgentStatus>({
    ended: true,
    handed_over: true,
    running: true,
    stopped: true,
    waiting: true,
  }),
  AnswerIcon: ANSWER_ICONS,
  "AnswerResult.SendState": valuesOf<SendState>({
    may_have_gone: true,
    not_sent: true,
    pending: true,
    sent: true,
  }),
  "AppointmentChange.Result": valuesOf<
    Awaited<ReturnType<typeof removeAppointment>>["result"]
  >({ failed: true, removed: true, restored: true }),
  Author: valuesOf<NonNullable<MatterView["goal"]>["by"]>({ life: true }),
  "Automation.Level": valuesOf<ReturnType<typeof automationLevelOf>>({
    ask: true,
    custom: true,
    small: true,
    wait: true,
  }),
  "ChatChanged.Change": valuesOf<ChatChange>({
    annotations: true,
    draft: true,
    edit: true,
    marks: true,
    message: true,
    networkReach: true,
    receipt: true,
    reread: true,
    typing: true,
  }),
  ChatDraftBy: valuesOf<NonNullable<ChatRow["draft"]>["by"]>({ agent: true }),
  "ChatFile.Kind": ChatFile.shape.kind.options,
  "ChatMessage.Delivery": valuesOf<NonNullable<ChatMessage["delivery"]>>({
    delivered: true,
    read: true,
    sent: true,
  }),
  "ChatMessage.Kind": ChatMessageKind.options,
  ChatNotify: ChatNotify.options,
  ClosenessLevel: ClosenessLevel.options,
  "DestinationAccess.State": valuesOf<DestinationAccessState>({
    calendar_editor: true,
    calendar_read_only: true,
    full_disk_access: true,
    google_scope: true,
    google_sign_in: true,
    no_list: true,
    off: true,
    readable: true,
    reminders_denied: true,
    reminders_missing: true,
    reminders_restricted: true,
    unknown: true,
    unsupported: true,
  }),
  FileKind: valuesOf<FileKind>({
    audio: true,
    document: true,
    pdf: true,
    photo: true,
    video: true,
  }),
  "Integration.Group": valuesOf<Integration["group"]>({
    ai: true,
    messaging: true,
    sources: true,
    voice: true,
  }),
  "Integration.Setup": valuesOf<NetworkSetup>({
    connected: true,
    finish: true,
    needs_keys: true,
    off: true,
    offered: true,
    sign_in_again: true,
    unknown: true,
  }),
  "Integration.State": valuesOf<IntegrationState>({
    broken: true,
    connecting: true,
    off: true,
    waiting_on_user: true,
    working: true,
  }),
  "LatestPage.Item.Said.By": valuesOf<LatestExchange["lines"][number]["by"]>({
    him: true,
    them: true,
  }),
  "MacStep.Status": MAC_STEP_STATUSES,
  MainSessionErrorCode: valuesOf<NonNullable<Failed["code"]>>({
    agent_service_off: true,
    agent_service_unreachable: true,
    blocked: true,
    interrupted: true,
    question_closed: true,
    wake_already_asked: true,
    wake_dismissed: true,
  }),
  MainSessionFailureAction: FAILURE_ACTIONS,
  "Matter.Closed.Ending": MatterEnding.options,
  "Matter.Closed.Proof": MatterEventBy.options,
  "Matter.Control": MatterControlAxis.options,
  "Matter.Lifecycle": MatterLifecycle.options,
  "Matter.Work.Lease": valuesOf<MatterWorkLease>({
    idle: true,
    parked: true,
    running: true,
  }),
  "MatterRow.StepKind": valuesOf<
    NonNullable<ReturnType<typeof nextStepNow>>["kind"]
  >({ do: true, wait_event: true, wait_owner: true, wait_owner_request: true }),
  MatterStatus: valuesOf<MatterReading["status"]>({
    closing: true,
    done: true,
    dormant: true,
    moving: true,
    stuck: true,
    waiting_on_someone: true,
  }),
  "MatterStep.Ended": valuesOf<NonNullable<MatterStepNow["ending"]>["by"]>({
    link: true,
    record: true,
    todo_item: true,
  }),
  "NetworkReach.State": valuesOf<NetworkReach["state"]>({
    connecting: true,
    down: true,
    ready: true,
    signed_out: true,
    unknown: true,
  }),
  "Party.Kind": Party.shape.kind.options,
  "PersonNow.Detail.Kind": valuesOf<DetailLine["kind"]>({
    birthday: true,
    family: true,
    handles: true,
    home: true,
    work: true,
  }),
  "PersonNow.Top.Row.Kind": valuesOf<PersonNow["rows"][number]["kind"]>({
    coming: true,
    open: true,
    todo: true,
  }),
  ProjectStatus: Project.shape.status.options,
  // Reserved agents (`reminders`, `peers`, `host_update`) stay internal (`agentsNow`).
  "RegisteredAgent.Role": AgentRole.exclude([
    "host_update",
    "plugin_chat",
    "peers",
    "reminders",
  ]).options,
  "RegisteredAgent.RuntimeSwitch.Phase": valuesOf<AgentSwitchPhase>({
    done: true,
    failed: true,
    starting: true,
    waiting: true,
  }),
  "RegisteredAgents.AgentServiceState": valuesOf<
    AgentServiceRead<unknown>["state"]
  >({ off: true, ok: true, unreadable: true }),
  "RegisteredAgents.Helper": valuesOf<RegisteredAgents["helper"]>({
    "not running": true,
    running: true,
  }),
  "RequestForOwner.DoneSeen.State": DoneSeen.shape.state.options,
  "RequestForOwner.DoneSeenBy": valuesOf<
    NonNullable<RequestForOwner["doneSeenBy"]>
  >({ access: true, payment: true, tap: true }),
  "RequestForOwner.LifeLink.Kind": valuesOf<LifeLinkKind>({
    appointment: true,
    ask: true,
    chat: true,
    conversation: true,
    episode: true,
    file: true,
    instruction: true,
    matter: true,
    message: true,
    observation: true,
    payments: true,
    person: true,
    requestForOwner: true,
    slip: true,
    turn: true,
    unit: true,
    visual: true,
  }),
  "RequestForOwner.Need.Kind": NEED_KINDS,
  "RequestForOwner.Need.Scheme": valuesOf<
    NonNullable<Need<"account">["scheme"]>
  >({
    iban: true,
    other: true,
    promptpay: true,
    swift: true,
    th_account: true,
  }),
  "RequestForOwner.Option.Ends": valuesOf<
    NonNullable<OwnerAnswerOption["ends"]>
  >({ matter: true, step: true }),
  "RequestForOwner.Option.Takes": valuesOf<
    NonNullable<OwnerAnswerOption["takes"]>
  >({ note: true, person: true, "person or name": true }),
  "RequestForOwner.Revision.State": valuesOf<
    NonNullable<ReturnType<typeof revisionShownOf>>["state"]
  >({ not_changed: true, redoing: true }),
  RequestForOwnerGroup: RequestForOwnerGroup.options,
  "Setting.Rule": valuesOf<SettingRule>({
    confirm: true,
    developer: true,
    disable: true,
    leaves: true,
    typed: true,
  }),
  SettingControl: valuesOf<ReturnType<typeof controlOf>["kind"]>({
    date: true,
    list: true,
    multi: true,
    number: true,
    page: true,
    pills: true,
    stepper: true,
    switch: true,
    text: true,
    voice: true,
  }),
  "Sticker.Format": StickerFormat.options,
  "ThreadWireEntry.About.Kind": REPLY_ABOUT_KINDS,
  "ThreadWireEntry.Handed.Kind": valuesOf<HandedKind>({
    booking: true,
    lookup: true,
    other: true,
    project: true,
    redraft: true,
    reply: true,
    research: true,
  }),
  UnreadFrom: valuesOf<UnreadFrom>({
    "his reply": true,
    life: true,
    network: true,
  }),
  "WakeLine.Broken": valuesOf<
    NonNullable<Extract<WakeLine, { broken?: unknown }>["broken"]>
  >({ unknown_person: true }),
  "ComputerLoad.Level": valuesOf<LoadLevel>({
    fine: true,
    orange: true,
    red: true,
  }),
  "YesterdayNotifications.Notification.AtLevel.Result": valuesOf<
    AtLevel["result"]
  >({ earlier: true, held: true, pushed: true, silent: true }),
  "PhoneSearchHit.Kind": valuesOf<PhoneSearchKind>({
    life_turn: true,
    mail: true,
    matter: true,
    note: true,
    photo: true,
    project: true,
    screen: true,
    transcript: true,
  }),
  "PhoneSearchReply.Tier": valuesOf<PhoneSearchTier>({
    deep: true,
    fast: true,
    meaning: true,
    memory: true,
  }),
  "YesterdayNotifications.Notification.Result": valuesOf<
    YesterdayNotification["result"]
  >({ held: true, pushed: true, silent: true }),
};

test("the words his phone decodes are the server's", () => {
  // An agent's own request and the option it is stored as end the same things.
  expect<string[]>(Option.shape.ends.unwrap().options.toSorted()).toEqual([
    ...(ENUMS["RequestForOwner.Option.Ends"] ?? []),
  ]);
  expectWire("server_enums", {
    // Alphabetical, so moving a value in the source is no change here.
    constants: {
      // The catalog's version is its newest kind's.
      "LifeBlock.catalog": Math.max(
        ...Object.values(BLOCKS).map(({ since }) => since)
      ),
      "LifeLinkRead.heading": asData([]).split("\n")[0],
      "Onboarding.setupInterviewTab": SETUP_INTERVIEW,
    },
    enums: Object.fromEntries(
      Object.entries(ENUMS).map(([name, values]) => [name, values.toSorted()])
    ),
    // Ask Life's wire: every line, answer and act the session sends.
    sessionKinds: [
      ...new Set<string>([
        ...MAIN_SESSION_LINE_KINDS,
        ...MAIN_SESSION_ACT_KINDS,
        ...valuesOf<MainSessionAnswer["kind"]>({ error: true, reply: true }),
      ]),
    ].toSorted(),
    // Each step the phone must have a place for, and whether Life can do without it.
    setupSteps: SETUP_STEPS.map(({ id, isSkippable }) => ({ id, isSkippable })),
  });
});
