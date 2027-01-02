import Foundation
import LifeNavigation
import LifeNotifications
import LifeSettingsMeta
@testable import LifeWire
import Testing
import UserNotifications
import Wire

private func fix(_ ref: String, title: String = "Stopped", needs: String = "[]") -> String {
    #"{"ref":"\#(ref)","cardVersion":"0","group":"fix","title":"\#(title)","question":"What it means.","asker":"life","options":[],"#
        + #""clips":[],"likelyPeople":[],"links":[],"needs":\#(needs)}"#
}
private func request(_ json: String) throws -> RequestForOwner {
    try JSONDecoder.wire.decode(RequestForOwner.self, from: Data(json.utf8))
}
private func read(_ fixes: [String], state: String = "needs_you") throws -> ThreadRead {
    let items = fixes.map {
        #"{"kind":"ask","ref":"x\#(UUID())","at":"2026-12-23T09:00:00.000Z","state":"\#(state)","isOpen":true,"requestForOwner":\#($0)}"#
    }
    return try JSONDecoder.wire.decode(
        ThreadRead.self, from: Data(#"{"items":[\#(items.joined(separator: ","))]}"#.utf8))
}

@Test func oneProblemIsItsTitleAndSeveralAreOneLine() throws {
    let whatsapp = fix("fix:signed-out/whatsapp", title: "WhatsApp is signed out")
    #expect(SetupLine(try read([whatsapp]))?.title == "WhatsApp is signed out")
    #expect(SetupLine(try read([whatsapp, fix("fix:broken/backup")])) == .several(2))
    // Put off or not, only its fix takes it away.
    #expect(SetupLine(try read([whatsapp], state: "later")) != nil)
    // What works with less, or was never set up, waits elsewhere.
    #expect(SetupLine(try read([fix("fix:not-linked/line"), fix("fix:budget/2026-12")])) == nil)
    #expect(SetupLine(nil) == nil)
}

@Test func theLineSaysWhatIsBackOnce() throws {
    let whatsapp = SetupLine.problem(try request(fix("fix:signed-out/whatsapp")))
    #expect(whatsapp.afterFix == .fixed("WhatsApp is back"))
    #expect(whatsapp.afterFix?.afterFix == nil)
    #expect(SetupLine.problem(try request(fix("fix:broken/backup"))).afterFix == .fixed("Working again"))
    // Switched off, it was not fixed: the line just leaves.
    let refs: Set = ["fix:signed-out/whatsapp"]
    #expect(whatsapp.afterFix(of: refs, turnedOff: refs) == nil)
    #expect(whatsapp.afterFix(of: refs, turnedOff: ["fix:broken/backup"]) == .fixed("WhatsApp is back"))
}

@Test func everyProblemOpensItsFix() throws {
    func at(_ ref: String, needs: String = "[]") throws -> SetupFix? { SetupFix(try request(fix(ref, needs: needs))) }
    #expect(
        try at("fix:signed-out/whatsapp") == .page(.reconnectNetwork(source: "whatsapp", label: "WhatsApp")))
    #expect(try at("fix:broken/ai") == .page(.ai(.memory)))
    #expect(try at("fix:broken/report") == .page(.value(SettingsMap.nightlyReport)))
    #expect(try at("fix:broken/backup") == .backup)
    #expect(try at("fix:broken/computer_screen") == .page(.rememberedScreen))
    for ref in ["access", "google"] {
        #expect(try at("fix:broken/\(ref)") == .page(.computerSetup))
    }
    // Mended on his computer alone: the card says so.
    for ref in ["voice", "watcher", "card/night"] { #expect(try at("fix:broken/\(ref)") == .card) }
    #expect(try at("fix:phone-push/2026-12-05T16:31:28.000Z") == .page(.phone(.permissions)))
    // A PIN to confirm is on its card.
    let pin = #"[{"kind":"text","line":"PIN: 1234","label":"PIN","text":"1234"}]"#
    #expect(try at("fix:signed-out/line", needs: pin) == .card)
    #expect(try at("fix:not-linked/line") == nil)
}

@Test func aProblemsNotificationSaysItOnceAndOffersOnlyItsFix() throws {
    let card = try request(fix("fix:signed-out/whatsapp", title: "WhatsApp is signed out"))
    let note = OwnerRequestNotification.of(card, card: "{}")
    #expect([note.title, note.subtitle, note.body] == ["WhatsApp is signed out", "", "What it means."])
    #expect(note.category == OwnerRequestNotification.fixCategory)
    #expect(OwnerRequestNotification.actions(card).map(\.identifier) == [OwnerRequestNotification.fix])
    #expect(OwnerRequestNotification.answer(OwnerRequestNotification.later, typed: nil, to: card) == nil)
    #expect(NotifiedDraft.of(card) == .fix(card))
}
