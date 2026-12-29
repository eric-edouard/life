import Foundation
import Incidents
import ServerAPI
import Testing
import Wire

@Test func pendantReportsKeepRecordingAndBatteryEvidenceSeparate() throws {
    let now = Date(timeIntervalSince1970: 1_800_000_000)
    func facts(
        _ state: String, connection: String = "ready", age: Double = 0, observationAge: Double? = nil,
        charging: String = "unverified"
    )
        throws -> ReportedPendant.Facts
    {
        let json = """
            {"connection":"\(connection)","recording":"\(state)","recordingKnownAt":"\(now.addingTimeInterval(-(observationAge ?? age)).formatted(.wire))",
             "batteryPercent":12,"charging":"\(charging)","knownAt":"\(now.addingTimeInterval(-age).formatted(.wire))"}
            """
        return try JSONDecoder.wire.decode(ReportedPendant.self, from: Data(json.utf8)).facts(at: now)
    }

    let fresh = try facts("recording", age: 60)
    #expect(fresh.isRecording == true)
    #expect(fresh.isLow)
    #expect(try !facts("recording", charging: "charging").isLow)
    let repeated = try facts("recording", age: 60, observationAge: 7 * 3600)
    #expect(repeated.isRecording == true)
    #expect(repeated.at == now.addingTimeInterval(-7 * 3600))
    #expect(repeated.isBatteryCurrent)
    let typical = try facts("recording", age: 78 * 60, charging: "charging")
    #expect(typical.isRecording == true)
    #expect(typical.battery == 12)
    #expect(typical.batteryAt == now.addingTimeInterval(-78 * 60))
    #expect(!typical.isBatteryCurrent)
    #expect(typical.charge == .unknown)
    #expect(!typical.isLow)
    #expect(try facts("recording", age: 359, charging: "charging").charge == .charging)
    #expect(try !facts("recording", age: 361).isLow)
    let limit = ReportedPendant.overdueAfter
    #expect(try facts("recording", age: limit - 1).isRecording == true)
    let stale = try facts("recording", age: limit + 1)
    #expect(stale.isRecording == nil)
    #expect(stale.lastRecording == true)
    #expect(stale.at == now.addingTimeInterval(-limit - 1))
    #expect(!stale.isBatteryCurrent)
    let away = try facts("recording", connection: "disconnected")
    #expect(away.isRecording == nil)
    #expect(!away.isLow)
    #expect(away.battery == nil)
    #expect(try facts("paused").isRecording == false)
    #expect(try facts("not_recording", age: 78 * 60).isRecording == false)
    for state in ["unknown", "listening", "pause_requested", "failed"] {
        #expect(try facts(state).lastRecording == nil)
    }
}

@Test(arguments: [200, 403, 502])
func pendantReportNeverTreatsMissingEvidenceAsStopped(status: Int) async throws {
    let host = newHost()
    let session = Stub.session(host: host) { request in
        #expect(request.url.path == "/voice/status/live")
        #expect(request.method == "GET")
        #expect(request.url.query == nil)
        return .json(#"{"pendant":null}"#, status: status)
    }
    let url = try #require(URL(string: "https://\(host)/voice"))
    let client = ServerClient(server: { url }, session: session, token: { "test" })
    let report = try? await client.reportedPendant()
    #expect(report == nil)
}

@Test func pendantWordsNeedNoSpeakerMatch() throws {
    let json = """
        {"passages":[{"jobId":"a","startAt":"2026-10-14T10:00:00.000Z","voices":"done","turns":[
        {"turnIndex":0,"text":"Hello","speaker":{"state":"named","voice":"v","name":null,"isOwner":true}}]}],
        "wordless":{"blockedBy":null,"gatheringSeconds":0,"gaveUpSeconds":0,"queuedSeconds":0,"waitingSince":null,"writingSeconds":0}}
        """
    let latest = try JSONDecoder.wire.decode(LatestTurns.self, from: Data(json.utf8))
    let turn = try #require(latest.passages.first?.turns.first)
    #expect(turn.speaker.match == nil)
    #expect(turn.text == "Hello")
    var pending = latest
    pending.wordless.queuedSeconds = 42
    pending.passages[0].voices = .identifying
    let retained = try #require(pending.withoutProgress)
    #expect(retained.wordless.seconds == 0)
    #expect(retained.passages.first?.voices == .unknown)
    #expect(retained.passages.first?.turns.first == turn)
}

@Test func pendantReportDecodesAndroidWithoutLastKnownOrTheRestOfLiveStatus() async throws {
    let host = newHost()
    let session = Stub.session(host: host) { _ in
        .json(
            """
            {"pendant":{"connection":"ready","recording":"recording","recordingKnownAt":"2026-10-14T10:00:00.000Z",
            "batteryPercent":null,"charging":null,"knownAt":"2026-10-14T10:00:00.000Z"}}
            """)
    }
    let url = try #require(URL(string: "https://\(host)/voice"))
    let client = ServerClient(server: { url }, session: session, token: { "test" })
    let report = try await client.reportedPendant()
    // Android sends state alone, so the host projects observedAt into both timestamps.
    let facts = try #require(report).facts(at: Date("2026-10-14T11:18:00Z", strategy: .iso8601))
    #expect(facts.isRecording == true)
    #expect(facts.battery == nil)
    #expect(!facts.isLow)
}

@Test func pendantReportSurvivesFailureButAgesAndClearsOnNull() async throws {
    let now = try Date("2026-10-14T10:00:00Z", strategy: .iso8601)
    func client(_ status: Int, _ body: String) throws -> ServerClient {
        let host = newHost()
        let session = Stub.session(host: host) { _ in .json(body, status: status) }
        let url = try #require(URL(string: "https://\(host)/voice"))
        return ServerClient(server: { url }, session: session, token: { "test" })
    }
    let live = try client(
        200,
        """
        {"pendant":{"connection":"ready","recording":"recording","recordingKnownAt":"2026-10-14T10:00:00Z",
        "batteryPercent":12,"charging":null,"knownAt":"2026-10-14T10:00:00Z"}}
        """)
    let report = await PendantReports().refreshed(from: live)
    #expect(report.facts(at: now)?.isRecording == true)
    let unavailable = try client(502, "{}")
    let held = await report.refreshed(from: unavailable)
    #expect(held.facts(at: now)?.isLow == true)
    #expect(held.facts(at: now)?.isRecording == true)
    let stale = try #require(held.facts(at: now.addingTimeInterval(ReportedPendant.overdueAfter + 1)))
    #expect(stale.isRecording == nil)
    #expect(stale.lastRecording == true)
    #expect(stale.at == now)
    #expect(!stale.isBatteryCurrent)
    let offline = await held.refreshed(from: unavailable)
    #expect(offline.isHostAway)
    #expect(offline.facts(at: now)?.isRecording == nil)
    #expect(offline.facts(at: now)?.lastRecording == true)
    let back = await offline.refreshed(from: live)
    #expect(!back.isHostAway)
    #expect(back.facts(at: now)?.isRecording == true)
    let incomplete = await back.refreshed(from: try client(200, "{}"))
    #expect(incomplete.facts(at: now) == report.facts(at: now))
    let cleared = await incomplete.refreshed(from: try client(200, #"{"pendant":null}"#))
    #expect(cleared.facts(at: now) == nil)
}

@Test func pendantPlaceFollowsTheThreeRulesAndRejectsUnknownAskingPhone() {
    let now = Date(timeIntervalSince1970: 1_800_000_000)
    func report(isAskingPhone: Bool?, platform: ReportedPendant.Platform = .ios) -> ReportedPendant {
        ReportedPendant(
            batteryPercent: 80, charging: "unverified", connection: "ready",
            isAskingPhone: isAskingPhone, knownAt: now, linkedPlatform: platform,
            recording: "recording", recordingKnownAt: now)
    }

    let otherPhone = report(isAskingPhone: false, platform: .ios)
    let thisPhone = report(isAskingPhone: true, platform: .ios)
    let unknownPhone = report(isAskingPhone: nil, platform: .ios)

    // Rule 1: connected here always wins, even if another phone also reported.
    #expect(
        ReportedPendant.place(viewer: .iphone, isConnectedHere: true, hasKnownPendant: true, reported: otherPhone)
            == .here)
    #expect(
        ReportedPendant.place(viewer: .android, isConnectedHere: true, hasKnownPendant: true, reported: otherPhone)
            == .here)

    // Rule 2: not connected here, another paired phone holds it -> elsewhere (even when this phone remembers a pendant).
    #expect(
        ReportedPendant.place(viewer: .iphone, isConnectedHere: false, hasKnownPendant: false, reported: otherPhone)
            == .elsewhere(otherPhone))
    #expect(
        ReportedPendant.place(viewer: .iphone, isConnectedHere: false, hasKnownPendant: true, reported: otherPhone)
            == .elsewhere(otherPhone))
    #expect(
        ReportedPendant.place(viewer: .android, isConnectedHere: false, hasKnownPendant: false, reported: otherPhone)
            == .elsewhere(otherPhone))

    // Unknown asking phone never gives elsewhere on a phone.
    #expect(
        ReportedPendant.place(viewer: .iphone, isConnectedHere: false, hasKnownPendant: false, reported: unknownPhone)
            == .none)
    #expect(
        ReportedPendant.place(viewer: .iphone, isConnectedHere: false, hasKnownPendant: true, reported: unknownPhone)
            == .here)
    #expect(
        ReportedPendant.place(viewer: .android, isConnectedHere: false, hasKnownPendant: false, reported: unknownPhone)
            == .none)

    // This phone is the holder (just currently disconnected): today's behaviour.
    #expect(
        ReportedPendant.place(viewer: .iphone, isConnectedHere: false, hasKnownPendant: true, reported: thisPhone)
            == .here)
    #expect(
        ReportedPendant.place(viewer: .iphone, isConnectedHere: false, hasKnownPendant: false, reported: thisPhone)
            == .none)

    // Rule 3: no report -> today's behaviour.
    #expect(
        ReportedPendant.place(viewer: .iphone, isConnectedHere: false, hasKnownPendant: true, reported: nil) == .here)
    #expect(
        ReportedPendant.place(viewer: .iphone, isConnectedHere: false, hasKnownPendant: false, reported: nil) == .none)

    // Mac viewer: any report is elsewhere (isAskingPhone is absent on Mac), nil is none.
    #expect(
        ReportedPendant.place(viewer: .mac, isConnectedHere: false, hasKnownPendant: false, reported: unknownPhone)
            == .elsewhere(unknownPhone))
    #expect(ReportedPendant.place(viewer: .mac, isConnectedHere: false, hasKnownPendant: false, reported: nil) == .none)
}

@Test func reportedPendantWordsAndNamesCoverEveryViewerAndPlatform() throws {
    let now = Date(timeIntervalSince1970: 1_800_000_000)
    func report(_ platform: ReportedPendant.Platform, recording: String = "recording", age: Double = 0)
        -> ReportedPendant
    {
        ReportedPendant(
            batteryPercent: 50, charging: "unverified", connection: "ready",
            isAskingPhone: false, knownAt: now.addingTimeInterval(-age), linkedPlatform: platform,
            recording: recording, recordingKnownAt: now.addingTimeInterval(-age))
    }

    // Names & linked lines.
    #expect(report(.ios).linkedLine(for: .iphone) == "Linked to your other iPhone")
    #expect(report(.android).linkedLine(for: .iphone) == "Linked to your Android phone")
    #expect(report(.unknown).linkedLine(for: .iphone) == "Linked to your other phone")
    #expect(report(.ios).linkedLine(for: .android) == "Linked to your iPhone")
    #expect(report(.android).linkedLine(for: .android) == "Linked to your other phone")
    #expect(report(.unknown).linkedLine(for: .android) == "Linked to your other phone")
    #expect(report(.ios).linkedLine(for: .mac) == "Linked to your iPhone")
    #expect(report(.android).linkedLine(for: .mac) == "Linked to your Android phone")
    #expect(report(.unknown).linkedLine(for: .mac) == "Linked to your phone")

    // "I don't use one" line while another phone still holds it.
    #expect(
        report(.ios).stillLinkedLine(for: .iphone)
            == "Still linked to your other iPhone. If you no longer have that phone, remove it in Connected apps.")
    #expect(
        report(.ios).stillLinkedLine(for: .android)
            == "Still linked to your iPhone. If you no longer have that phone, remove it in Connected apps.")

    // Pair-here row title.
    #expect(ReportedPendant.pairHereTitle(for: .iphone) == "Pair a pendant here")
    #expect(ReportedPendant.pairHereTitle(for: .android) == "Pair a pendant here")
    #expect(ReportedPendant.pairHereTitle(for: .mac) == nil)

    // State lines: never a start time, and never repeat "at".
    var utc = Calendar(identifier: .gregorian)
    utc.timeZone = try #require(TimeZone(identifier: "UTC"))
    let enGB = Locale(identifier: "en_GB")
    let enUS = Locale(identifier: "en_US")
    let todayNow = try Date("2026-12-28T19:30:00Z", strategy: .iso8601)
    let todayEarlier = try Date("2026-12-28T19:10:00Z", strategy: .iso8601)
    let yesterday = try Date("2026-12-27T19:10:00Z", strategy: .iso8601)
    let beforeMidnight = try Date("2026-12-27T23:59:00Z", strategy: .iso8601)
    let afterMidnight = try Date("2026-12-28T00:00:00Z", strategy: .iso8601)

    let recordingFacts = report(.ios, recording: "recording").facts(at: now)
    #expect(ReportedPendant.stateLine(facts: recordingFacts, now: todayNow, calendar: utc, locale: enGB) == "Recording")
    let pausedFacts = report(.ios, recording: "paused").facts(at: now)
    #expect(ReportedPendant.stateLine(facts: pausedFacts, now: todayNow, calendar: utc, locale: enGB) == "Paused")
    #expect(
        ReportedPendant.stateLine(facts: nil, now: todayNow, calendar: utc, locale: enGB) == "Recording status unknown")

    // Same day (today): "at <time>", both 24h and 12h.
    let todayOld = ReportedPendant(
        connection: "disconnected", isAskingPhone: false, knownAt: todayEarlier, linkedPlatform: .ios,
        recording: "recording", recordingKnownAt: todayEarlier
    ).facts(at: todayNow)
    #expect(
        ReportedPendant.stateLine(facts: todayOld, now: todayNow, calendar: utc, locale: enGB)
            == "Was recording at 19:10")
    let todayUS = ReportedPendant.stateLine(facts: todayOld, now: todayNow, calendar: utc, locale: enUS)
    #expect(todayUS.hasPrefix("Was recording at 7:10"))
    #expect(todayUS.contains("PM"))
    #expect(!todayUS.contains("at 28") && !todayUS.contains("at Dec"))

    // Yesterday: "on <day> at <time>", both 24h and 12h.
    let yesterdayOld = ReportedPendant(
        connection: "disconnected", isAskingPhone: false, knownAt: yesterday, linkedPlatform: .ios,
        recording: "recording", recordingKnownAt: yesterday
    ).facts(at: todayNow)
    #expect(
        ReportedPendant.stateLine(facts: yesterdayOld, now: todayNow, calendar: utc, locale: enGB)
            == "Was recording on 27 Dec at 19:10")
    let yesterdayUS = ReportedPendant.stateLine(facts: yesterdayOld, now: todayNow, calendar: utc, locale: enUS)
    #expect(yesterdayUS.hasPrefix("Was recording on Dec 27 at 7:10"))
    #expect(yesterdayUS.contains("PM"))

    // Midnight boundary: 23:59 yesterday is "on 27 Dec at 23:59"; 00:00 today is "at 00:00".
    let beforeMid = ReportedPendant(
        connection: "disconnected", isAskingPhone: false, knownAt: beforeMidnight, linkedPlatform: .ios,
        recording: "paused", recordingKnownAt: beforeMidnight
    ).facts(at: todayNow)
    #expect(
        ReportedPendant.stateLine(facts: beforeMid, now: todayNow, calendar: utc, locale: enGB)
            == "Wasn’t recording on 27 Dec at 23:59")
    let afterMidGB = ReportedPendant.whenPhrase(afterMidnight, now: todayNow, calendar: utc, locale: enGB)
    #expect(afterMidGB == "at 00:00" || afterMidGB == "at 0:00")
    let afterMidUS = ReportedPendant.whenPhrase(afterMidnight, now: todayNow, calendar: utc, locale: enUS)
    #expect(afterMidUS.hasPrefix("at 12:00") && afterMidUS.contains("AM"))

    // Battery phrasing uses the same whenPhrase: never "at ... at ...".
    #expect(
        "82% \(ReportedPendant.whenPhrase(todayEarlier, now: todayNow, calendar: utc, locale: enGB))" == "82% at 19:10")
    #expect(
        "82% \(ReportedPendant.whenPhrase(yesterday, now: todayNow, calendar: utc, locale: enGB))"
            == "82% on 27 Dec at 19:10")

    // Wire decoding of linkedPlatform & isAskingPhone.
    let wire = """
        {"connection":"ready","recording":"recording","recordingKnownAt":"2026-10-14T10:00:00.000Z",
         "batteryPercent":40,"charging":"unverified","knownAt":"2026-10-14T10:00:00.000Z",
         "linkedPlatform":"android","isAskingPhone":false}
        """
    let decoded = try JSONDecoder.wire.decode(ReportedPendant.self, from: Data(wire.utf8))
    #expect(decoded.linkedPlatform == .android)
    #expect(decoded.isAskingPhone == false)
}

@Test func pendantReportsClassifyOutOfReachReason() async throws {
    func client(_ status: Int) throws -> ServerClient {
        let host = newHost()
        let session = Stub.session(host: host) { _ in .json("{}", status: status) }
        let url = try #require(URL(string: "https://\(host)/voice"))
        return ServerClient(server: { url }, session: session, token: { "test" })
    }
    let unknown = try client(401)
    let once = await PendantReports().refreshed(from: unknown)
    let twice = await once.refreshed(from: unknown)
    #expect(twice.isHostAway)
    #expect(twice.outOfReachReason == "Your computer doesn’t know this phone right now.")
}

@Test func noReadsWhileConnectedHereAndBothPhonesRememberPendant() async throws {
    let now = Date(timeIntervalSince1970: 1_800_000_000)
    // G: store/reports refresh makes 0 HTTP calls when connected here.
    let host = newHost()
    let calls = LockedInt()
    let session = Stub.session(host: host) { _ in
        calls.increment()
        return .json(#"{"pendant":null}"#, status: 200)
    }
    let url = try #require(URL(string: "https://\(host)/voice"))
    let client = ServerClient(server: { url }, session: session, token: { "test" })
    _ = await PendantReports().refreshed(from: client, isConnectedHere: true)
    #expect(calls.value == 0)
    _ = await PendantReports().refreshed(from: client, isConnectedHere: false)
    #expect(calls.value == 1)

    // Both phones remember a pendant; Phone A is connected, Phone B is not.
    let fromPhoneA = ReportedPendant(
        batteryPercent: 90, charging: "unverified", connection: "ready",
        isAskingPhone: false, knownAt: now, linkedPlatform: .ios,
        recording: "recording", recordingKnownAt: now)
    let phoneA = ReportedPendant.place(
        viewer: .iphone, isConnectedHere: true, hasKnownPendant: true, reported: fromPhoneA)
    let phoneB = ReportedPendant.place(
        viewer: .iphone, isConnectedHere: false, hasKnownPendant: true, reported: fromPhoneA)
    #expect(phoneA == .here)
    #expect(phoneB == .elsewhere(fromPhoneA))
}

@Test func effectiveNoPendantOnlyHidesWhenNobodyHoldsOne() {
    let now = Date(timeIntervalSince1970: 1_800_000_000)
    let elsewhere = ReportedPendant(
        batteryPercent: 80, charging: "unverified", connection: "ready",
        isAskingPhone: false, knownAt: now, linkedPlatform: .ios,
        recording: "recording", recordingKnownAt: now)
    // A: Phone A holds the pendant, shared noPendant is true -> must NOT hide settings/Bluetooth.
    #expect(!ReportedPendant.isEffectiveNoPendant(hasNoPendant: true, place: .here))
    // A: Phone B sees pendant elsewhere, shared noPendant is true -> keeps pendant settings.
    #expect(!ReportedPendant.isEffectiveNoPendant(hasNoPendant: true, place: .elsewhere(elsewhere)))
    // A: Nobody holds a pendant -> hidden as today.
    #expect(ReportedPendant.isEffectiveNoPendant(hasNoPendant: true, place: .none))
    #expect(!ReportedPendant.isEffectiveNoPendant(hasNoPendant: false, place: .none))
}

@Test @MainActor func storeConnectDisconnectInFlightAndBackgroundRelaunch() async {
    let suite = "ReportedPendantTrackerTests.\(UUID().uuidString)"
    let defaults = UserDefaults(suiteName: suite)!
    defer { defaults.removePersistentDomain(forName: suite) }

    let now = Date(timeIntervalSince1970: 1_800_000_000)
    let fromPhoneA = ReportedPendant(
        batteryPercent: 80, charging: "unverified", connection: "ready",
        isAskingPhone: false, knownAt: now, linkedPlatform: .ios,
        recording: "recording", recordingKnownAt: now)

    // 1. Report says elsewhere -> connects here -> disconnects: isHeldElsewhere is false and place is .here (alert goes out).
    let tracker = ReportedPendantTracker(viewer: .iphone, defaults: defaults)
    let applied = await tracker.refreshOnce(pairingKey: "mac-a", isConnectedHere: false) {
        PendantReports(report: fromPhoneA)
    }
    #expect(applied)
    #expect(tracker.isHeldElsewhere(pairingKey: "mac-a", isConnectedHere: false, hasKnownPendant: true))
    #expect(tracker.place(isConnectedHere: false, hasKnownPendant: true) == .elsewhere(fromPhoneA))

    // Pendant connects here -> forgets both in-memory report and disk note.
    tracker.noteConnectedHere()
    #expect(tracker.reported == nil)
    #expect(!ElsewhereMemory.isPersistedElsewhere(for: "mac-a", defaults: defaults))
    // Drops out of range immediately after: must NOT answer elsewhere; holder alerts go out.
    #expect(!tracker.isHeldElsewhere(pairingKey: "mac-a", isConnectedHere: false, hasKnownPendant: true))
    #expect(tracker.place(isConnectedHere: false, hasKnownPendant: true) == .here)

    // 2. Holder relaunched in background and out of reach -> new tracker instance still alerts (isHeldElsewhere == false).
    let holderRelaunched = ReportedPendantTracker(viewer: .iphone, defaults: defaults)
    #expect(!holderRelaunched.isHeldElsewhere(pairingKey: "mac-a", isConnectedHere: false, hasKnownPendant: true))

    // 3. In-flight read when pendant connects here: late "elsewhere" answer must NOT restore elsewhere.
    let gate = AsyncGate()
    let inFlightTracker = ReportedPendantTracker(viewer: .iphone, defaults: defaults)
    let readTask = Task { @MainActor in
        await inFlightTracker.refreshOnce(pairingKey: "mac-a", isConnectedHere: false) {
            await gate.wait()
            return PendantReports(report: fromPhoneA)
        }
    }
    await gate.waitUntilWaiting()
    inFlightTracker.noteConnectedHere()
    await gate.release()
    let lateApplied = await readTask.value
    #expect(!lateApplied)
    #expect(inFlightTracker.reported == nil)
    #expect(!inFlightTracker.isHeldElsewhere(pairingKey: "mac-a", isConnectedHere: false, hasKnownPendant: true))
    #expect(!ElsewhereMemory.isPersistedElsewhere(for: "mac-a", defaults: defaults))

    // 4. Background relaunch on phone B (without the pendant): stays quiet before any live read.
    let phoneB = ReportedPendantTracker(viewer: .iphone, defaults: defaults)
    _ = await phoneB.refreshOnce(pairingKey: "mac-a", isConnectedHere: false) {
        PendantReports(report: fromPhoneA)
    }
    let phoneBRelaunched = ReportedPendantTracker(viewer: .iphone, defaults: defaults)
    #expect(phoneBRelaunched.isHeldElsewhere(pairingKey: "mac-a", isConnectedHere: false, hasKnownPendant: true))
    // Pure read check: asking with isConnectedHere: true does NOT clear disk behind the scenes.
    #expect(!phoneBRelaunched.isHeldElsewhere(pairingKey: "mac-a", isConnectedHere: true, hasKnownPendant: true))
    #expect(ElsewhereMemory.isPersistedElsewhere(for: "mac-a", defaults: defaults))
    // Pairing change does not leak across computers.
    #expect(!phoneBRelaunched.isHeldElsewhere(pairingKey: "mac-b", isConnectedHere: false, hasKnownPendant: true))
}

private actor AsyncGate {
    private var waiting: CheckedContinuation<Void, Never>?
    private var arrived: CheckedContinuation<Void, Never>?
    private var isWaiting = false
    private var released = false

    func wait() async {
        if released { return }
        await withCheckedContinuation { cont in
            waiting = cont
            isWaiting = true
            arrived?.resume()
            arrived = nil
        }
    }

    func waitUntilWaiting() async {
        if isWaiting { return }
        await withCheckedContinuation { cont in
            arrived = cont
        }
    }

    func release() {
        released = true
        waiting?.resume()
        waiting = nil
    }
}

private final class LockedInt: @unchecked Sendable {
    private let lock = NSLock()
    private var count = 0
    func increment() { lock.withLock { count += 1 } }
    var value: Int { lock.withLock { count } }
}
