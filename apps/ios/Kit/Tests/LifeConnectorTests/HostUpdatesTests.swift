import Foundation
@testable import LifeReadState
import LifeTransport
import LifeWire
import Testing

private func snapshot(_ phase: String, _ current: String = "1.0.0", deferred: Bool = false) throws -> HostUpdate {
    let json = """
        {"platform":"windows","phase":"\(phase)","current":"\(current)","target":"2.0.0",
        "offerId":"aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee","deferred":\(deferred)}
        """
    return try JSONDecoder().decode(HostUpdate.self, from: Data(json.utf8))
}

@MainActor @Test func hostUpdateNeedsExplicitProofAcrossRelaunch() async throws {
    let name = UUID().uuidString
    let defaults = try #require(UserDefaults(suiteName: name))
    defer { defaults.removePersistentDomain(forName: name) }
    let paired = PairedLife(origin: testURL("https://example.invalid"), clientID: "one", generation: 1)
    let updates = HostUpdates(defaults: defaults)
    let offer = try snapshot("available")
    _ = await updates.refresh(paired) { _, _ in .status(offer) }
    await updates.choose(.update, status: offer, for: paired) { _, _ in throw URLError(.timedOut) }
    await updates.choose(.update, status: offer, for: paired) { _, _ in
        Issue.record("duplicate approval")
        return .received
    }
    let reopened = HostUpdates(defaults: defaults)
    let now = Date()
    for seconds in [0, 100] {
        let delay = await reopened.refresh(paired, at: now.addingTimeInterval(Double(seconds))) { _, decision in
            #expect(decision == nil)
            return .inactive()
        }
        #expect(delay == (seconds == 0 ? 5 : 15))
        #expect(reopened.expected == "2.0.0")
    }
    for phase in ["current", "checking", "updated"] {
        _ = await reopened.refresh(paired) { _, _ in .status(try snapshot(phase, "2.0.0")) }
        #expect((reopened.expected == nil) == (phase == "updated"))
    }
}

@MainActor @Test func theComputersSystemIsKnownAcrossALaunchOutOfReach() async throws {
    let name = UUID().uuidString
    let defaults = try #require(UserDefaults(suiteName: name))
    defer { defaults.removePersistentDomain(forName: name) }
    let paired = PairedLife(origin: testURL("https://example.invalid"), clientID: "one", generation: 1)
    let updates = HostUpdates(defaults: defaults)
    #expect(updates.platform == nil)
    let windows = Data(#"{"platform":"windows","phase":"current","current":"1.0.0"}"#.utf8)
    _ = await updates.refresh(paired) { _, _ in .status(try JSONDecoder().decode(HostUpdate.self, from: windows)) }
    #expect(updates.platform == .windows)
    // It reports no update: still the same computer.
    _ = await updates.refresh(paired) { _, _ in .inactive() }
    #expect(updates.status == nil && updates.platform == .windows)

    let relaunched = HostUpdates(defaults: defaults)
    _ = await relaunched.refresh(paired) { _, _ in throw URLError(.timedOut) }
    #expect(relaunched.platform == .windows)
    // Another computer is never taken for it.
    let other = PairedLife(origin: testURL("https://other.invalid"), clientID: "two", generation: 1)
    let elsewhere = HostUpdates(defaults: defaults)
    _ = await elsewhere.refresh(other) { _, _ in throw URLError(.timedOut) }
    #expect(elsewhere.platform == nil)
    _ = await relaunched.refresh(other) { _, _ in throw URLError(.timedOut) }
    #expect(relaunched.platform == nil)
}

@MainActor @Test func deferredOfferInSettingsAndVerifiedRollback() async throws {
    let name = UUID().uuidString
    let defaults = try #require(UserDefaults(suiteName: name))
    defer { defaults.removePersistentDomain(forName: name) }
    let paired = PairedLife(origin: testURL("https://example.invalid"), generation: 1)
    let updates = HostUpdates(defaults: defaults)
    let offer = try snapshot("available")
    _ = await updates.refresh(paired) { _, _ in .status(offer) }
    await updates.choose(.later, status: offer, for: paired) { _, _ in .received }
    let quiet = try snapshot("available", deferred: true)
    _ = await updates.refresh(paired) { _, _ in .status(quiet) }
    #expect(updates.canChoose)
    await updates.choose(.update, status: quiet, for: paired) { _, _ in .received }
    #expect(updates.expected == "2.0.0")
    _ = await updates.refresh(paired) { _, _ in .status(try snapshot("rolledBack", "3.0.0")) }
    #expect(updates.expected != nil)
    _ = await updates.refresh(paired) { _, _ in .status(try snapshot("rolledBack")) }
    #expect(updates.expected == nil && updates.status?.offer == nil)
    updates.reset()
    await updates.choose(.update, status: quiet, for: paired) { _, _ in
        Issue.record("old pairing")
        return .received
    }
    #expect(updates.status == nil)
}

@MainActor @Test func staleOfferAndRepliesFromAnOldPairingCannotAct() async throws {
    let name = UUID().uuidString
    let defaults = try #require(UserDefaults(suiteName: name))
    defer { defaults.removePersistentDomain(forName: name) }
    let paired = PairedLife(origin: testURL("https://example.invalid"), generation: 1)
    let updates = HostUpdates(defaults: defaults)
    let offer = try snapshot("available")
    _ = await updates.refresh(paired) { _, _ in .status(offer) }
    await updates.choose(.update, status: offer, for: paired) { _, _ in .stale }
    #expect(updates.expected == nil && !updates.canChoose)
    _ = await updates.refresh(paired) { _, _ in
        await updates.reset()
        return .status(offer)
    }
    #expect(updates.status == nil)
    let replacement = PairedLife(target: paired.target, generation: 2)
    _ = await updates.refresh(replacement) { _, _ in .status(offer) }
    await updates.choose(.update, status: offer, for: paired) { _, _ in
        Issue.record("tap left its pairing")
        return .received
    }
    #expect(updates.canChoose)
}

@MainActor @Test func hostUpdateDoesNotStrandLaterOrAnUnconfirmedChoice() async throws {
    let name = UUID().uuidString
    let defaults = try #require(UserDefaults(suiteName: name))
    defer { defaults.removePersistentDomain(forName: name) }
    let paired = PairedLife(origin: testURL("https://example.invalid"), generation: 1)
    let updates = HostUpdates(defaults: defaults)
    _ = await updates.refresh(paired) { _, _ in .status(try snapshot("desktop", deferred: true)) }
    #expect(!updates.canChoose)
    let offer = try snapshot("available")
    _ = await updates.refresh(paired) { _, _ in .status(offer) }
    await updates.choose(.update, status: offer, for: paired) { _, _ in throw URLError(.timedOut) }
    _ = await updates.refresh(paired, at: Date().addingTimeInterval(601)) { _, decision in
        #expect(decision == nil)
        return .status(offer)
    }
    #expect(updates.canChoose && updates.expected == nil)
    await updates.choose(.update, status: offer, for: paired) { _, _ in .received }
    _ = await updates.refresh(paired) { _, _ in .status(try snapshot("updated", "2.0.0")) }
    #expect(updates.expected == nil)
}

@Test func phoneProtocolOverlapAndPilotBuildAreIndependent() {
    func check(_ range: String?, _ pilot: String? = "20261218.1422", installed: String = "20261218.0922")
        -> PhoneVersionFit
    {
        PhoneVersionFit(range: range, pilot: pilot, installed: installed, supported: 2...3)
    }
    #expect(check("1-1").advice == .updateComputer)
    #expect(check("4-5", nil).advice == .updatePhone)
    #expect(check("1-2").advice == .newerBuild("20261218.1422"))
    #expect(check("3-4", installed: "20261218.1422").advice == nil)
    #expect(check("2-3", installed: "20261219.0001").advice == nil)
    #expect(check("2-3", "20261219.2501").advice == nil)
    #expect(check("2-3", installed: "1").advice == nil)
    for range in [nil, "0-1", "4-2", "1", "1-2, 4-5"] {
        #expect(!check(range).isKnown && check(range).advice == nil)
    }
}

@MainActor @Test func phoneNoticeSurvivesIdleUpdaterButClearsOnDisconnect() async throws {
    let paired = PairedLife(origin: testURL("https://example.invalid"), generation: 1)
    let updates = HostUpdates()
    let check = PhoneVersionFit(range: "2-2", pilot: nil, installed: nil)
    _ = await updates.refresh(paired) { _, _ in .inactive(check) }
    #expect(updates.phone?.advice == .updatePhone && !updates.canChoose)
    _ = await updates.refresh(paired) { _, _ in .status(try snapshot("available"), check) }
    #expect(updates.canChoose && updates.phone?.advice == .updatePhone)
    _ = await updates.refresh(paired) { _, _ in throw URLError(.timedOut) }
    #expect(updates.phone == nil)
    updates.reset()
    #expect(updates.phone == nil)
}

@MainActor @Test func onlyASwitchReadAsOffExplainsAMissingCheck() async throws {
    let paired = PairedLife(origin: testURL("https://example.invalid"), generation: 1)
    let updates = HostUpdates()
    _ = await updates.refresh(paired) { _, _ in .inactive() }
    #expect(updates.isStoppedBySwitch(areChecksOn: false))
    #expect(!updates.isStoppedBySwitch(areChecksOn: true))
    #expect(!updates.isStoppedBySwitch(areChecksOn: nil))
    // An update this phone needs is still said, whatever the switch.
    let needsPhone = PhoneVersionFit(range: "2-2", pilot: nil, installed: nil)
    _ = await updates.refresh(paired) { _, _ in .inactive(needsPhone) }
    #expect(!updates.isStoppedBySwitch(areChecksOn: false))
}

@Test func twoDevicesUpdateTheComputerFirstUnlessItAlreadyNeedsANewerPhone() {
    func order(hostRange: String) -> UpdateCoordination {
        UpdateCoordination.resolve(
            phone: PhoneVersionFit(
                range: hostRange, pilot: "20261222.1200", installed: "20261221.1200", supported: 1...1),
            hostStatus: nil, hasComputerUpdate: true)
    }
    #expect(order(hostRange: "1-1") == .computerFirst)
    #expect(order(hostRange: "2-2") == .phoneFirst)
}

@MainActor @Test func disconnectTimelineProgressPersistenceAndCapabilityDecisions() async throws {
    let name = UUID().uuidString
    let defaults = try #require(UserDefaults(suiteName: name))
    defer { defaults.removePersistentDomain(forName: name) }
    let paired = PairedLife(origin: testURL("https://example.invalid"), clientID: "phone-1", generation: 1)
    let updates = HostUpdates(defaults: defaults)

    let recoveryId = "11111111-2222-4333-8444-555555555555"
    let rolledBackJson = """
        {"platform":"mac","phase":"rolledBack","current":"0.14.0","target":"0.15.0",
        "dataState":"restored","capabilities":["check","retry","skip"],"recoveryOfferId":"\(recoveryId)"}
        """
    let rolledBack = try JSONDecoder().decode(HostUpdate.self, from: Data(rolledBackJson.utf8))
    #expect(HostUpdate.Decision(status: rolledBack, action: .retry) != nil)
    #expect(HostUpdate.Decision(status: rolledBack, action: .skip) != nil)
    #expect(HostUpdate.Decision(status: rolledBack, action: .check) != nil)

    _ = await updates.refresh(paired) { _, _ in .status(rolledBack) }
    await updates.choose(.retry, status: rolledBack, for: paired) { _, decision in
        #expect(decision != nil)
        return .received
    }
    let start = Date()
    _ = await updates.refresh(paired, at: start) { _, _ in throw URLError(.timedOut) }
    #expect(updates.disconnectStage(at: start.addingTimeInterval(5)) == .expectedRestart)
    #expect(updates.disconnectStage(at: start.addingTimeInterval(40)) == .waiting(elapsedSeconds: 40))
    #expect(updates.disconnectStage(at: start.addingTimeInterval(120)) == .takingLonger(elapsedSeconds: 120))
    #expect(updates.disconnectStage(at: start.addingTimeInterval(700), isPhoneOffline: true) == .phoneOffline)

    // Honest TestFlight handoff verification persists across relaunch until the target build actually installs.
    updates.markPhoneHandoffOpened(expectedBuild: "20261222.1200", at: start)
    #expect(updates.phoneHandoffUnfinished(installedBuild: "20261221.1200"))
    let relaunched = HostUpdates(defaults: defaults)
    _ = await relaunched.refresh(paired) { _, _ in .inactive() }
    #expect(relaunched.phoneHandoffUnfinished(installedBuild: "20261221.1200"))
    #expect(!relaunched.phoneHandoffUnfinished(installedBuild: "20261222.1200"))
}

@MainActor @Test func manualCheckRequiresFreshLookupAndProtocolOnly204NeverClaimsUpToDate() async throws {
    let name = UUID().uuidString
    let defaults = try #require(UserDefaults(suiteName: name))
    defer { defaults.removePersistentDomain(forName: name) }
    let paired = PairedLife(origin: testURL("https://example.invalid"), clientID: "phone-1", generation: 1)
    let updates = HostUpdates(defaults: defaults)

    // Protocol-only 204 (.inactive) never claims "up to date".
    let checkOnly = PhoneVersionFit(range: "1-1", pilot: nil, installed: nil)
    _ = await updates.refresh(paired) { _, _ in .inactive(checkOnly) }
    #expect(!updates.isConfirmedUpToDate)

    // Passive refresh with current status does not invent a manual check result; explicit check waits for lastCheckedAt.
    let before = try JSONDecoder().decode(
        HostUpdate.self,
        from: Data(
            """
            {"platform":"mac","phase":"current","current":"0.14.0",
            "capabilities":["check"],"lastCheckedAt":1000}
            """.utf8))
    let after = try JSONDecoder().decode(
        HostUpdate.self,
        from: Data(
            """
            {"platform":"mac","phase":"current","current":"0.14.0",
            "capabilities":["check"],"lastCheckedAt":2000}
            """.utf8))
    _ = await updates.refresh(paired) { _, _ in .status(before) }
    #expect(!updates.lastCheckConfirmed)

    actor PollCounter {
        var count = 0
        func next() -> Int {
            count += 1
            return count
        }
    }
    let counter = PollCounter()
    await updates.checkNow(for: paired, pollDelayNanoseconds: 0) { _, decision in
        if decision != nil { return .received }
        let n = await counter.next()
        return .status(n >= 2 ? after : before)
    }
    #expect(updates.lastCheckConfirmed)
    #expect(updates.manualCheckState == .confirmed)
    #expect(updates.isConfirmedUpToDate)

    // Timed-out or rejected manual check surfaces .unconfirmed and NEVER claims up to date.
    await updates.checkNow(for: paired, pollAttempts: 2, pollDelayNanoseconds: 0) { _, decision in
        if decision != nil { return .received }
        return .status(after)
    }
    #expect(!updates.lastCheckConfirmed)
    #expect(updates.manualCheckState == .unconfirmed)
    #expect(!updates.isConfirmedUpToDate)
}

@MainActor @Test func downloadProgressClearsWhenHostAdvancesToInstallingOrChecking() async throws {
    let name = UUID().uuidString
    let defaults = try #require(UserDefaults(suiteName: name))
    defer { defaults.removePersistentDomain(forName: name) }
    let paired = PairedLife(origin: testURL("https://example.invalid"), clientID: "phone-1", generation: 1)
    let updates = HostUpdates(defaults: defaults)

    let offer = try snapshot("available")
    _ = await updates.refresh(paired) { _, _ in .status(offer) }
    await updates.choose(.update, status: offer, for: paired) { _, _ in .received }

    let downloaded = try JSONDecoder().decode(
        HostUpdate.self,
        from: Data(
            """
            {"platform":"mac","phase":"downloading","current":"1.0.0","target":"2.0.0",
            "progress":{"completed":1000,"total":1000,"unit":"bytes"}}
            """.utf8))
    _ = await updates.refresh(paired) { _, _ in .status(downloaded) }
    #expect(updates.lastKnownProgress?.completed == 1000)

    // Advancing to installing clears cached download progress immediately (no stale "100% downloaded").
    _ = await updates.refresh(paired) { _, _ in .status(try snapshot("installing")) }
    #expect(updates.lastKnownProgress == nil)
    // Even after a subsequent brief disconnect during restart, stale download bytes stay gone.
    _ = await updates.refresh(paired) { _, _ in throw URLError(.timedOut) }
    #expect(updates.lastKnownProgress == nil)
}

@MainActor @Test func bidirectionalWireDecodingMatchesFrozenV014AndFutureRichHostPayloads() async throws {
    // 1. New phone <-> old v0.14 host: load the real frozen v0.14 fixture and decode all 11 phases cleanly.
    let fixtureURL = URL(fileURLWithPath: #filePath)
        .deletingLastPathComponent()  // LifeConnectorTests
        .deletingLastPathComponent()  // Tests
        .deletingLastPathComponent()  // Kit
        .deletingLastPathComponent()  // ios
        .deletingLastPathComponent()  // apps
        .deletingLastPathComponent()  // repo root
        .appendingPathComponent("fixtures/migrations/v0.14/host-update.json")
    struct FrozenHostUpdateFixture: Decodable {
        let closedPhases: [String]
        let statuses: [HostUpdate]
    }
    let frozenData = try Data(contentsOf: fixtureURL)
    let frozen = try JSONDecoder().decode(FrozenHostUpdateFixture.self, from: frozenData)
    #expect(frozen.closedPhases.count == 11)
    #expect(frozen.statuses.count == 11)

    let paired = PairedLife(origin: testURL("https://example.invalid"), clientID: "phone-1", generation: 1)
    let updates = HostUpdates()
    for status in frozen.statuses {
        _ = await updates.refresh(paired) { _, _ in .status(status) }
        #expect(updates.status?.phase == status.phase)
    }

    // 2. Current phone <-> future richer host: all additive refinements + unknown future keys/stages decode cleanly.
    let futureJson = """
        {"platform":"mac","phase":"checking","current":"0.15.0","target":"0.16.0",
        "attemptId":"aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
        "stage":"futureCustomStage","stageAt":1797948000100,"startedAt":1797948000000,
        "progress":{"completed":2,"total":5,"unit":"steps"},
        "reason":"futureReason","requiredBytes":2048000000,"dataState":"futureDataState",
        "lastCheckedAt":1797948000200,"capabilities":["check","retry","skip","futureCap"],
        "brandNewFutureKey":{"nested":true}}
        """
    let decoded = try JSONDecoder().decode(HostUpdate.self, from: Data(futureJson.utf8))
    #expect(decoded.phase == .checking)
    #expect(decoded.stage == "futureCustomStage")
    #expect(decoded.progress?.completed == 2)
    #expect(decoded.progress?.total == 5)
    #expect(decoded.supports("check"))
}

@MainActor @Test func coordinatedTwoDeviceStepTwoPersistsAndNeverPromptsPhoneForUpdateComputer() async throws {
    let name = UUID().uuidString
    let defaults = try #require(UserDefaults(suiteName: name))
    defer { defaults.removePersistentDomain(forName: name) }
    let paired = PairedLife(origin: testURL("https://example.invalid"), clientID: "phone-1", generation: 1)
    let updates = HostUpdates(defaults: defaults)

    let newerPhone = PhoneVersionFit(
        range: "1-1", pilot: "20261222.1200", installed: "20261221.1200", supported: 1...1)
    let offer = try snapshot("available")
    _ = await updates.refresh(paired) { _, _ in .status(offer, newerPhone) }
    await updates.choose(.update, status: offer, for: paired) { _, _ in .received }
    // Even after the computer finishes updating (and leaves available), Step 2 persists across relaunch!
    let reopened = HostUpdates(defaults: defaults)
    _ = await reopened.refresh(paired) { _, _ in .status(try snapshot("updated", "2.0.0"), newerPhone) }
    #expect(reopened.needsPhoneUpdate)
    #expect(reopened.isTwoDeviceStepTwo)

    // When phone advice is .updateComputer (host older than phone), NEVER claim phone needs an update!
    let hostTooOld = PhoneVersionFit(range: "1-1", pilot: nil, installed: nil, supported: 2...2)
    _ = await reopened.refresh(paired) { _, _ in .status(try snapshot("updated", "2.0.0"), hostTooOld) }
    #expect(!reopened.needsPhoneUpdate)
    #expect(!reopened.isTwoDeviceStepTwo)

    // Concrete download/install phases never let stale lastKnownStage linger.
    let preparing = try JSONDecoder().decode(
        HostUpdate.self,
        from: Data(
            """
            {"platform":"mac","phase":"checking","current":"1.0.0","target":"2.0.0","stage":"preparing"}
            """.utf8))
    _ = await reopened.refresh(paired) { _, _ in .status(preparing) }
    #expect(reopened.lastKnownStage == "preparing")
    _ = await reopened.refresh(paired) { _, _ in .status(try snapshot("downloading")) }
    #expect(reopened.lastKnownStage == nil)
}

/// Every phase and stage the computer publishes: its step, or none when nothing sure can be said.
@MainActor
@Test(
    arguments: [
        ("downloading", nil, HostUpdates.Step.download), ("waiting", "preparing", .download),
        ("waiting", nil, .install),
        ("installing", nil, .install), ("checking", "preparing", .data), ("checking", "backingUp", .data),
        ("checking", "migrating", .data), ("checking", "verifying", .check), ("checking", nil, .check),
        ("checking", "restarting", nil), ("checking", "recovering", nil), ("current", nil, nil),
        ("available", nil, nil),
        ("desktop", nil, nil), ("updated", nil, nil), ("failed", nil, nil), ("rolledBack", nil, nil),
        ("manual", nil, nil),
    ] as [(String, String?, HostUpdates.Step?)])
func anUpdatesStepFollowsWhatTheComputerSaid(phase: String, stage: String?, step: HostUpdates.Step?) async throws {
    let name = UUID().uuidString
    let defaults = try #require(UserDefaults(suiteName: name))
    defer { defaults.removePersistentDomain(forName: name) }
    let updates = HostUpdates(defaults: defaults)
    let stageField = stage.map { ",\"stage\":\"\($0)\"" } ?? ""
    let json = """
        {"platform":"mac","phase":"\(phase)","current":"1.0.0","target":"2.0.0"\(stageField)}
        """
    let status = try JSONDecoder().decode(HostUpdate.self, from: Data(json.utf8))
    _ = await updates.refresh(PairedLife(origin: testURL("https://example.invalid"), generation: 1)) { _, _ in
        .status(status)
    }
    #expect(updates.currentStep == step)
    // Accepted on the Mac: only a wait with no attempt of this phone's asks for the click there.
    #expect(updates.isWaitingForClickOnMac == (phase == "waiting"))
    #expect(updates.isAcceptedOnComputerOnly == (phase == "desktop"))
}

/// update-wait-hid-its-reason (30 Dec 2026): a 28-minute wait before the download read "Getting ready." throughout.
@MainActor
@Test(
    arguments: [
        ("preparing", nil, 0, "Getting ready."),
        ("preparing", "nightly", 0, "Life is updating your memory first, then the update starts."),
        (
            "preparing", "nightly", 28,
            "It is updating your memory. The update has waited 28 minutes and goes in right after."
        ),
        ("preparing", "recoveryKey", 28, "Save your recovery key on your computer first."),
        (nil, "import", 0, "Downloaded. Life is bringing in your older messages first, then it restarts by itself."),
        (nil, "voice", 5, "It is finishing with a recording. The update has waited 5 minutes and goes in right after."),
    ] as [(String?, String?, Int, String)])
func aWaitingUpdateSaysWhatItWaitsFor(stage: String?, reason: String?, minutes: Int, line: String) async throws {
    let name = UUID().uuidString
    let defaults = try #require(UserDefaults(suiteName: name))
    defer { defaults.removePersistentDomain(forName: name) }
    let updates = HostUpdates(defaults: defaults)
    let more = [stage.map { "\"stage\":\"\($0)\"," }, reason.map { "\"reason\":\"\($0)\"," }].compactMap(\.self)
        .joined()
    let json = """
        {"platform":"mac","phase":"waiting","current":"1.0.0","target":"2.0.0",\(more)"stageAt":1000000}
        """
    let status = try JSONDecoder().decode(HostUpdate.self, from: Data(json.utf8))
    _ = await updates.refresh(PairedLife(origin: testURL("https://example.invalid"), generation: 1)) { _, _ in
        .status(status)
    }
    #expect(updates.waitingLine(at: Date(timeIntervalSince1970: 1000 + Double(minutes) * 60)) == line)
}

@Test func aBarNeedsAKnownTotal() {
    #expect(HostUpdate.Progress(completed: 5, unit: .bytes).fraction == nil)
    #expect(HostUpdate.Progress(completed: 1, unit: .steps).fraction == nil)
    #expect(HostUpdate.Progress(completed: 1, total: 4, unit: .steps).fraction == 0.25)
    #expect(HostUpdate.Progress(completed: 9, total: 4, unit: .bytes).fraction == 1)
}

@MainActor @Test func anInstallAcceptedOnTheComputerIsReadEveryFiveSeconds() async throws {
    let name = UUID().uuidString
    let defaults = try #require(UserDefaults(suiteName: name))
    defer { defaults.removePersistentDomain(forName: name) }
    let paired = PairedLife(origin: testURL("https://example.invalid"), clientID: "phone-1", generation: 1)
    let updates = HostUpdates(defaults: defaults)
    for phase in ["downloading", "waiting", "installing", "checking"] {
        #expect(await updates.refresh(paired) { _, _ in .status(try snapshot(phase)) } == 5, "\(phase)")
    }
    for phase in ["desktop", "current", "updated"] {
        #expect(await updates.refresh(paired) { _, _ in .status(try snapshot(phase)) } == 60, "\(phase)")
    }
}

private func hostUpdate(_ phase: String, current: String, _ more: String) throws -> HostUpdate {
    try JSONDecoder().decode(
        HostUpdate.self,
        from: Data(
            #"{"platform":"mac","phase":"\#(phase)","current":"\#(current)","target":"2.0.0",\#(more)}"#.utf8))
}

/// Life works, but the computer still watches the new version: read often, so a version put back shows at once.
@MainActor @Test func aVersionPutBackAfterUpdatedShows() async throws {
    let name = UUID().uuidString
    let defaults = try #require(UserDefaults(suiteName: name))
    defer { defaults.removePersistentDomain(forName: name) }
    let paired = PairedLife(origin: testURL("https://example.invalid"), clientID: "phone-1", generation: 1)
    let updates = HostUpdates(defaults: defaults)
    let serving = try hostUpdate("updated", current: "2.0.0", #""capabilities":[]"#)
    #expect(await updates.refresh(paired) { _, _ in .status(serving) } == 5)
    #expect(updates.isSettling)
    let back = try hostUpdate("rolledBack", current: "1.0.0", #""dataState":"restored""#)
    _ = await updates.refresh(paired) { _, _ in .status(back) }
    #expect(!updates.isSettling)
    #expect(updates.activeFailure?.copy.detail == "Life put version 1.0.0 back. Your data is safe.")
}

@MainActor @Test(arguments: ["still_running", "job_stuck", "watcher", "check_failed", "signature", "unpack"])
func aFailureLifeKnowsTheCauseOfIsNeverJustStopped(reason: String) async throws {
    let name = UUID().uuidString
    let defaults = try #require(UserDefaults(suiteName: name))
    defer { defaults.removePersistentDomain(forName: name) }
    let paired = PairedLife(origin: testURL("https://example.invalid"), clientID: "phone-1", generation: 1)
    let updates = HostUpdates(defaults: defaults)
    let failed = try hostUpdate("failed", current: "1.0.0", #""reason":"\#(reason)","dataState":"untouched""#)
    _ = await updates.refresh(paired) { _, _ in .status(failed) }
    let copy = try #require(updates.activeFailure?.copy)
    #expect(copy.headline != "The update stopped")
    #expect(copy.detail.hasSuffix("Nothing changed, and it still has Life 1.0.0."))
}

/// #5052: retrying a failed Windows update survives reading the same failure again until a new recoveryOfferId arrives;
/// skipping a failure hides both Retry and Skip while waiting for the computer to catch up.
@MainActor @Test func retryKeepsAttemptAcrossSameFailureAndSkipHidesRecoveryButtons() async throws {
    let name = UUID().uuidString
    let defaults = try #require(UserDefaults(suiteName: name))
    defer { defaults.removePersistentDomain(forName: name) }
    let paired = PairedLife(origin: testURL("https://example.invalid"), clientID: "phone-1", generation: 1)

    func failedStatus(recoveryOffer: String) throws -> HostUpdate {
        try JSONDecoder().decode(
            HostUpdate.self,
            from: Data(
                """
                {"platform":"windows","phase":"failed","current":"1.0.0","target":"2.0.0","recoveryOfferId":"\(recoveryOffer)","capabilities":["retry","skip","check"]}
                """.utf8))
    }

    // 1. Retry with receipt received: re-reading the same failure stays in progress; a new recoveryOfferId ends it.
    let updates = HostUpdates(defaults: defaults)
    let firstFailure = try failedStatus(recoveryOffer: UUID().uuidString.lowercased())
    _ = await updates.refresh(paired) { _, _ in .status(firstFailure) }
    #expect(updates.canRecover)
    await updates.choose(.retry, status: firstFailure, for: paired) { _, _ in .received }
    #expect(updates.isInProgress)

    _ = await updates.refresh(paired) { _, _ in .status(firstFailure) }
    #expect(updates.isInProgress, "same recoveryOfferId must not clear the retry attempt")

    let secondFailure = try failedStatus(recoveryOffer: UUID().uuidString.lowercased())
    _ = await updates.refresh(paired) { _, _ in .status(secondFailure) }
    #expect(!updates.isInProgress, "new recoveryOfferId ends the attempt")

    // 2. Retry with lost receipt (network error): re-reading the same failure still stays in progress.
    await updates.choose(.retry, status: secondFailure, for: paired) { _, _ in throw URLError(.networkConnectionLost) }
    #expect(updates.isInProgress)
    _ = await updates.refresh(paired) { _, _ in .status(secondFailure) }
    #expect(updates.isInProgress)

    let thirdFailure = try failedStatus(recoveryOffer: UUID().uuidString.lowercased())
    _ = await updates.refresh(paired) { _, _ in .status(thirdFailure) }
    #expect(!updates.isInProgress)

    // 3. Skip after a failure: sets later from recoveryOffer and hides both Retry and Skip.
    await updates.choose(.skip, status: thirdFailure, for: paired) { _, _ in .received }
    #expect(updates.isPuttingOff)
    #expect(!updates.canRecover)
    _ = await updates.refresh(paired) { _, _ in .status(thirdFailure) }
    #expect(updates.isPuttingOff)
    #expect(!updates.canRecover)
}

@MainActor @Test func updatingComputerStateCancelAndOfferCleared() async throws {
    let name = UUID().uuidString
    let defaults = try #require(UserDefaults(suiteName: name))
    defer { defaults.removePersistentDomain(forName: name) }
    let paired = PairedLife(origin: testURL("https://example.invalid"), clientID: "phone-1", generation: 1)
    let updates = HostUpdates(defaults: defaults)
    var cleared = 0
    updates.onOfferCleared = { cleared += 1 }

    // Before first load, coordination resolves to checking (never flashes up-to-date).
    #expect(UpdateCoordination.resolve(phone: nil, hostStatus: nil, hasComputerUpdate: false) == .checking)
    #expect(!updates.hasLoaded)

    let attemptId = UUID().uuidString.lowercased()
    let waiting = try JSONDecoder().decode(
        HostUpdate.self,
        from: Data(
            """
            {"platform":"windows","phase":"waiting","current":"1.1.0","target":"1.2.0","attemptId":"\(attemptId)","reason":"nightly","stageAt":1700000000000,"startedAt":1699999900000,"capabilities":["check","cancel"]}
            """.utf8))
    let t0 = Date(timeIntervalSince1970: 1_700_000_000)
    _ = await updates.refresh(paired, at: t0) { _, _ in .status(waiting) }
    #expect(updates.hasLoaded)
    #expect(updates.deviceLabel == "computer")
    #expect(updates.isUpdatingComputer(at: t0))
    #expect(updates.canCancel)
    #expect(cleared >= 1)

    // Cancel sends { action: "cancel", attemptId } and clears attempt.
    var sentCancel = false
    await updates.choose(.cancel, status: waiting, for: paired) { _, decision in
        if decision != nil { sentCancel = true }
        return .received
    }
    #expect(sentCancel)

    // 10-minute silence clears isUpdatingComputer so the fallback alarm/help can appear.
    _ = await updates.refresh(paired, at: t0) { _, _ in throw URLError(.cannotConnectToHost) }
    #expect(updates.silentFor == 0)
    #expect(updates.isUpdatingComputer)
    #expect(!updates.isSilentThreeMinutes())
    #expect(!updates.isSilentTenMinutes())

    _ = await updates.refresh(paired, at: t0.addingTimeInterval(200)) { _, _ in throw URLError(.cannotConnectToHost) }
    #expect(updates.silentFor == 200)
    #expect(updates.isUpdatingComputer)
    #expect(updates.isSilentThreeMinutes())
    #expect(!updates.isSilentTenMinutes())

    _ = await updates.refresh(paired, at: t0.addingTimeInterval(605)) { _, _ in throw URLError(.cannotConnectToHost) }
    #expect(updates.silentFor == 605)
    #expect(!updates.isUpdatingComputer)
    #expect(!updates.isSilentThreeMinutes())
    #expect(updates.isSilentTenMinutes())

    // Reply clears silentFor.
    _ = await updates.refresh(paired, at: t0.addingTimeInterval(610)) { _, _ in .status(waiting) }
    #expect(updates.silentFor == nil)
}

@MainActor @Test func threadRowStateHandlesReadyRunningSettledHistoricalSkippedAndSuperseded() async throws {
    let name = UUID().uuidString
    let defaults = try #require(UserDefaults(suiteName: name))
    defer { defaults.removePersistentDomain(forName: name) }
    let paired = PairedLife(origin: testURL("https://example.invalid"), clientID: "phone-1", generation: 1)
    let updates = HostUpdates(defaults: defaults)

    // Before first load (and on disconnected cold launch): hidden until a verified offer is loaded.
    #expect(updates.threadRowState(for: "1.2.0") == .hidden)
    _ = await updates.refresh(paired) { _, _ in throw URLError(.notConnectedToInternet) }
    #expect(updates.threadRowState(for: "1.2.0") == .hidden)

    func decode(_ json: String) throws -> HostUpdate {
        try JSONDecoder().decode(HostUpdate.self, from: Data(json.utf8))
    }
    let offerId = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee"

    // Available offer for 1.2.0.
    let offer12 = try decode(
        """
        {"platform":"mac","phase":"available","current":"1.1.0","target":"1.2.0","offerId":"\(offerId)"}
        """)
    _ = await updates.refresh(paired) { _, _ in .status(offer12) }
    #expect(updates.threadRowState(for: "1.2.0") == .ready(canStart: true))
    #expect(updates.threadRowState(for: "1.0.0") == .hidden)

    // Deferred / Later hides the row.
    let deferred12 = try decode(
        """
        {"platform":"mac","phase":"available","current":"1.1.0","target":"1.2.0","offerId":"\(offerId)","deferred":true}
        """)
    _ = await updates.refresh(paired) { _, _ in .status(deferred12) }
    #expect(updates.threadRowState(for: "1.2.0") == .hidden)

    // Running for 1.2.0 shows running only for 1.2.0, hidden for historical 1.1.5.
    let downloading12 = try decode(
        """
        {"platform":"mac","phase":"downloading","current":"1.1.0","target":"1.2.0"}
        """)
    _ = await updates.refresh(paired) { _, _ in .status(downloading12) }
    #expect(updates.threadRowState(for: "1.2.0") == .running)
    #expect(updates.threadRowState(for: "1.1.5") == .hidden)

    // Updated to 1.3.0: settles 1.3.0 only; historical 1.2.0 is hidden (never falsely settled).
    let updated13 = try decode(
        """
        {"platform":"mac","phase":"updated","current":"1.3.0"}
        """)
    _ = await updates.refresh(paired) { _, _ in .status(updated13) }
    #expect(updates.threadRowState(for: "1.3.0") == .settled)
    #expect(updates.threadRowState(for: "1.2.0") == .hidden)

    // Skipped (host back to current 1.1.0 without offer): 1.2.0 is hidden.
    let current11 = try decode(
        """
        {"platform":"mac","phase":"current","current":"1.1.0"}
        """)
    _ = await updates.refresh(paired) { _, _ in .status(current11) }
    #expect(updates.threadRowState(for: "1.2.0") == .hidden)

    // Superseded by 1.3.0 offer: 1.2.0 is hidden, 1.3.0 is ready.
    let offer13 = try decode(
        """
        {"platform":"mac","phase":"available","current":"1.1.0","target":"1.3.0","offerId":"\(offerId)"}
        """)
    _ = await updates.refresh(paired) { _, _ in .status(offer13) }
    #expect(updates.threadRowState(for: "1.2.0") == .hidden)
    #expect(updates.threadRowState(for: "1.3.0") == .ready(canStart: true))
}

/// Regression #10: `current == target` never claims `.settled` during checking, manual, or failed states.
@MainActor @Test func threadRowStateNeverClaimsFalseSuccessDuringValidationOrFailure() async throws {
    let name = UUID().uuidString
    let defaults = try #require(UserDefaults(suiteName: name))
    defer { defaults.removePersistentDomain(forName: name) }
    let paired = PairedLife(origin: testURL("https://example.invalid"), clientID: "phone-1", generation: 1)
    let updates = HostUpdates(defaults: defaults)
    func decode(_ json: String) throws -> HostUpdate {
        try JSONDecoder().decode(HostUpdate.self, from: Data(json.utf8))
    }

    let checking = try decode(
        """
        {"platform":"mac","phase":"checking","current":"2.0.0","target":"2.0.0","stage":"migrating"}
        """)
    _ = await updates.refresh(paired) { _, _ in .status(checking) }
    #expect(updates.threadRowState(for: "2.0.0") == .running)

    let manual = try decode(
        """
        {"platform":"mac","phase":"manual","current":"2.0.0","target":"2.0.0"}
        """)
    _ = await updates.refresh(paired) { _, _ in .status(manual) }
    #expect(updates.threadRowState(for: "2.0.0") == .failed(canRetry: false))

    let manualNoTarget = try decode(
        """
        {"platform":"mac","phase":"manual","current":"2.0.0"}
        """)
    _ = await updates.refresh(paired) { _, _ in .status(manualNoTarget) }
    #expect(updates.threadRowState(for: "2.0.0") == .hidden)

    let recovery = "11111111-2222-4333-8444-555555555555"
    let failedRetryable = try decode(
        """
        {"platform":"mac","phase":"failed","current":"2.0.0","target":"2.0.0","recoveryOfferId":"\(recovery)","capabilities":["retry","skip","check"]}
        """)
    _ = await updates.refresh(paired) { _, _ in .status(failedRetryable) }
    #expect(updates.threadRowState(for: "2.0.0") == .failed(canRetry: true))

    let verified = try decode(
        """
        {"platform":"mac","phase":"updated","current":"2.0.0","dataState":"verified"}
        """)
    _ = await updates.refresh(paired) { _, _ in .status(verified) }
    #expect(updates.threadRowState(for: "2.0.0") == .settled)
}

/// Regression #11: out-of-order concurrent reads discard older responses (`readSeq`).
@MainActor @Test func outOfOrderConcurrentReadsNeverOverwriteNewerFailure() async throws {
    let name = UUID().uuidString
    let defaults = try #require(UserDefaults(suiteName: name))
    defer { defaults.removePersistentDomain(forName: name) }
    let paired = PairedLife(origin: testURL("https://example.invalid"), clientID: "phone-1", generation: 1)
    let updates = HostUpdates(defaults: defaults)

    let waiting = try JSONDecoder().decode(
        HostUpdate.self,
        from: Data(
            """
            {"platform":"mac","phase":"waiting","current":"1.3.0","target":"1.4.0","attemptId":"11111111-2222-4333-8444-555555555555"}
            """.utf8))
    let failed = try JSONDecoder().decode(
        HostUpdate.self,
        from: Data(
            """
            {"platform":"mac","phase":"failed","current":"1.3.0","target":"1.4.0","attemptId":"11111111-2222-4333-8444-555555555555","reason":"busy_timeout","dataState":"untouched"}
            """.utf8))

    actor Gate {
        private var waiter: CheckedContinuation<HostUpdate.Response, Never>?
        private var enteredWaiter: CheckedContinuation<Void, Never>?
        private var hasEntered = false
        private var bufferedResponse: HostUpdate.Response?

        func wait() async -> HostUpdate.Response {
            hasEntered = true
            enteredWaiter?.resume()
            enteredWaiter = nil
            if let buffered = bufferedResponse {
                bufferedResponse = nil
                return buffered
            }
            return await withCheckedContinuation { waiter = $0 }
        }

        func waitUntilEntered() async {
            if hasEntered { return }
            await withCheckedContinuation { enteredWaiter = $0 }
        }

        func release(_ response: HostUpdate.Response) {
            if let waiter {
                self.waiter = nil
                waiter.resume(returning: response)
            } else {
                bufferedResponse = response
            }
        }
    }
    let gate = Gate()
    let firstTask = Task {
        _ = await updates.refresh(paired) { _, _ in
            await gate.wait()
        }
    }
    await gate.waitUntilEntered()

    _ = await updates.refresh(paired) { _, _ in .status(failed) }
    #expect(updates.status?.phase == .failed)
    #expect(updates.unseenFailureKey == "11111111-2222-4333-8444-555555555555")

    await gate.release(.status(waiting))
    await firstTask.value

    #expect(updates.status?.phase == .failed, "older waiting response must be discarded")
    #expect(updates.unseenFailureKey == "11111111-2222-4333-8444-555555555555")
}

/// Regression #12: retry confirmation uses `answeredFailureId` precedence (never `OR`) and expires at 30s.
@MainActor @Test func retryConfirmationUsesAttemptIdentityPrecedence() async throws {
    let name = UUID().uuidString
    let defaults = try #require(UserDefaults(suiteName: name))
    defer { defaults.removePersistentDomain(forName: name) }
    let paired = PairedLife(origin: testURL("https://example.invalid"), clientID: "phone-1", generation: 1)
    let updates = HostUpdates(defaults: defaults)

    func failure(attemptId: String, recoveryOffer: String) throws -> HostUpdate {
        try JSONDecoder().decode(
            HostUpdate.self,
            from: Data(
                """
                {"platform":"mac","phase":"failed","current":"1.3.0","target":"1.4.0","attemptId":"\(attemptId)","recoveryOfferId":"\(recoveryOffer)","capabilities":["retry","skip","check"],"dataState":"untouched"}
                """.utf8))
    }

    let attemptA = "11111111-2222-4333-8444-555555555555"
    let attemptB = "22222222-2222-4333-8444-555555555555"
    let rec1 = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee"
    let rec2 = "bbbbbbbb-bbbb-4ccc-8ddd-eeeeeeeeeeee"
    let t0 = Date(timeIntervalSince1970: 1_700_000_000)

    // (a) Same attemptId + rotated recoveryOfferId keeps waiting inside the 30s confirmation window.
    let f1 = try failure(attemptId: attemptA, recoveryOffer: rec1)
    _ = await updates.refresh(paired, at: t0) { _, _ in .status(f1) }
    await updates.choose(.retry, status: f1, for: paired, at: t0) { _, _ in .received }
    #expect(updates.isInProgress)
    #expect(!updates.needsRecoveryAttention)
    #expect(updates.threadRowState(for: "1.4.0") == .running)

    let f1Rotated = try failure(attemptId: attemptA, recoveryOffer: rec2)
    _ = await updates.refresh(paired, at: t0.addingTimeInterval(29)) { _, _ in .status(f1Rotated) }
    #expect(updates.isInProgress, "same attemptId inside 30s window must keep waiting")
    #expect(!updates.needsRecoveryAttention)

    // (b) At 30s, answered-failure suppression ends and recovery surfaces again.
    _ = await updates.refresh(paired, at: t0.addingTimeInterval(30)) { _, _ in .status(f1Rotated) }
    #expect(!updates.isInProgress, "answered-failure suppression must end at 30s")
    #expect(updates.needsRecoveryAttention)
    #expect(updates.canRecover)
    #expect(updates.threadRowState(for: "1.4.0") == .failed(canRetry: true))

    // (c) Different attemptId + UNCHANGED recoveryOfferId immediately ends retry inside 30s.
    await updates.choose(.retry, status: f1Rotated, for: paired, at: t0.addingTimeInterval(31)) { _, _ in .received }
    let f2SameOffer = try failure(attemptId: attemptB, recoveryOffer: rec2)
    _ = await updates.refresh(paired, at: t0.addingTimeInterval(35)) { _, _ in .status(f2SameOffer) }
    #expect(!updates.isInProgress, "different attemptId must end retry even if recoveryOfferId is unchanged")
    #expect(updates.needsRecoveryAttention)
    #expect(updates.unseenFailureKey == attemptB)
    #expect(updates.threadRowState(for: "1.4.0") == .failed(canRetry: true))

    // (d) Genuine running evidence survives past the 30s confirmation window.
    await updates.choose(.retry, status: f2SameOffer, for: paired, at: t0.addingTimeInterval(40)) { _, _ in .received }
    let downloading = try JSONDecoder().decode(
        HostUpdate.self,
        from: Data(
            """
            {"platform":"mac","phase":"downloading","current":"1.3.0","target":"1.4.0","attemptId":"33333333-2222-4333-8444-555555555555"}
            """.utf8))
    _ = await updates.refresh(paired, at: t0.addingTimeInterval(50)) { _, _ in .status(downloading) }
    _ = await updates.refresh(paired, at: t0.addingTimeInterval(100)) { _, _ in .status(downloading) }
    #expect(updates.isInProgress)
    #expect(!updates.needsRecoveryAttention)
}

/// Regression #14: cold re-entry after host restart & rotated recoveryOfferId preserves identity and silence clock.
@MainActor @Test func coldReentryPreservesFailureAcknowledgementAndSilenceAcrossRelaunch() async throws {
    let name = UUID().uuidString
    let defaults = try #require(UserDefaults(suiteName: name))
    defer { defaults.removePersistentDomain(forName: name) }
    let paired = PairedLife(origin: testURL("https://example.invalid"), clientID: "phone-1", generation: 1)

    let attemptA = "11111111-2222-4333-8444-555555555555"
    let rec1 = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee"
    let rec2 = "bbbbbbbb-bbbb-4ccc-8ddd-eeeeeeeeeeee"

    func failedStatus(recovery: String) throws -> HostUpdate {
        try JSONDecoder().decode(
            HostUpdate.self,
            from: Data(
                """
                {"platform":"mac","phase":"failed","current":"1.3.0","target":"1.4.0","attemptId":"\(attemptA)","recoveryOfferId":"\(recovery)","capabilities":["retry","check"],"dataState":"untouched"}
                """.utf8))
    }

    // Host failed while phone locked, restarted with rotated recoveryOfferId; phone reopens and sees unseen failure.
    let failedRec1 = try failedStatus(recovery: rec1)
    let failedRec2 = try failedStatus(recovery: rec2)
    let first = HostUpdates(defaults: defaults)
    _ = await first.refresh(paired) { _, _ in .status(failedRec1) }
    #expect(first.unseenFailureKey == attemptA)
    first.markFailureSeen(attemptA)
    #expect(first.unseenFailureKey == nil)

    // Phone relaunches and host rotated recoveryOfferId again for the same attemptId -> stays acknowledged.
    let reopened = HostUpdates(defaults: defaults)
    _ = await reopened.refresh(paired) { _, _ in .status(failedRec2) }
    #expect(reopened.unseenFailureKey == nil)

    // Silence timestamp persists across relaunch.
    let t0 = Date(timeIntervalSince1970: 1_700_000_000)
    _ = await reopened.refresh(paired, at: t0) { _, _ in throw URLError(.cannotConnectToHost) }
    let relaunchedOffline = HostUpdates(defaults: defaults)
    _ = await relaunchedOffline.refresh(paired, at: t0.addingTimeInterval(200)) { _, _ in
        throw URLError(.cannotConnectToHost)
    }
    #expect(relaunchedOffline.silentFor == 200)
}

/// Regression #15 & #20: `lastFailure` surfaces without action authority, exact-key acknowledgement never hides a
/// newer failure, stale completed capsule clears on failure, and rollback wording is accurate with zero em-dashes.
@MainActor @Test func supersededLastFailureExactKeyAcknowledgementAndRollbackWording() async throws {
    let name = UUID().uuidString
    let defaults = try #require(UserDefaults(suiteName: name))
    defer { defaults.removePersistentDomain(forName: name) }
    let paired = PairedLife(origin: testURL("https://example.invalid"), clientID: "phone-1", generation: 1)
    let updates = HostUpdates(defaults: defaults)

    let attemptA = "11111111-2222-4333-8444-555555555555"
    let attemptB = "22222222-2222-4333-8444-555555555555"
    let offerId = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee"

    // Superseded failure carried via `lastFailure` on a fresh `available` offer.
    let withLastFailure = try JSONDecoder().decode(
        HostUpdate.self,
        from: Data(
            """
            {"platform":"mac","phase":"available","current":"1.3.0","target":"1.5.0","offerId":"\(offerId)",
            "lastFailure":{"attemptId":"\(attemptA)","phase":"failed","target":"1.4.0","reason":"busy_timeout","dataState":"untouched","at":1700000000000}}
            """.utf8))
    _ = await updates.refresh(paired) { _, _ in .status(withLastFailure) }
    #expect(updates.unseenFailureKey == attemptA)
    #expect(updates.activeFailure?.isLive == false)
    #expect(!updates.canRecover, "lastFailure must carry zero action authority")
    #expect(updates.canChoose, "live offer remains actionable")

    // Rollback copy says "Life put version <current> back. Your data is safe." and never "Nothing changed" or em-dashes.
    let rolledBack = try JSONDecoder().decode(
        HostUpdate.self,
        from: Data(
            """
            {"platform":"mac","phase":"rolledBack","current":"1.3.0","target":"1.4.0","attemptId":"\(attemptB)","dataState":"restored"}
            """.utf8))
    _ = await updates.refresh(paired) { _, _ in .status(rolledBack) }
    let copy = try #require(updates.activeFailure?.copy)
    #expect(copy.headline == "The update didn’t work")
    #expect(copy.detail == "Life put version 1.3.0 back. Your data is safe.")
    #expect(!copy.detail.contains("Nothing changed"))
    #expect(!copy.headline.contains("—") && !copy.detail.contains("—"))
    #expect(!copy.headline.contains("–") && !copy.detail.contains("–"))

    // Acknowledging an older failure key NEVER hides the newer active failure.
    updates.markFailureSeen(attemptA)
    #expect(updates.unseenFailureKey == attemptB)
    updates.markFailureSeen(attemptB)
    #expect(updates.unseenFailureKey == nil)

    // 10-minute expiry clears expired attempt on non-running `.current` / `.desktop` too.
    let offer = try snapshot("available")
    let t0 = Date(timeIntervalSince1970: 1_700_000_000)
    _ = await updates.refresh(paired, at: t0) { _, _ in .status(offer) }
    await updates.choose(.update, status: offer, for: paired, at: t0) { _, _ in .received }
    #expect(updates.isInProgress)
    _ = await updates.refresh(paired, at: t0.addingTimeInterval(605)) { _, _ in .status(try snapshot("current")) }
    #expect(!updates.isInProgress)

    // Pending attempt + disconnect + failure + superseding newer offer + reconnect within 10m clears pending attempt,
    // surfaces `lastFailure`, and makes the newer offer actionable immediately.
    let offer14 = try JSONDecoder().decode(
        HostUpdate.self,
        from: Data(
            """
            {"platform":"mac","phase":"available","current":"1.3.0","target":"1.4.0","offerId":"\(offerId)"}
            """.utf8))
    let attemptC = "33333333-2222-4333-8444-555555555555"
    _ = await updates.refresh(paired, at: t0) { _, _ in .status(offer14) }
    await updates.choose(.update, status: offer14, for: paired, at: t0) { _, _ in .received }
    #expect(updates.isInProgress)
    _ = await updates.refresh(paired, at: t0.addingTimeInterval(30)) { _, _ in throw URLError(.cannotConnectToHost) }
    #expect(updates.isInProgress)
    let superseded15 = try JSONDecoder().decode(
        HostUpdate.self,
        from: Data(
            """
            {"platform":"mac","phase":"available","current":"1.3.0","target":"1.5.0","offerId":"cccccccc-bbbb-4ccc-8ddd-eeeeeeeeeeee",
            "lastFailure":{"attemptId":"\(attemptC)","phase":"failed","target":"1.4.0","reason":"busy_timeout","dataState":"untouched","at":1700000060000}}
            """.utf8))
    _ = await updates.refresh(paired, at: t0.addingTimeInterval(120)) { _, _ in .status(superseded15) }
    #expect(!updates.isInProgress, "matching lastFailure must clear pending attempt on reconnect")
    #expect(updates.unseenFailureKey == attemptC)
    #expect(updates.canChoose, "superseding 1.5.0 offer must become immediately actionable")

    // Visibility-gated acknowledgement key: nil when backgrounded, covered, or checking; non-nil when visibly rendered.
    #expect(updates.displayedFailureKey(hasNetwork: true, isActiveScene: false, isInFront: true) == nil)
    #expect(updates.displayedFailureKey(hasNetwork: true, isActiveScene: true, isInFront: false) == nil)
    #expect(updates.displayedFailureKey(hasNetwork: true, isActiveScene: true, isInFront: true) == attemptC)
}
