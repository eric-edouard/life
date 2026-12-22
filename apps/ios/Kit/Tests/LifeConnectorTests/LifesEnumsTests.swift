@testable import LifeWire
import Foundation
import Testing
import Wire

/// Life's enums the phone decodes against Life's server sources (`apps/server/src`).
private let apps = URL(filePath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
    .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()

/// What an agent runs on comes from T3's catalog as Life serves it (`choices`), never a list of the phone's: an instance
/// the phone has never heard of decodes and is offered like any other, and its label stands for it.
@Test func agentChoicesAreServed() throws {
    let read = try JSONDecoder.wire.decode(
        RegisteredAgents.self, from: Data(wireText("life/read_registered_agents.json").utf8))
    let choice = try #require(read.choices.first)
    #expect(read.choices.label(of: choice.instanceId) == choice.label)
    #expect(read.choices.label(of: "never-heard-of") == "never-heard-of")
    #expect(choice.models.first?.reasoning?.values?.isEmpty == false)
    let options = try JSONDecoder().decode(
        [SelectionOption].self, from: Data(#"[{"id":"effort","value":"high"},{"id":"fast","value":true}]"#.utf8))
    #expect(options == [.init(id: "effort", value: .string("high")), .init(id: "fast", value: .bool(true))])
}

/// Life's enums the phone decodes are the ones Life's server writes (`apps/server/src`), read from its sources: a new value
/// there fails here, instead of reading as `unknown` on the phone (an agent shown "Waiting").
@Test func lifesEnumsAreTheServers() throws {
    let server = apps.appending(path: "server/src")
    func source(_ file: String) throws -> String {
        try String(contentsOf: server.appending(path: file), encoding: .utf8)
    }
    /// The quoted words of the first match of `block` in `file`.
    func quoted(_ file: String, _ block: Regex<(Substring, Substring)>) throws -> Set<String> {
        let found = try #require(try source(file).firstMatch(of: block), "\(file)").output.1
        return Set(found.matches(of: /"([a-zA-Z_ ]+)"/).map { String($0.output.1) })
    }
    /// Every value `file` gives a `state` its answer carries.
    func states(_ file: String) throws -> Set<String> {
        Set(try source(file).matches(of: /state(?: =|:) "([a-z_]+)"/).map { String($0.output.1) })
    }
    func client<T: UnknownTolerant>(_: T.Type) -> Set<String> {
        Set(T.allCases.map(\.rawValue)).subtracting(["unknown"])
    }

    #expect(
        try quoted("core/request-for-owner-group.ts", /RequestForOwnerGroup = z\.enum\(\[([^\]]*)\]/)
            == client(RequestForOwnerGroup.self))
    #expect(
        try quoted("wire/settings/mac-step-catalog.ts", /MAC_STEP_STATUSES = \[([^\]]*)\]/)
            == client(MacStep.Status.self))
    // A setting's rules, and every control kind `controlOf` draws, read by the phone (never `unknown`).
    #expect(
        try quoted("wire/settings/setting-definitions.ts", /export type SettingRule =\s*([^;]*);/)
            == client(Setting.Rule.self))
    let controlOf = try #require(
        try source("wire/settings/setting-definitions.ts").firstMatch(of: /(?s)export function controlOf(.*?)\n}\n/)
    )
    .output.1
    let controlKinds = controlOf.split(separator: "\n").filter { $0.contains("kind") }
        .flatMap { $0.matches(of: /"([a-z]+)"/).map { String($0.output.1) } }
    #expect(Set(controlKinds).count == 9)
    for kind in controlKinds {
        let control = try JSONDecoder().decode(
            SettingControl.self, from: Data(#"{"kind":"\#(kind)","options":[]}"#.utf8))
        #expect(control != .unknown, "\(kind)")
    }
    #expect(
        try quoted("memory/owner-requests/requests-for-owner.ts", /takes: ([^;]*);/)
            == client(RequestForOwner.Option.Takes.self)
    )
    #expect(
        try quoted("memory/asks/opening-part.ts", /export type OpeningPart = ([^;]*);/) == client(OpeningPart.self))
    #expect(
        try quoted("memory/needs-owner/submitted-request-summary.ts", /isRevisingOf\(d, [^)]*\)\s*\?([^}]*)words:/)
            == client(RequestForOwner.Revision.State.self))
    // A recent message's file: `KINDS`' kinds, else a document.
    #expect(
        try quoted("memory/units/read-files.ts", /const KINDS([^;]*);/).union(["document"]) == client(FileKind.self))
    // On Life's own requests and on a request's options alike.
    #expect(
        try quoted("memory/owner-requests/requests-for-owner.ts", /ends\?: ([^;]*);/)
            == client(RequestForOwner.Option.Ends.self)
    )
    #expect(
        try quoted("memory/owner-requests/request-submission.ts", /ends: z\.enum\(\[([^\]]*)\]/)
            == client(RequestForOwner.Option.Ends.self))
    // The answer icons: Life's acts and the rest, one set.
    #expect(
        try quoted("wire/answer-icon.ts", /(?s)LIFE_ACT_ICONS = \[(.*?)\] as const/)
            .union(try quoted("wire/answer-icon.ts", /(?s)ANSWER_ICONS = \[(.*?)\] as const/))
            == client(AnswerIcon.self))
    let needs = try source("memory/asks/needs.ts")
    let kinds = Set(needs.matches(of: /kind: z\.literal\("([a-z]+)"\)/).map { String($0.output.1) })
    #expect(kinds == client(RequestForOwner.Need.Kind.self))
    #expect(
        try quoted("memory/asks/needs.ts", /scheme: z\s*\.enum\(\[([^\]]*)\]/)
            == client(RequestForOwner.Need.Scheme.self))
    #expect(
        try quoted("memory/owner-requests/requests-for-owner.ts", /doneSeenBy\?: ([^;]*);/)
            == client(RequestForOwner.DoneSeenBy.self))
    // Life's stored outcome; `looking` is the phone's while `answer_request_for_owner` runs (its live step).
    #expect(
        try quoted("memory/owner-requests/submitted-request-events.ts", /state: z\.enum\(\[([^\]]*)\]/).union([
            "looking"
        ])
            == client(RequestForOwner.DoneSeen.State.self))
    // Ask Life's wire: the kinds the session sends; the phone reads `MainSessionLine` and `MainSessionResult`, and drops any other.
    let wire = try source("wire/main-session-wire.ts")
    let sent = Set(wire.matches(of: /kind: "([a-zA-Z_]+)"/).map { String($0.output.1) })
    #expect(
        sent == [
            "reply", "thinking", "words", "reaction", "block_loading", "block", "answer", "error", "step", "done",
            "requestForOwner",
            "fix",
            "agent", "setting", "status", "face_id",
        ])
    #expect(try quoted("wire/main-session-wire.ts", /code\?:\s+([^;]*);/) == client(MainSessionErrorCode.self))
    #expect(
        try quoted("wire/main-session-wire.ts", /FAILURE_ACTIONS = \[([^\]]*)\]/)
            == client(MainSessionFailureAction.self))
    #expect(
        try quoted("host/settings/ai-accounts-overview.ts", /AI_OVERVIEW_SOURCES = \[([^\]]*)\]/)
            == client(AIAccountsOverview.Source.self))
    #expect(
        try quoted("host/settings/ai-accounts-overview.ts", /AI_OVERVIEW_SWITCH_STATUSES = \[([^\]]*)\]/)
            == client(AIAccountsOverview.SwitchStatus.self))
    #expect(
        try quoted("agent-service-reads/agent-choices.ts", /unavailable: z\.enum\(\[([^\]]*)\]/)
            == client(AccountPlanUsage.Unavailable.self))
    #expect(
        try quoted("agent-service-reads/agent-choices.ts", /kind: z\.enum\(\[([^\]]*)\]/)
            == client(AccountPlanUsage.Window.Kind.self))
    #expect(
        try quoted("host/owner-requests/yesterday-notifications.ts", /result: ("held"[^;]*);/)
            == client(YesterdayNotifications.Notification.Result.self))
    #expect(
        try quoted("host/owner-requests/yesterday-at-levels.ts", /result: ("earlier"[^;]*);/)
            == client(YesterdayNotifications.Notification.AtLevel.Result.self))
    #expect(
        try quoted("host/http/tools/ai-account-tools.ts", /result: ("done"[^;]*);/)
            == client(AIAccountChanged.Result.self))
    let levels = try source("wire/settings/automation-level.ts").matches(of: /id: "([a-z]+)"/)
        .map { String($0.output.1) }
    #expect(Set(levels).union(["custom"]) == client(Automation.Level.self))
    #expect(try quoted("memory/matters/matter-steps.ts", /const STATUSES = \[([^\]]*)\]/) == client(MatterStatus.self))
    #expect(
        try quoted("host/outputs/appointments-calendar.ts", /(?s)type Changed =(.*?)\};/)
            == client(AppointmentChange.Result.self))
    #expect(try quoted("records/project.ts", /status: z\.enum\(\[([^\]]*)\]/) == client(ProjectStatus.self))
    #expect(
        try quoted("agent-service-reads/agent-service-turn-reads.ts", /HANDED_KINDS = \[([^\]]*)\]/)
            .union(quoted("agent-service-reads/agent-service-turn-reads.ts", /type HandedKind = ([^;]*);/))
            == client(ThreadWireEntry.Handed.Kind.self))
    // `wait_owner_request` is worked out when read (`nextStepNow`), never stored.
    #expect(
        try quoted("records/matter.ts", /NextStepKind = z\.enum\(\[([^\]]*)\]/).union(["wait_owner_request"])
            == client(MatterRow.StepKind.self))
    #expect(
        try quoted("memory/matters/matter-steps.ts", /(?s)type StepEnding = (.*?)\n\);/)
            == client(MatterStep.Ended.self)
    )
    // Server always sends `by: "life"` on goal/nextStep/icon; `Author` stays compatible until row 11 drops `by`.
    #expect(
        try quoted("memory/matters/matters.ts", /goal\?: \{([^}]*)\}/).isSubset(of: client(Author.self)))
    // An agent as read: the stored statuses, with `active` read as running or waiting.
    let stored = try quoted("core/agent-lifecycle.ts", /export type AgentStatus = ([^;]*);/)
    #expect(stored.subtracting(["active"]).union(["running", "waiting"]) == client(AgentStatus.self))
    let roles = try quoted("core/agent-role.ts", /AgentRole = z\.enum\(\[([^\]]*)\]/)
    #expect(roles == client(RegisteredAgent.Role.self))
    #expect(try states("host/owner-requests/answer-result-view.ts") == client(AnswerResult.SendState.self))
    #expect(try states("host/agents/change-registered-agent.ts") == client(AgentChangeResult.State.self))
    // A matter as its events read (#2443).
    #expect(
        try quoted("records/matter-event.ts", /MatterLifecycle = z\.enum\(\[([^\]]*)\]/)
            == client(Matter.Lifecycle.self))
    #expect(
        try quoted("records/matter-event.ts", /MatterControlAxis = z\.enum\(\[([^\]]*)\]/)
            == client(Matter.Control.self))
    #expect(
        try quoted("records/matter-event.ts", /MatterEnding = z\.enum\(\[([^\]]*)\]/)
            == client(Matter.Closed.Ending.self))
    #expect(
        try quoted("records/matter-event.ts", /MatterEventBy = z\.enum\(\[([^\]]*)\]/)
            == client(Matter.Closed.Proof.self))
    #expect(
        try quoted("agent-service-reads/move-read.ts", /MatterWorkLease = ([^;]*);/) == client(Matter.Work.Lease.self))
    #expect(
        try quoted(
            "agent-service-reads/agent-service-read.ts", /(?s)export type AgentServiceRead<T> =(.*?value: T \});/)
            == client(RegisteredAgents.AgentServiceState.self))
    #expect(try quoted("host/agents/registered-agents.ts", /helper: ([^;]*);/) == client(RegisteredAgents.Helper.self))
    #expect(
        try quoted("host/agents/agents-now.ts", /export type AgentSwitchPhase = ([^;]*);/)
            == client(RegisteredAgent.RuntimeSwitch.Phase.self))
    #expect(try quoted("host/agents/registered-agents.ts", /broken\?: ([^;]*);/) == client(WakeLine.Broken.self))
    #expect(try quoted("memory/identity/party.ts", /kind: ([^;]*);/) == client(Party.Kind.self))
    #expect(
        try quoted("records/closeness-line.ts", /ClosenessLevel = z\.enum\(\[([^\]]*)\]/) == client(ClosenessLevel.self)
    )
    // A person's details by kind: the keys of `LABELS`; a line of `latest`, his or theirs.
    let labels = try #require(try source("memory/people/details.ts").firstMatch(of: /(?s)const LABELS = \{(.*?)\};/))
        .output.1
    #expect(Set(labels.matches(of: /(\w+):/).map { String($0.output.1) }) == client(PersonNow.Detail.Kind.self))
    #expect(try quoted("memory/reads/person-now.ts", /by: ([^;]*);/) == client(LatestPage.Item.Said.By.self))
    #expect(
        try quoted("memory/refs/refs.ts", /(?s)export type Ref = (.*?)\n\);/)
            == client(RequestForOwner.LifeLink.Kind.self))
    // The heading a `life:` link's page leaves out (`LifeLinkRead`).
    #expect(try source("memory/units/unit-lines.ts").contains(#"const HEADER = "\#(LifeLinkRead.heading)";"#))
    // An integration as the onboarding reads it: where it stands, and what it is for.
    #expect(
        try quoted("host/integrations/integration-health.ts", /export type IntegrationState =([^;]*);/)
            == client(Integration.State.self))
    #expect(try quoted("host/integrations/integrations.ts", /group: ([^;]*);/) == client(Integration.Group.self))
    // The setup interview's tab and the block catalog's version, as the server writes them.
    let prompt = try source("agent-service/main-session/main-session-prompt.ts")
    let interview = try #require(prompt.firstMatch(of: /SETUP_INTERVIEW = "([^"]*)"/))
    #expect(String(interview.output.1) == Onboarding.setupInterviewTab)
    let catalog = try #require(try source("wire/answer-blocks.ts").firstMatch(of: /const CATALOG = (\d+)/))
    #expect(String(catalog.output.1) == String(LifeBlock.catalog))
    #expect(
        try quoted("wire/answer-blocks.ts", /state: z\s*\.enum\(\[([^\]]*)\]/)
            == Set(LifeBlock.Timeline.State.allCases.map(\.rawValue)))
    #expect(
        try quoted("wire/answer-blocks.ts", /stretch: z\s*\.enum\(\[([^\]]*)\]/)
            == Set(LifeBlock.Timeline.Stretch.allCases.map(\.rawValue)))
    // The Messaging tab's wire (spec §4).
    #expect(
        try quoted("wire/chat-message.ts", /(?s)ChatMessageKind = z\.enum\(\[(.*?)\]/)
            == client(ChatMessage.Kind.self))
    #expect(
        try quoted("wire/chat-message.ts", /StickerFormat = z\.enum\(\[([^\]]*)\]/).subtracting(["unknown"])
            == client(Sticker.Format.self))
    #expect(try quoted("wire/chat-message.ts", /kind: z\.enum\(\[([^\]]*)\]/) == client(ChatFile.Kind.self))
    #expect(
        try quoted("wire/chat-message.ts", /delivery: z\.enum\(\[([^\]]*)\]/) == client(ChatMessage.Delivery.self))
    #expect(
        try quoted("host/messaging/network-reach.ts", /state: ([^;]*);/).subtracting(["unknown"])
            == client(NetworkReach.State.self))
    #expect(try quoted("host/messaging/chat-fold.ts", /export type UnreadFrom = ([^;]*);/) == client(UnreadFrom.self))
    #expect(try quoted("records/chat-mark.ts", /ChatNotify = z\.enum\(\[([^\]]*)\]/) == client(ChatNotify.self))
    let drafts = try source("host/messaging/chat-list.ts")
    #expect(Set(drafts.matches(of: /\bby: "([a-z]+)";/).map { String($0.output.1) }) == client(ChatDraftBy.self))
    let changes = try ["host/messaging/chat-sync.ts", "host/messaging/chat-changes.ts"].map(source).joined()
        .matches(of: /changes: \[([^\]]*)\]/).flatMap { $0.output.1.matches(of: /"([a-zA-Z]+)"/) }
    #expect(Set(changes.map { String($0.output.1) }) == client(ChatChanged.Change.self))
}
