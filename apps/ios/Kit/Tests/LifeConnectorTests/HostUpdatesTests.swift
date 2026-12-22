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

@MainActor @Test func deferredOfferInSettingsAndVerifiedRollback() async throws {
    let name = UUID().uuidString
    let defaults = try #require(UserDefaults(suiteName: name))
    defer { defaults.removePersistentDomain(forName: name) }
    let paired = PairedLife(origin: testURL("https://example.invalid"), generation: 1)
    let updates = HostUpdates(defaults: defaults)
    let offer = try snapshot("available")
    _ = await updates.refresh(paired) { _, _ in .status(offer) }
    await updates.choose(.later, status: offer, for: paired) { _, _ in .received }
    #expect(!updates.showsInInbox)
    let quiet = try snapshot("available", deferred: true)
    _ = await updates.refresh(paired) { _, _ in .status(quiet) }
    #expect(!updates.showsInInbox && updates.canChoose)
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
    #expect(!updates.showsInInbox && !updates.canChoose)
    let offer = try snapshot("available")
    _ = await updates.refresh(paired) { _, _ in .status(offer) }
    await updates.choose(.update, status: offer, for: paired) { _, _ in throw URLError(.timedOut) }
    _ = await updates.refresh(paired, at: Date().addingTimeInterval(601)) { _, decision in
        #expect(decision == nil)
        return .status(offer)
    }
    #expect(updates.canChoose && updates.expected == nil)
    await updates.choose(.update, status: offer, for: paired) { _, _ in .received }
    for first in [true, false] {
        _ = await updates.refresh(paired) { _, _ in .status(try snapshot("updated", "2.0.0")) }
        #expect(updates.showsInInbox == first)
    }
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
    #expect(updates.showsInInbox && !updates.showsComputerInInbox)
    _ = await updates.refresh(paired) { _, _ in .status(try snapshot("available"), check) }
    #expect(updates.canChoose && updates.phone?.advice == .updatePhone)
    _ = await updates.refresh(paired) { _, _ in throw URLError(.timedOut) }
    #expect(updates.phone == nil)
    updates.reset()
    #expect(!updates.showsInInbox)
}

@MainActor @Test func inboxBadgeFollowsSingleBadgeDisciplineAndZeroDuringProgress() async throws {
    let paired = PairedLife(origin: testURL("https://example.invalid"), generation: 1)
    let updates = HostUpdates()
    let newer = PhoneVersionFit(range: "1-1", pilot: "20260102.1200", installed: "20260101.1200")
    let computer = PhoneVersionFit(range: "1-1", pilot: nil, installed: nil, supported: 2...2)
    let phone = PhoneVersionFit(range: "2-2", pilot: nil, installed: nil)
    let offer = try snapshot("available")
    _ = await updates.refresh(paired) { _, _ in .status(offer) }
    #expect(updates.inboxWaitingCount == 1)
    _ = await updates.refresh(paired) { _, _ in .status(offer, computer) }
    #expect(updates.inboxWaitingCount == 1)
    // Even when BOTH computer and phone need updates, Inbox shows a single badge (1, never 2).
    for check in [newer, phone] {
        _ = await updates.refresh(paired) { _, _ in .inactive(check) }
        #expect(updates.inboxWaitingCount == 1)
        _ = await updates.refresh(paired) { _, _ in .status(offer, check) }
        #expect(updates.inboxWaitingCount == 1)
        _ = await updates.refresh(paired) { _, _ in .status(try snapshot("available", deferred: true), check) }
        #expect(updates.inboxWaitingCount == 1)
    }
    // Zero badges during active progress (downloading, installing, checking).
    for active in ["downloading", "waiting", "installing", "checking"] {
        _ = await updates.refresh(paired) { _, _ in .status(try snapshot(active)) }
        #expect(updates.inboxWaitingCount == 0)
    }
    // Genuine recovery attention raises 1 badge.
    _ = await updates.refresh(paired) { _, _ in .status(try snapshot("rolledBack")) }
    #expect(updates.inboxWaitingCount == 1)
    _ = await updates.refresh(paired) { _, _ in throw URLError(.timedOut) }
    #expect(updates.inboxWaitingCount == 0)
    _ = await updates.refresh(paired) { _, _ in .inactive(computer) }
    #expect(updates.inboxWaitingCount == 1)
    updates.reset()
    #expect(updates.inboxWaitingCount == 0)
}

@Test func twoDeviceOrderingRespectsAuthenticatedProtocolRangesAndSafeComputerFirstFallback() throws {
    let newerPhone = PhoneVersionFit(
        range: "1-1", pilot: "20261222.1200", installed: "20261221.1200", supported: 1...1)
    func hostWith(targetProto: String?, phoneProto: String?) throws -> HostUpdate {
        let tp = targetProto.map { "\"targetProtocolRange\":\"\($0)\"," } ?? ""
        let pp = phoneProto.map { "\"targetPhoneProtocolRange\":\"\($0)\"," } ?? ""
        let json = """
            {"platform":"mac","phase":"available","current":"0.14.0","target":"0.15.0",
            \(tp)\(pp)
            "offerId":"aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee"}
            """
        return try JSONDecoder().decode(HostUpdate.self, from: Data(json.utf8))
    }

    // Compatible target (1-2 overlaps installed 1-1): computer first.
    #expect(
        UpdateCoordination.resolve(
            phone: newerPhone,
            hostStatus: try hostWith(targetProto: "1-2", phoneProto: "1-2"),
            hasComputerUpdate: true
        ) == .computerFirst(thenPhone: true, reconnectNote: false)
    )
    // Target requires newer phone (2-2) AND authenticated targetPhoneProtocolRange overlaps running host (1-2 overlaps 1-1): iPhone first!
    #expect(
        UpdateCoordination.resolve(
            phone: newerPhone,
            hostStatus: try hostWith(targetProto: "2-2", phoneProto: "1-2"),
            hasComputerUpdate: true
        ) == .phoneFirst
    )
    // Target requires newer phone (2-2) WITHOUT targetPhoneProtocolRange (or non-overlapping 2-2): SAFE computer-first fallback!
    #expect(
        UpdateCoordination.resolve(
            phone: newerPhone,
            hostStatus: try hostWith(targetProto: "2-2", phoneProto: nil),
            hasComputerUpdate: true
        ) == .computerFirst(thenPhone: true, reconnectNote: true)
    )
    #expect(
        UpdateCoordination.resolve(
            phone: newerPhone,
            hostStatus: try hostWith(targetProto: "2-2", phoneProto: "2-2"),
            hasComputerUpdate: true
        ) == .computerFirst(thenPhone: true, reconnectNote: true)
    )
    // Unknown targetProtocolRange (older host): safe computer-first fallback.
    #expect(
        UpdateCoordination.resolve(
            phone: newerPhone,
            hostStatus: try hostWith(targetProto: nil, phoneProto: nil),
            hasComputerUpdate: true
        ) == .computerFirst(thenPhone: true, reconnectNote: false)
    )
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

    // 2. Current phone <-> future richer host: all 13 additive refinements + unknown future keys/stages decode cleanly.
    let futureJson = """
        {"platform":"mac","phase":"checking","current":"0.15.0","target":"0.16.0",
        "attemptId":"aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
        "stage":"futureCustomStage","stageAt":1797948000100,"startedAt":1797948000000,
        "progress":{"completed":2,"total":5,"unit":"steps"},
        "reason":"futureReason","requiredBytes":2048000000,"dataState":"futureDataState",
        "lastCheckedAt":1797948000200,"capabilities":["check","retry","skip","futureCap"],
        "targetProtocolRange":"1-3","targetPhoneProtocolRange":"1-3",
        "brandNewFutureKey":{"nested":true}}
        """
    let decoded = try JSONDecoder().decode(HostUpdate.self, from: Data(futureJson.utf8))
    #expect(decoded.phase == .checking)
    #expect(decoded.stage == "futureCustomStage")
    #expect(decoded.progress?.completed == 2)
    #expect(decoded.progress?.total == 5)
    #expect(decoded.supports("check"))
    #expect(decoded.targetProtocolRange == "1-3")
    #expect(decoded.targetPhoneProtocolRange == "1-3")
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
