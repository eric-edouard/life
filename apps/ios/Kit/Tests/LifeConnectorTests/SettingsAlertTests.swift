import Foundation
import LifeWire
import Testing
import Wire

@testable import LifeNavigation
@testable import LifeSettingsMeta

private let now = Date(timeIntervalSince1970: 1_790_000_000)

/// Done on this phone: no window opens at the computer.
private let noMacStep = ["health", "interview", "location", "messaging", "notifications", "pendant"]

private func view(
    _ steps: [String: String] = [:], _ settings: [String: String] = [:], usedPercent: Double? = nil,
    atComputer: [String: String] = [:], reason: String? = nil
) throws -> SettingsView {
    let rows = settings.sorted { $0.key < $1.key }.map {
        #"{"key":"\#($0.key)","label":"\#($0.key)","section":"host","value":\#($0.value),"isChanged":false}"#
    }
    let macSteps = steps.sorted { $0.key < $1.key }.map {
        #"{"id":"\#($0.key)","label":"\#($0.key)","section":"host","status":"\#(atComputer[$0.key] ?? $0.value)","canOpen":true}"#
    }
    // The same facts as the setup steps say them (`setupSteps`).
    let setupSteps = steps.sorted { $0.key < $1.key }.map {
        let id = $0.key == "permission:full_disk_access" ? "full_disk_access" : $0.key
        let why = reason.map { #","reason":"\#($0)""# } ?? ""
        let mac = noMacStep.contains(id) ? "" : #","macStep":"\#($0.key)""#
        return
            #"{"id":"\#(id)","label":"\#(id)","gain":"It works","by":"computer","state":"\#($0.value)","isSkippable":true\#(mac)\#(why)}"#
    }
    let usage = usedPercent.map { #","usage":{"usedPercent":\#($0),"resetsAt":4000000000}"# } ?? ""
    let text = """
        {"sections":[],"settings":[\(rows.joined(separator: ","))],"macSteps":[\(macSteps.joined(separator: ","))],
         "setupSteps":[\(setupSteps.joined(separator: ","))],
         "aiOverview":{"at":"2026-12-01T00:00:00Z","memory":{"provider":"Claude"\(usage)},
                       "askLife":{"effective":"Claude","configured":"Claude","source":"unset"},
                       "agents":{"effective":"Claude","configured":"Claude","source":"unset"}}}
        """
    return try JSONDecoder.json().decode(SettingsView.self, from: Data(text.utf8))
}

private func integration(_ id: String, _ state: String, requirements: String = "", _ more: String = "") -> String {
    #"{"id":"\#(id)","name":"\#(id)","icon":"x","privacy":"","group":"sources","state":"\#(state)","requirements":[\#(requirements)]\#(more)}"#
}

private func list(_ rows: String...) throws -> IntegrationList {
    try JSONDecoder.json().decode(IntegrationList.self, from: Data("[\(rows.joined(separator: ","))]".utf8))
}

private let held = #","holds":"12 messages""#
private let signedOut = #","needsSignIn":true,"canReconnectFromPhone":true"#
private let noAccess = #"{"kind":"permission","check":"full_disk_access","done":false}"#
private let noSignIn = #"{"kind":"sign_in","with":"claude","done":false}"#

private func alerts(_ view: SettingsView?, _ integrations: IntegrationList? = nil) -> [SettingsAlert] {
    SettingsAlert.inOrder(isOutOfReach: false, view: view, integrations: integrations, now: now)
}

private func setup(
    _ view: SettingsView?, _ integrations: IntegrationList? = nil, phone: [String: Bool] = [:]
) -> SetupProgress? {
    .now(in: view, phone: phone, alerts: alerts(view, integrations))
}

@Test func theMostSeriousComesFirst() throws {
    let all = SettingsAlert.inOrder(
        isOutOfReach: false, view: try view(["backup": "broken", "power": "broken", "ai": "broken"]),
        integrations: try list(
            integration("network:signal", "waiting_on_user", signedOut + held),
            integration("messages", "waiting_on_user", requirements: noAccess, held),
            integration("ai", "waiting_on_user", requirements: noSignIn)),
        isPendantFull: true, now: now)
    #expect(
        all.map(\.id) == ["memoryAI", "access", "backup", "network:signal", "pendantFull", "step:power"])
    #expect(all.first == .memoryAIStopped(.signedOut(name: "Claude")))
}

@Test func neverSetUpIsAStepAndStoppedIsAnAlert() throws {
    let fresh = try view([
        "ai": "needed", "backup": "needed", "power": "needed", "google": "needed",
        "permission:full_disk_access": "needed", "reach": "done", "messaging": "needed",
    ])
    let lacking = try list(
        integration("ai", "waiting_on_user", requirements: noSignIn),
        integration("messages", "waiting_on_user", requirements: noAccess),
        integration("network:signal", "waiting_on_user", signedOut))
    #expect(alerts(fresh, lacking).isEmpty)
    let progress = try #require(setup(fresh, lacking))
    #expect(
        Set(progress.left.map(\.id)) == [
            "ai", "backup", "power", "google", "full_disk_access", "messaging",
        ])
    #expect(progress.done == 1 && progress.total == 7)

    // The same facts once Life holds something of each: they worked, and stopped. None is asked twice.
    let noGoogle = #"{"kind":"sign_in","with":"google","done":false}"#
    let worked = try list(
        integration("ai", "broken"), integration("messages", "waiting_on_user", requirements: noAccess, held),
        integration("source:gmail", "waiting_on_user", requirements: noGoogle, held),
        integration("network:signal", "waiting_on_user", signedOut + held))
    let stopped = try view([
        "ai": "needed", "backup": "needed", "power": "needed", "google": "broken",
        "permission:full_disk_access": "needed", "reach": "done", "messaging": "broken",
    ])
    #expect(alerts(stopped, worked).map(\.id) == ["memoryAI", "access", "network:signal", "step:google"])
    #expect(setup(stopped, worked)?.left.map(\.id).sorted() == ["backup", "power"])
}

@Test func anAccessGivenBackIsNoAlert() throws {
    let slow = try list(integration("messages", "waiting_on_user", requirements: noAccess, held))
    #expect(alerts(try view(["permission:full_disk_access": "waiting"]), slow) == [.accessGone])
    #expect(alerts(try view(["permission:full_disk_access": "done"]), slow).isEmpty)
}

/// A failed disk probe beside data Life holds is no refusal.
@Test func anAccessLifeCouldNotCheckIsNoAlert() throws {
    let unread = #"{"kind":"permission","check":"full_disk_access","done":false,"isUnread":true}"#
    let unsure = try list(integration("source:imessage", "connecting", requirements: unread, held))
    #expect(!unsure.all[0].needsFullDiskAccess && unsure.all[0].isFullDiskAccessUnread)
    #expect(alerts(try view(["permission:full_disk_access": "unknown"]), unsure).isEmpty)
    // A confirmed refusal still says so, even beside one that couldn't be checked.
    let lost = try list(
        integration("source:notes", "connecting", requirements: unread, held),
        integration("source:imessage", "waiting_on_user", requirements: noAccess, held))
    #expect(lost.all[1].needsFullDiskAccess && !lost.all[1].isFullDiskAccessUnread)
    #expect(alerts(try view(["permission:full_disk_access": "broken"]), lost) == [.accessGone])
}

@Test func anAIUsedUpSaysUntilWhen() throws {
    guard case .memoryAIStopped(.usedUp(let name, let until)) = alerts(try view(usedPercent: 100)).first else {
        Issue.record("not used up")
        return
    }
    #expect(name == "Claude" && until > now)
    #expect(alerts(try view(usedPercent: 99)).isEmpty)
}

@Test func outOfReachSaysNothingOfWhatItLastRead() throws {
    let old = try view(["backup": "broken"])
    func away(isOffline: Bool = false, isPendantFull: Bool = false) -> [SettingsAlert] {
        SettingsAlert.inOrder(
            isOutOfReach: true, isOffline: isOffline, view: old, integrations: nil, isPendantFull: isPendantFull,
            now: now)
    }
    #expect(away() == [.outOfReach])
    #expect(away(isPendantFull: true) == [.outOfReach, .pendantFull])
    // Without internet on the iPhone, nothing is said against the computer.
    #expect(away(isOffline: true) == [.offline] && SettingsAlert.offline.thing == .phone)
}

@Test func whatHeTurnedOffIsSettled() throws {
    let done = try view(["backup": "done", "power": "done"], ["backup": "false", "host.neverSleep": "false"])
    let off = try list(
        integration("network:signal", "off", signedOut + held),
        integration("messages", "off", requirements: noAccess, held))
    #expect(alerts(done, off).isEmpty)
    #expect(setup(done, off)?.left.isEmpty == true)
    #expect(setup(try view(["power": "skipped", "google": "working"]))?.total == 0)
}

@Test func theUnknownIsNeverBroken() throws {
    #expect(alerts(nil).isEmpty && setup(nil) == nil)
    let old = #"{"sections":[],"settings":[]}"#
    #expect(setup(try JSONDecoder.json().decode(SettingsView.self, from: Data(old.utf8))) == nil)
    #expect(
        setup(try view(["unlock": "newer than this app", "newer step": "needed"]))?.left.map(\.id) == ["newer step"])
    #expect(alerts(try view(["backup": "newer than this app"])).isEmpty)
    let unread = #"{"kind":"credits","done":false,"isUnread":true}"#
    let unsure = try list(
        integration("ai", "waiting_on_user", requirements: unread), integration("network:signal", "connecting"))
    #expect(alerts(try view(["ai": "broken"]), unsure).isEmpty)
}

@Test func openingAStepOnTheComputerDoesNotSettleIt() throws {
    #expect(alerts(try view(["backup": "waiting"], ["backup": "true"])) == [.backupStopped])
    #expect(setup(try view(["backup": "waiting"], ["backup": "true"]))?.left.isEmpty == true)
    #expect(alerts(try view(["backup": "waiting"], ["backup": "false"])).isEmpty)
    #expect(setup(try view(["backup": "waiting"], ["backup": "false"]))?.left.map(\.id) == ["backup"])
}

@Test func thePhoneAnswersForItsOwnSteps() throws {
    let steps = try view(["health": "unknown", "location": "unknown", "notifications": "unknown"])
    let progress = try #require(setup(steps, phone: ["health": true, "location": false]))
    // Nobody told of notifications.
    #expect(progress.done == 1 && progress.left.map(\.id) == ["location"])
    #expect(setup(steps)?.total == 0)
    // The computer's own word stands: he skipped it.
    #expect(setup(try view(["health": "skipped"]), phone: ["health": false])?.total == 0)
}

@Test func aFixNeverOpensAPageSayingItIsOn() throws {
    // The list says it stopped; the computer's own step still says it is set.
    let why = "Life couldn’t find the disk for your backup. Plug it in."
    let gone = try view(["backup": "broken"], ["backup": "true"], atComputer: ["backup": "done"], reason: why)
    #expect(alerts(gone) == [.backupStopped])
    let page = FinishStage(.backup, view: gone, isOutOfReach: false)
    #expect(page.state == .ask && page.title == "Fix backup" && page.lead == why)
    let open = try view(["backup": "waiting"], ["backup": "true"], reason: why)
    #expect(FinishStage(.backup, view: open, isOutOfReach: false).lead == why)
    #expect(
        FinishStage(
            .backup, view: try view(["backup": "done"], ["backup": "true"]), isOutOfReach: false
        ).state == .done)
    let google = try view(["google": "broken"], atComputer: ["google": "done"])
    #expect(ComputerStepStage("google", view: google, isRepair: true, isOutOfReach: false).state == .ask)
}

/// From a refused mail, broken → waiting → done is a sign-in: it says so once, and the way back to the draft.
@Test func aDraftsSignInIsDoneOnceItsStepWasSeenToChange() throws {
    var signIn = DraftSignIn(address: "ana@example.test")
    let broken = try view(["google": "broken"])
    let asked = signIn.stage(broken, isOutOfReach: false)
    #expect(asked.state == .ask && asked.title == "ana@example.test" && asked.back == "Back to the draft")
    #expect(asked.button(isOpening: false) == "Open it on my computer")
    signIn.opened(after: broken)
    let open = signIn.stage(try view(["google": "waiting"]), isOutOfReach: false)
    #expect(open.state == .open && open.back == "Back to the draft")
    #expect(
        open.lines.map(\.words) == [
            "This iPhone asked your computer", "Sign in to ana@example.test", "Tap Try again on your draft",
        ])
    #expect(open.lines[1].note == "This page updates by itself")
    #expect(signIn.stage(try view(["google": "waiting"]), isOutOfReach: true).state == .noAnswer)
    let done = signIn.stage(try view(["google": "done"]), isOutOfReach: false)
    #expect(done.state == .done && done.back == "Back to the draft" && done.lines.isEmpty)
    #expect(done.lead.contains("ana@example.test") && done.lead.contains("Try again"))
    // The setup list still says it stopped: not done.
    let stopped = try view(["google": "broken"], atComputer: ["google": "done"])
    #expect(signIn.stage(stopped, isOutOfReach: false).state == .ask)
    // Both buttons stand in every state, and only the way back closes the page.
    let gone = signIn.stage(try view(["google": "waiting"]), isOutOfReach: true)
    for stage in [asked, open, gone, done] {
        #expect(stage.back == "Back to the draft" && stage.button(isOpening: false) != nil)
    }
    #expect(done.button(isOpening: false) == "Open it again")
    // Opened again over that done read, it is no news any more.
    signIn.opened(after: try view(["google": "done"]))
    #expect(signIn.stage(try view(["google": "done"]), isOutOfReach: false).state == .open)
}

/// A step that read done all along says nothing of the account Google just refused.
@Test func aHealthyReadNeverEndsADraftsSignIn() throws {
    let healthy = try view(["google": "done"])
    var signIn = DraftSignIn(address: "ana@example.test")
    let asked = signIn.stage(healthy, isOutOfReach: false)
    #expect(asked.state == .ask && asked.back == "Back to the draft" && asked.lead.contains("refused this mail"))
    signIn.opened(after: healthy)
    let open = signIn.stage(healthy, isOutOfReach: false)
    #expect(open.state == .open && open.back == "Back to the draft")
    #expect(open.lines[1].words == "Sign in to ana@example.test")
    #expect(open.lines[1].note == "Google shows as signed in there, but Life can’t confirm this account")
    // No read just before the window opened: nothing to compare with.
    var unread = DraftSignIn(address: "ana@example.test")
    #expect(unread.stage(nil, isOutOfReach: false).state == .ask)
    unread.opened(after: nil)
    #expect(unread.stage(try view(["google": "waiting"]), isOutOfReach: false).state == .open)
    #expect(unread.stage(healthy, isOutOfReach: false).state == .open)
    // A window an earlier tap left open, opened again: never seen to need him, so done proves nothing.
    var again = DraftSignIn(address: "ana@example.test")
    again.opened(after: try view(["google": "waiting"]))
    #expect(again.stage(healthy, isOutOfReach: false).state == .open)
    // Settings keeps its own rule, its one button and no way back.
    let settings = ComputerStepStage("google", view: healthy, isOutOfReach: false)
    #expect(settings.state == .done && settings.back == nil && settings.button(isOpening: false) == "Done")
}

/// From a draft macOS refused to send: the app and where to allow it, the way back in every state, and never done, for
/// no read says whether Life may use it.
@Test func aDraftsAutomationNamesItsAppAndNeverSaysDone() throws {
    func stage(
        _ target: AnswerResult.AutomationTarget = .messages, isLocked: Bool = false, hasOpened: Bool = true,
        isOutOfReach: Bool = false
    ) throws -> ComputerStepStage {
        let view = try JSONDecoder.json().decode(
            SettingsView.self,
            from: Data(#"{"sections":[],"settings":[],"macSteps":[],"hostUnlock":{"isLocked":\#(isLocked)}}"#.utf8))
        return .allowing(target, view: view, hasOpened: hasOpened, isOutOfReach: isOutOfReach)
    }
    let asked = try stage(hasOpened: false)
    #expect(asked.state == .ask && asked.title == "Allow Life to use Messages")
    #expect(asked.button(isOpening: false) == "Open it on my computer")
    let open = try stage()
    #expect(open.state == .open)
    #expect(
        open.lines.map(\.words) == [
            "This iPhone asked your computer", "In Automation, turn on Messages under Life",
            "Tap Try again on your message",
        ])
    #expect(open.lines[1].note == "Life can’t tell from here when it’s done")
    let mail = try stage(.mail, hasOpened: false)
    #expect(mail.title == "Allow Life to use Mail" && mail.lines[1].words == "In Automation, turn on Mail under Life")
    let locked = try stage(isLocked: true)
    let gone = try stage(isOutOfReach: true)
    #expect(locked.state == .locked && gone.state == .noAnswer)
    // Settings never read: still a way to open it, never a dead end.
    let unread = ComputerStepStage.allowing(.messages, view: nil, hasOpened: false, isOutOfReach: false)
    for stage in [asked, open, mail, locked, gone, unread] {
        #expect(stage.back == "Back to your message" && stage.button(isOpening: false) != nil && stage.lines.count == 3)
    }
}

@Test func allGoodNeedsEveryAnswer() throws {
    let nothing = SettingsNeeds(all: [], setup: nil, reminders: SettingsReminders(), now: now)
    func calm(_ view: SettingsView?, _ rows: String...) throws -> String {
        let read = try JSONDecoder.json().decode(
            IntegrationList.self, from: Data("[\(rows.joined(separator: ","))]".utf8))
        let said = nothing.calm(unknowns: view?.unknowns(read), isReading: false)
        return [said.title, said.line].compactMap(\.self).joined(separator: ": ")
    }
    let fine = integration("ai", "working")
    #expect(try calm(try view(["backup": "done"]), fine) == "All good")
    // The phone answers for these itself.
    #expect(
        try calm(try view(["health": "unknown", "interview": "unknown", "notifications": "unknown"]), fine)
            == "All good")
    #expect(try calm(try view(["google": "unknown"]), fine) == "Unknown right now: Life can’t check google.")
    // One messaging app works, another's bridge is down.
    let down = integration("network:signal", "broken", held)
    #expect(
        try calm(try view(["messaging": "done"]), fine, down) == "Unknown right now: Life can’t check network:signal.")
    // Never used: nothing of his is missing.
    #expect(try calm(try view(["messaging": "done"]), fine, integration("network:line", "broken")) == "All good")
    // No voice server runs before speech is set up; once it is, or with a pendant or recordings, it is his loss.
    func voice(_ more: String = "") -> String {
        integration("voice", "broken", more).replacingOccurrences(of: #""group":"sources""#, with: #""group":"voice""#)
    }
    let heard = "Unknown right now: Life can’t check voice."
    #expect(try calm(try view(["transcription": "skipped"]), fine, voice()) == "All good")
    #expect(try calm(try view(["pendant": "done"]), fine, voice()) == heard)
    #expect(try calm(try view(["transcription": "done"]), fine, voice()) == heard)
    #expect(try calm(try view(["transcription": "skipped"]), fine, voice(held)) == heard)
    let old = try JSONDecoder.json().decode(SettingsView.self, from: Data(#"{"sections":[],"settings":[]}"#.utf8))
    #expect(try calm(old, fine) == "Unknown right now")
    #expect(nothing.calm(unknowns: nil, isReading: true).title == "One moment")
}

@Test func onlyAReadThatSaysSolvedEndsAReminder() throws {
    func isSolved(
        _ id: String, _ view: SettingsView?, _ rows: String..., isOutOfReach: Bool = false, hasRoom: Bool = false
    ) throws -> Bool {
        let read = try JSONDecoder.json().decode(
            IntegrationList.self, from: Data("[\(rows.joined(separator: ","))]".utf8))
        return SolvedNow(
            isOffline: false, isOutOfReach: isOutOfReach, view: view, integrations: read,
            setup: SetupProgress.now(in: view, alerts: []), hasPendantRoom: hasRoom
        ).isSolved(id)
    }
    for (id, step) in [
        ("backup", "backup"), ("access", "permission:full_disk_access"), ("step:google", "google"),
    ] {
        #expect(try isSolved(id, try view([step: "done"])) && isSolved(id, try view([step: "skipped"])), "\(id)")
        // A check that failed, one not read, and a computer that went away.
        #expect(try !isSolved(id, try view([step: "unknown"])) && !isSolved(id, nil), "\(id)")
        #expect(try !isSolved(id, try view([step: "done"]), isOutOfReach: true), "\(id)")
    }
    #expect(try isSolved("network:signal", nil, integration("network:signal", "working")))
    #expect(try !isSolved("network:signal", nil, integration("network:signal", "broken")))
    #expect(try !isSolved("network:signal", nil))
    // Its usage wasn't read: it may still be used up.
    #expect(try !isSolved("memoryAI", try view(["ai": "done"])))
    #expect(try isSolved("memoryAI", try view(["ai": "done"], usedPercent: 40)))
    #expect(try !isSolved("memoryAI", try view(["ai": "done"], usedPercent: 100)))
    #expect(try isSolved("setup", try view(["power": "done", "health": "unknown"])))
    #expect(try !isSolved("setup", try view(["power": "done", "google": "unknown"])))
    #expect(try !isSolved("setup", try view(["power": "needed"])) && !isSolved("setup", nil))
    #expect(try isSolved("pendantFull", nil, hasRoom: true) && !isSolved("pendantFull", nil))
}

@Test func whatHeTurnedOffIsNotSaidToWork() throws {
    func standing(_ state: String) throws -> SolvedNow.Standing? {
        SolvedNow(
            isOffline: false, isOutOfReach: false, view: try view(["backup": state]), integrations: nil, setup: nil,
            hasPendantRoom: false
        ).standing("backup")
    }
    #expect(try standing("done") == .working && standing("skipped") == .off && standing("broken") == nil)
}

@Test func theInterviewIsAskedWhereHeIsSent() {
    var record = Onboarding()
    #expect(!record.asksInterview(isThreadEmpty: true, isAskedFor: true))
    record.begin()
    #expect(record.asksInterview(isThreadEmpty: true, isAskedFor: false))
    // After his words, only when he asked for it.
    #expect(!record.asksInterview(isThreadEmpty: false, isAskedFor: false))
    #expect(record.asksInterview(isThreadEmpty: false, isAskedFor: true))
    record.answer(.setupInterview, isLeft: true)
    #expect(!record.asksInterview(isThreadEmpty: false, isAskedFor: true))
}

@Test func aWindowLeftOpenIsGoneBackTo() throws {
    let open = try view(["backup": "waiting"], ["backup": "true"])
    #expect(SettingsAlert.backupStopped.windowWaiting(in: open) == .open)
    #expect(SettingsAlert.backupStopped.windowWaiting(in: try view(["backup": "broken"])) == nil)
    #expect(SettingsAlert.pendantFull.windowWaiting(in: open) == nil)
    let progress = setup(try view(["backup": "needed", "power": "waiting"]))
    #expect(progress?.next?.id == "power" && progress?.nextWords == "Life’s window is open on your computer.")
}

@Test func theNextStepIsSaidInASentence() {
    func progress(_ gain: String, _ reason: String? = nil) -> SetupProgress {
        SetupProgress(
            done: 0, left: [ListedSetupStep(id: "x", label: "Unlock", gain: gain, macStep: "x", reason: reason)])
    }
    #expect(progress("Your memory survives").nextWords == "Next: your memory survives.")
    #expect(progress("Life works at night").nextWords == "Next: Life works at night.")
    #expect(progress("x", "It isn’t trusted yet.").nextWords == "Unlock: It isn’t trusted yet.")
    #expect(progress("x").words == "1 step left")
    #expect(progress("x").checklistWords == "1 step left on this list")
    let two = SetupProgress(
        done: 0,
        left: [
            ListedSetupStep(id: "x", label: "Unlock", gain: "a", macStep: "x"),
            ListedSetupStep(id: "y", label: "Backup", gain: "b", macStep: "y"),
        ])
    #expect(two.checklistWords == "2 steps left on this list")
    #expect(SetupProgress.phoneWords(left: 1) == "1 step left on this iPhone")
    #expect(SetupProgress.phoneWords(left: 2) == "2 steps left on this iPhone")
}

/// One of each: a new alert doesn't compile here until it has a place in this walk.
private func everyAlert() -> [SettingsAlert] {
    func next(_ alert: SettingsAlert) -> SettingsAlert? {
        switch alert {
        case .leftTyped: .offline
        case .offline: .outOfReach
        case .outOfReach: .unknownPhone
        case .unknownPhone: .memoryAIStopped(.usedUp(name: "Claude", until: now))
        case .memoryAIStopped(.usedUp): .memoryAIStopped(.signedOut(name: "Claude"))
        case .memoryAIStopped(.signedOut): .memoryAIStopped(.other(why: nil))
        case .memoryAIStopped(.other): .accessGone
        case .accessGone: .backupStopped
        case .backupStopped: .signedOut(source: "signal", name: "Signal")
        case .signedOut(_, _, true): .signedOut(source: "whatsapp", name: "WhatsApp", fromPhone: false)
        case .signedOut(_, _, false): .pendantFull
        case .pendantFull: .stepStopped(id: "power", name: "Never sleep", about: nil)
        case .stepStopped: nil
        }
    }
    return Array(sequence(first: .leftTyped, next: next))
}

/// The computer's own list of steps, as it sends them.
private func everyStep() throws -> [String] {
    struct Words: Decodable {
        struct Step: Decodable { let label: String }
        let steps: [String: Step]
    }
    var root = URL(filePath: #filePath)
    for _ in 0..<6 { root.deleteLastPathComponent() }
    let file = root.appending(path: "apps/server/src/wire/settings/mac-step-words.json")
    return try JSONDecoder().decode(Words.self, from: Data(contentsOf: file)).steps.keys.sorted()
}

@Test func everyFixLandsWhereThatVeryThingIsSolved() throws {
    let steps = Set(try everyStep())
    for alert in everyAlert() {
        let fix = alert.fix
        #expect(!fix.button.isEmpty, "\(alert.id)")
        switch fix.landing {
        case .reach, .syncPendant, .pairPendant, .interview: break
        case .computerStep(let id): #expect(steps.contains(id), "\(id) is no step")
        case .page(let path):
            switch path {
            case .ai, .reconnectNetwork, .messagingNetworks: break
            // His computer's page draws this very card, with its Try again, in the keys' place.
            case .area(.computer) where alert == .leftTyped: break
            case .phone(.connection) where alert == .unknownPhone: break
            default: Issue.record("\(alert.id) lands on a general page, \(path)")
            }
        }
    }
}

/// The server's own list (`SETUP_STEPS`): each id and whether Life can do without it.
private func everySetupStep() throws -> [(id: String, isSkippable: Bool)] {
    struct Server: Decodable {
        struct Step: Decodable {
            let id: String
            let isSkippable: Bool
        }
        let setupSteps: [Step]
    }
    let server = try JSONDecoder().decode(Server.self, from: Data(wireText("life/server_enums.json").utf8))
    return server.setupSteps.map { ($0.id, $0.isSkippable) }
}

@Test func everyStepHeCanDoWithoutSaysSoWhereItIsSolved() throws {
    // The places that draw `SkipSetupStep`, beside each computer step's own sheet.
    let drawn: [SettingsFix.Landing] = [
        .page(.value("backfillFrom")), .page(.phone(.permissions)), .page(.ownerVoice), .page(.messagingNetworks),
        .page(.computerSetup), .pairPendant,
    ]
    for (id, isSkippable) in try everySetupStep() {
        let step = ListedSetupStep(id: id, label: id, gain: "x", isSkippable: isSkippable)
        #expect(isSkippable == (id != "ai"), "\(id)")
        guard isSkippable else {
            #expect(step.skipPlace == nil, "\(id) can be skipped")
            continue
        }
        switch step.skipPlace {
        case .computerStep: break
        case .some(let place): #expect(drawn.contains(place), "\(id) has no place to skip from")
        case nil: Issue.record("\(id) has no place to skip from")
        }
    }
}

@Test func onlyWhatIsStillNeededCanBeSkipped() throws {
    func ids(_ state: String, phone: [String: Bool] = [:]) throws -> [String] {
        ListedSetupStep.skippable(
            at: .page(.phone(.permissions)), in: try view(["health": state, "power": state]), phone: phone
        ).map(\.id)
    }
    // Its window may be open on the computer: it is still his to say no to.
    #expect(try ids("needed") == ["health"] && ids("waiting") == ["health"])
    #expect(try ids("unknown", phone: ["health": false]) == ["health"])
    #expect(try ids("unknown").isEmpty && ids("unknown", phone: ["health": true]).isEmpty)
    for state in ["done", "skipped", "broken", "working"] { #expect(try ids(state).isEmpty, "\(state)") }
}

/// The setup steps' shared list as the server defines it (`SETUP_STEPS`), each with its computer step.
@Test func everySetupStepLandsWhereItIsDone() throws {
    let ids = try everySetupStep().map(\.id)
    #expect(ids.count == 17)
    let steps = Set(try everyStep())
    for id in ids {
        switch ListedSetupStep.landing(of: id, macStep: nil) {
        case .computerStep(let step): #expect(steps.contains(step), "\(id) opens \(step), which is no step")
        case .page(let path):
            #expect(
                [.value("backfillFrom"), .phone(.permissions), .ownerVoice, .messagingNetworks].contains(path), "\(id)")
        case .pairPendant, .interview: break
        case .reach, .syncPendant, nil: Issue.record("\(id) has no place of its own")
        }
        // What opens on the computer opens there, whatever its id.
        #expect(ListedSetupStep.landing(of: id, macStep: "backup") == .computerStep("backup"))
    }
    #expect(ListedSetupStep.landing(of: "newer than this app", macStep: nil) == nil)
}

@Test func everyStepSaysWhatItGivesAndWhatToDoInEveryState() throws {
    let known = Set(ComputerStepWords.known.keys)
    let steps = Set(try everyStep())
    #expect(known == steps, "\(known.symmetricDifference(steps))")
    for id in steps.union(["network:signal"]) {
        for (status, state) in [
            ("needed", FinishStage.State.ask), ("broken", .ask), ("waiting", .open), ("done", .done),
            ("newer", .unknown),
        ] {
            let stage = ComputerStepStage(id, view: try view([id: status]), isOutOfReach: false)
            #expect(stage.state == state && !stage.title.isEmpty && !stage.lead.isEmpty, "\(id) \(status)")
            #expect((stage.button(isOpening: false) == nil) == (state == .unknown))
        }
        let again = ComputerStepStage(id, view: try view([id: "needed"]), isRepair: true, isOutOfReach: false)
        let first = ComputerStepStage(id, view: try view([id: "needed"]), isOutOfReach: false)
        #expect(again.lead != first.lead && again.title.isEmpty == false, "\(id) reads as a first setup")
        let back = ComputerStepStage(
            id, view: try view([id: "needed"]), isRepair: true, didNotHold: true, isOutOfReach: false)
        #expect(back.lead == "The last fix didn’t hold. " + again.lead)
        let away = ComputerStepStage(id, view: try view([id: "needed"]), isOutOfReach: true)
        #expect(away.state == .noAnswer && away.button(isOpening: false) == "Try again")
    }
}

/// Settings shows each problem once and misses none: a fix an alert already says is left out, any other is a row.
@Test func aFixNoAlertSaysIsStillListed() throws {
    func fix(_ ref: String) throws -> RequestForOwner {
        try JSONDecoder.wire.decode(
            RequestForOwner.self,
            from: Data(
                #"{"ref":"\#(ref)","cardVersion":"0","group":"fix","title":"T","question":"Q","asker":"life","options":[],"clips":[],"likelyPeople":[],"links":[]}"#
                    .utf8))
    }
    let refs = [
        "fix:broken/ai", "fix:broken/access", "fix:broken/backup", "fix:broken/google", "fix:signed-out/whatsapp",
        "fix:not-linked/line", "fix:phone-push/2026-12-05T16:31:28.000Z",
    ]
    let fixes = try refs.map(fix)
    #expect(SettingsAlert.unsaid(fixes, by: []).map(\.ref) == refs)
    let said: [SettingsAlert] = [
        .memoryAIStopped(.other(why: nil)), .accessGone, .backupStopped,
        .signedOut(source: "whatsapp", name: "WhatsApp"),
        .stepStopped(id: "google", name: "Google", about: nil),
    ]
    #expect(SettingsAlert.unsaid(fixes, by: said).map(\.ref) == Array(refs.suffix(2)))
}

@Test func aSignedOutAppWithoutPhoneReconnectStillAlerts() throws {
    let signedOutNoPhone = #","needsSignIn":true"#
    let apps = try list(
        integration("network:whatsapp", "waiting_on_user", signedOutNoPhone + held),
        integration("network:signal", "working", held),
        integration("network:line", "off", signedOutNoPhone + held))
    let found = alerts(try view(["messaging": "done"]), apps)
    #expect(found == [.signedOut(source: "whatsapp", name: "network:whatsapp", fromPhone: false)])
    #expect(found.first?.fix.button == "Open")
    #expect(found.first?.fix.landing == .page(.messagingNetworks))
}

@Test func backupWordsUseStepProblemAndReason() {
    let unchecked = ListedSetupStep(
        id: "backup", label: "Backup", gain: "Safe copy", state: .broken,
        problem: "unchecked", reason: "The last backup was made, but checking it failed.")
    #expect(SettingsAlert.backupWords(for: unchecked).title == "Backup couldn’t be checked")
    #expect(SettingsAlert.backupWords(for: unchecked).line == "The last backup was made, but checking it failed.")
    let full = ListedSetupStep(
        id: "backup", label: "Backup", gain: "Safe copy", state: .broken,
        problem: "full", reason: "The disk for your backup is full.")
    #expect(SettingsAlert.backupWords(for: full).title == "Backup stopped")
    #expect(SettingsAlert.backupWords(for: full).line == "The disk for your backup is full.")
    #expect(SettingsAlert.backupWords(for: nil).title == "Backup stopped")
    #expect(SettingsAlert.backupWords(for: nil).line == "Nothing new is copied.")
}
