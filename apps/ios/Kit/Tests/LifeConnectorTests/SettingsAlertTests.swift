import Foundation
import LifeWire
import Testing
import Wire

@testable import LifeNavigation

private func view(backup: String = "done", isBackupOn: Bool = true, neverSleep: String = "true", power: String = "on")
    throws -> SettingsView
{
    func row(_ key: String, _ value: String) -> String {
        #"{"key":"\#(key)","label":"\#(key)","section":"host","value":\#(value),"isChanged":false}"#
    }
    let text = """
        {"sections":[],"settings":[\(row("backup", "\(isBackupOn)")),\(row("host.neverSleep", neverSleep))],
         "macSteps":[{"id":"backup","label":"Backup","section":"host","status":"\(backup)","canOpen":true}],
         "hostPower":{"state":"\(power)","isHeld":true}}
        """
    return try JSONDecoder.json().decode(SettingsView.self, from: Data(text.utf8))
}

private func integration(_ id: String, _ state: String, requirements: String = "", _ more: String = "") -> String {
    #"{"id":"\#(id)","name":"\#(id)","icon":"x","privacy":"","group":"sources","state":"\#(state)","requirements":[\#(requirements)]\#(more)}"#
}

private func list(_ rows: String...) throws -> IntegrationList {
    try JSONDecoder.json().decode(IntegrationList.self, from: Data("[\(rows.joined(separator: ","))]".utf8))
}

private let signedOut = #","needsSignIn":true,"canReconnectFromPhone":true"#
private let noAccess = #"{"kind":"permission","check":"full_disk_access","done":false}"#

private func alerts(_ view: SettingsView?, _ integrations: IntegrationList? = nil) -> [SettingsAlert] {
    SettingsAlert.inOrder(isOutOfReach: false, view: view, integrations: integrations)
}

@Test func theMostSeriousComesFirst() throws {
    let all = SettingsAlert.inOrder(
        isOutOfReach: false, view: try view(backup: "broken", power: "needsGrant"),
        integrations: try list(
            integration("network:signal", "waiting_on_user", signedOut),
            integration("messages", "waiting_on_user", requirements: noAccess),
            integration("ai", "broken", #","why":"No credits left.""#)),
        isPendantFull: true, isSetupUnfinished: true)
    #expect(
        all == [
            .memoryAIStopped(why: "No credits left."), .accessGone, .backupStopped,
            .signedOut(source: "signal", name: "network:signal"), .pendantFull, .canSleep, .setupUnfinished,
        ])
    #expect(alerts(try view(backup: "needed", power: "needsGrant")) == [.noBackup, .canSleep])
}

@Test func outOfReachSaysNothingOfWhatItLastRead() throws {
    let old = try view(backup: "broken", power: "needsGrant")
    #expect(SettingsAlert.inOrder(isOutOfReach: true, view: old, integrations: nil) == [.outOfReach])
    #expect(
        SettingsAlert.inOrder(isOutOfReach: true, view: nil, integrations: nil, isPendantFull: true)
            == [.outOfReach, .pendantFull])
    // Without internet on the iPhone, nothing is said against the computer.
    let offline = SettingsAlert.inOrder(isOutOfReach: true, isOffline: true, view: old, integrations: nil)
    #expect(offline == [.offline] && offline.first?.thing == .phone)
}

@Test func whatHeTurnedOffIsSettled() throws {
    #expect(alerts(try view(backup: "done", isBackupOn: false)).isEmpty)
    #expect(alerts(try view(neverSleep: "false", power: "needsGrant")).isEmpty)
    let off = try list(
        integration("network:signal", "off", signedOut), integration("messages", "off", requirements: noAccess))
    #expect(alerts(try view(), off).isEmpty)
}

@Test func theUnknownIsNeverBroken() throws {
    #expect(alerts(nil).isEmpty)
    #expect(alerts(try view(backup: "newer than this app", neverSleep: "null", power: "needsGrant")).isEmpty)
    let unread = #"{"kind":"credits","done":false,"isUnread":true}"#
    let unsure = try list(
        integration("ai", "waiting_on_user", requirements: unread), integration("network:signal", "connecting"))
    #expect(alerts(try view(), unsure).isEmpty)
    #expect(alerts(try view(), try list(integration("ai", "unknown"))).isEmpty)
}

@Test func openingAStepOnTheComputerDoesNotSettleIt() throws {
    #expect(alerts(try view(backup: "waiting", isBackupOn: true)) == [.backupStopped])
    #expect(alerts(try view(backup: "waiting", isBackupOn: false)) == [.noBackup])
}

@Test func eachIsAboutOneOfHisThings() {
    #expect(SettingsAlert.canSleep.thing == .computer)
    #expect(SettingsAlert.signedOut(source: "signal", name: "Signal").thing == .phone)
    #expect(SettingsAlert.pendantFull.thing == .pendant)
    #expect(SettingsAlert.setupUnfinished.thing == nil)
}
