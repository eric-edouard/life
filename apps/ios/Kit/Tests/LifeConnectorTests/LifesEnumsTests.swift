@testable import LifeWire
import Foundation
import Testing
import Wire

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

/// The words of every closed list the phone decodes, as Life's server has them: `server_enums.json`, emitted by its
/// `server-enums.test.ts` from its own types, so a value added there is in it or the server's test does not compile.
private struct ServerEnums: Decodable {
    var enums: [String: Set<String>]
    var sessionKinds: [String]
    var constants: Constants

    struct Constants: Decodable {
        var catalog: Int
        var heading: String
        var setupInterviewTab: String

        enum CodingKeys: String, CodingKey {
            case catalog = "LifeBlock.catalog"
            case heading = "LifeLinkRead.heading"
            case setupInterviewTab = "Onboarding.setupInterviewTab"
        }
    }
}

/// Life's enums the phone decodes are the ones Life's server writes: a new value there fails here, instead of reading as
/// `unknown` on the phone (an agent shown "Waiting").
@Test func lifesEnumsAreTheServers() throws {
    func words<T: UnknownTolerant>(_: T.Type) -> Set<String> { Set(T.allCases.map(\.rawValue)) }
    let server = try JSONDecoder().decode(ServerEnums.self, from: Data(wireText("life/server_enums.json").utf8))
    let phone: [String: Set<String>] = [
        "AIAccountChanged.Result": words(AIAccountChanged.Result.self),
        "AIAccountsOverview.Source": words(AIAccountsOverview.Source.self),
        "AIAccountsOverview.SwitchStatus": words(AIAccountsOverview.SwitchStatus.self),
        "AccountPlanUsage.Unavailable": words(AccountPlanUsage.Unavailable.self),
        "AccountPlanUsage.Window.Kind": words(AccountPlanUsage.Window.Kind.self),
        "AgentChangeResult.State": words(AgentChangeResult.State.self),
        "AgentStatus": words(AgentStatus.self),
        "AnswerIcon": words(AnswerIcon.self),
        "AnswerResult.SendState": words(AnswerResult.SendState.self),
        "AppointmentChange.Result": words(AppointmentChange.Result.self),
        "Author": words(Author.self),
        "ComputerLoad.Level": words(ComputerLoad.Level.self),
        "Automation.Level": words(Automation.Level.self),
        "ChatChanged.Change": words(ChatChanged.Change.self),
        "ChatDraftBy": words(ChatDraftBy.self),
        "ChatFile.Kind": words(ChatFile.Kind.self),
        "ChatMessage.Delivery": words(ChatMessage.Delivery.self),
        "ChatMessage.Kind": words(ChatMessage.Kind.self),
        "ChatNotify": words(ChatNotify.self),
        "ClosenessLevel": words(ClosenessLevel.self),
        "DestinationAccess.State": words(DestinationAccess.State.self),
        "FileKind": words(FileKind.self),
        "Integration.Group": words(Integration.Group.self),
        "Integration.Setup": words(Integration.Setup.self),
        "Integration.State": words(Integration.State.self),
        "LatestPage.Item.Said.By": words(LatestPage.Item.Said.By.self),
        "MacStep.Status": words(MacStep.Status.self),
        "MainSessionErrorCode": words(MainSessionErrorCode.self),
        "MainSessionFailureAction": words(MainSessionFailureAction.self),
        "Matter.Closed.Ending": words(Matter.Closed.Ending.self),
        "Matter.Closed.Proof": words(Matter.Closed.Proof.self),
        "Matter.Control": words(Matter.Control.self),
        "Matter.Lifecycle": words(Matter.Lifecycle.self),
        "Matter.Work.Lease": words(Matter.Work.Lease.self),
        "MatterRow.StepKind": words(MatterRow.StepKind.self),
        "MatterStatus": words(MatterStatus.self),
        "MatterStep.Ended": words(MatterStep.Ended.self),
        "NetworkReach.State": words(NetworkReach.State.self),
        "Party.Kind": words(Party.Kind.self),
        "PersonNow.Detail.Kind": words(PersonNow.Detail.Kind.self),
        "PersonNow.Top.Row.Kind": words(PersonNow.Top.Row.Kind.self),
        "PhoneSearchHit.Kind": words(PhoneSearchHit.Kind.self),
        "PhoneSearchReply.Tier": words(PhoneSearchReply.Tier.self),
        "ProjectStatus": words(ProjectStatus.self),
        "RegisteredAgent.Role": words(RegisteredAgent.Role.self),
        "RegisteredAgent.RuntimeSwitch.Phase": words(RegisteredAgent.RuntimeSwitch.Phase.self),
        "RegisteredAgents.AgentServiceState": words(RegisteredAgents.AgentServiceState.self),
        "RegisteredAgents.Helper": words(RegisteredAgents.Helper.self),
        "RequestForOwner.DoneSeen.State": words(RequestForOwner.DoneSeen.State.self),
        "RequestForOwner.DoneSeenBy": words(RequestForOwner.DoneSeenBy.self),
        "RequestForOwner.LifeLink.Kind": words(RequestForOwner.LifeLink.Kind.self),
        "RequestForOwner.Need.Kind": words(RequestForOwner.Need.Kind.self),
        "RequestForOwner.Need.Scheme": words(RequestForOwner.Need.Scheme.self),
        "RequestForOwner.Option.Ends": words(RequestForOwner.Option.Ends.self),
        "RequestForOwner.Option.Takes": words(RequestForOwner.Option.Takes.self),
        "RequestForOwner.Revision.State": words(RequestForOwner.Revision.State.self),
        "RequestForOwnerGroup": words(RequestForOwnerGroup.self),
        "Setting.Rule": words(Setting.Rule.self),
        "Sticker.Format": words(Sticker.Format.self),
        "ThreadWireEntry.About.Kind": words(ThreadWireEntry.About.Kind.self),
        "ThreadWireEntry.Handed.Kind": words(ThreadWireEntry.Handed.Kind.self),
        "UnreadFrom": words(UnreadFrom.self),
        "WakeLine.Broken": words(WakeLine.Broken.self),
        "YesterdayNotifications.Notification.AtLevel.Result": words(
            YesterdayNotifications.Notification.AtLevel.Result.self),
        "YesterdayNotifications.Notification.Result": words(YesterdayNotifications.Notification.Result.self),
    ]
    // The phone's own values: `looking` while `answer_request_for_owner` runs, and `owner` until `by` goes.
    let phoneOnly: [String: Set<String>] = ["RequestForOwner.DoneSeen.State": ["looking"], "Author": ["owner"]]
    #expect(
        Set(server.enums.keys) == Set(phone.keys).union(["SettingControl"]), "every list the server emits is checked")
    for (name, sent) in server.enums {
        guard let known = phone[name] else { continue }
        #expect(
            known.subtracting(["unknown"]) == sent.union(phoneOnly[name] ?? []).subtracting(["unknown"]), "\(name)")
    }

    // Every control kind a setting is drawn with is read by the phone (never `unknown`).
    let controls = try #require(server.enums["SettingControl"])
    #expect(controls.count == 10)
    for kind in controls {
        let control = try JSONDecoder().decode(
            SettingControl.self, from: Data(#"{"kind":"\#(kind)","options":[]}"#.utf8))
        #expect(control != .unknown, "\(kind)")
    }
    // Ask Life's wire: the kinds the session sends; the phone reads `MainSessionLine` and `MainSessionResult`, and drops any
    // other.
    #expect(
        server.sessionKinds == [
            "agent", "answer", "block", "block_delta", "block_loading", "compacting", "done", "error", "face_id", "fix",
            "liveVoice", "reaction",
            "reply",
            "requestForOwner", "setting", "status", "step", "thinking", "words",
        ])
    // The heading a `life:` link's page leaves out, the setup interview's tab and the block catalog's version.
    #expect(server.constants.heading == LifeLinkRead.heading)
    #expect(server.constants.setupInterviewTab == Onboarding.setupInterviewTab)
    #expect(server.constants.catalog == LifeBlock.catalog)
}
