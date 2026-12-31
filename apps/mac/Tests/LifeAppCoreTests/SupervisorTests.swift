import Foundation
import LifeAppWire
import LifeWire
import Testing
import Wire
import os

@testable import LifeAppCore

@MainActor private final class Delays {
    var seconds: [Int] = []
    var pending: [AsyncStream<Void>.Continuation] = []

    func wait(_ seconds: Int) async throws {
        self.seconds.append(seconds)
        let (stream, continuation) = AsyncStream<Void>.makeStream()
        pending.append(continuation)
        for await _ in stream { break }
        try Task.checkCancellation()
    }

    func advance() { pending.removeFirst().finish() }
}

@MainActor func eventually(_ condition: () -> Bool) async throws {
    for _ in 0..<1000 {
        if condition() { return }
        await Task.yield()
    }
    // Work off this actor needs time, not turns: a few seconds at most.
    for _ in 0..<500 {
        if condition() { return }
        try await Task.sleep(for: .milliseconds(10))
    }
    #expect(condition())
}

func setupCatalog() throws -> SetupCatalog {
    let file = URL(filePath: #filePath).deletingLastPathComponent()
        .appending(path: "../../../../fixtures/wire/life/life_app.json").standardized
    return try JSONDecoder().decode(Info.self, from: Data(contentsOf: file)).setup
}

func infoResult(_ info: Info?) -> Result<Info, HelperReadFailure> {
    info.map { .success($0) } ?? .failure(.unreachable)
}

func answer(
    started: Bool = true, paired: Bool = true, login: Bool = false, checks: Bool = false,
    wanted: [[String]] = [["archive"]],
    fingerprint: String = "initial", gateway: String = "initial",
    fullDiskAccess: Bool? = true, backupKeyUnsaved: Bool = false, languages: [String]? = nil,
    importRunning: Bool = false, liveVoiceRunning: Bool = false
) throws -> Info {
    let commands = String(decoding: try JSONEncoder().encode(wanted), as: UTF8.self)
    // An array of plain words prints as JSON.
    let owner = languages.map { #"{"name":"Sample Owner","languages":\#($0)}"# } ?? "null"
    let setup = String(decoding: try JSONEncoder().encode(try setupCatalog()), as: UTF8.self)
    let fdaJson: String = fullDiskAccess.map { $0 ? "true" : "false" } ?? "null"
    return
        try JSONDecoder().decode(
            Info.self,
            from: Data(
                """
                {"started":\(started),"phonePaired":\(paired),"fullDiskAccess":\(fdaJson),"nightlyEveryMinutes":30,"restartAfterSeconds":5,
                 "gatewayCommand":["gateway"],"nightlyCommand":["memory","nightly"],
                 "supervised":\(commands),"status":{"url":"http://invalid.test/","key":"made-up"},
                 "backupKeyUnsaved":\(backupKeyUnsaved),"owner":\(owner),
                 "openAtLogin":\(login),"importRunning":\(importRunning),"liveVoiceRunning":\(liveVoiceRunning),"updateChecks":\(checks),"settingsFingerprint":"\(fingerprint)","gatewayFingerprint":"\(gateway)",
                 "setup":\(setup)}
                """.utf8))
}

private func answerWithCommands(
    wanted: [[String]],
    gateway: String,
    gatewayCommand: [String],
    nightlyCommand: [String]
) throws -> Info {
    let commands: String = String(bytes: try JSONEncoder().encode(wanted), encoding: .utf8) ?? "[]"
    let gatewayCmd: String = String(bytes: try JSONEncoder().encode(gatewayCommand), encoding: .utf8) ?? "[]"
    let nightlyCmd: String = String(bytes: try JSONEncoder().encode(nightlyCommand), encoding: .utf8) ?? "[]"
    let setup: String = String(bytes: try JSONEncoder().encode(try setupCatalog()), encoding: .utf8) ?? "{}"
    return
        try JSONDecoder().decode(
            Info.self,
            from: Data(
                """
                {"started":true,"phonePaired":true,"nightlyEveryMinutes":30,"restartAfterSeconds":5,
                 "gatewayCommand":\(gatewayCmd),"nightlyCommand":\(nightlyCmd),
                 "supervised":\(commands),"status":{"url":"http://invalid.test/","key":"made-up"},
                 "openAtLogin":false,"updateChecks":false,"settingsFingerprint":"initial","gatewayFingerprint":"\(gateway)",
                 "setup":\(setup)}
                """.utf8))
}

@MainActor private final class TestValue<Value> {
    var value: Value
    init(_ value: Value) { self.value = value }
}

/// Services run until they are stopped; the nightly run ends at once, since an update waits for one under way.
private func sleepingServices(_ args: [String]) -> Process {
    let process = Process()
    guard args.first != "memory" else {
        process.executableURL = URL(filePath: "/usr/bin/true")
        return process
    }
    process.executableURL = URL(filePath: "/bin/sleep")
    process.arguments = ["60"]
    return process
}

@MainActor @Suite struct SupervisorTests {
    @Test("mac-supervisor-backoff: one capped restart policy resets only after a healthy run")
    func backoffPolicy() {
        var backoff = CommandBackoff()
        #expect((0..<8).map { _ in backoff.failed(base: 5, ranFor: 0) } == [5, 10, 20, 40, 80, 160, 300, 300])
        #expect(backoff.failed(base: 5, ranFor: 30) == 5)
        #expect(backoff.failed(base: Int.max, ranFor: 0) == 300)
        #expect(backoff.failed(base: 0, ranFor: 30) == 1)
    }

    // Regression cases: mac-helper-startup-recovers, helper-launch-failure-backs-off, supervisor-relaunch-failure.
    @Test(
        "mac-supervisor-crash-loop, mac-failure-visible-crash-loop, helper-launch-failure-backs-off: refresh cannot bypass a launch failure's pending command retry"
    )
    func commandFailuresBackOff() async throws {
        let delays = Delays()
        let ready = try answer()
        var time = Date(timeIntervalSince1970: 100)
        var runs: [[String]] = []
        var children: [Process] = []
        let canRun = TestValue(false)
        let supervisor = Supervisor(
            readInfo: { .success(ready) },
            process: { args in
                runs.append(args); let p = Process(); children.append(p); return p
            }, refreshVoice: { 0 }, delay: delays.wait, readIntegrations: { _ in .success([]) }, now: { time },
            runProcess: { _ in
                if !canRun.value { throw HelperReadFailure.start }
            })
        defer { supervisor.stop() }
        await supervisor.start()
        for expected in [5, 10, 20, 40, 80] {
            try await eventually { delays.seconds.contains(expected) }
            let count = runs.count
            await supervisor.refresh()
            #expect(runs.count == count)
            time += Double(expected)
            let at = try #require(delays.seconds.lastIndex(of: expected))
            delays.pending[at].finish()
            try await eventually { runs.count > count }
        }
        #expect(supervisor.failures.contains { $0.id == "archive" && $0.reason.contains("keeps stopping") })
        canRun.value = true
        try await eventually { delays.seconds.contains(160) }
        time += 160
        let count = runs.count
        delays.pending[try #require(delays.seconds.lastIndex(of: 160))].finish()
        try await eventually { runs.count > count }
        // A launch is not proof that the crash loop ended.
        #expect(supervisor.failures.contains { $0.id == "archive" && $0.reason.contains("keeps stopping") })
        let doomed = try #require(children.last)
        time += 1
        doomed.terminationHandler?(doomed)
        try await eventually { delays.seconds.contains(300) }
        let nextCount = runs.count
        time += 300
        delays.pending[try #require(delays.seconds.lastIndex(of: 300))].finish()
        try await eventually { runs.count > nextCount }
        #expect(supervisor.failures.contains { $0.id == "archive" && $0.reason.contains("keeps stopping") })
        time += 30
        await supervisor.refresh()
        #expect(!supervisor.failures.contains { $0.id == "archive" })
        await supervisor.retry("archive")
        let child = try #require(children.last)
        // A rapid exit and failed relaunch still use the same rule.
        child.terminationHandler?(child)
        try await eventually { supervisor.failures.contains { $0.id == "archive" } }
    }

    @Test("mac-supervisor-sleep-wake: sleep suspends retries and wake retains command eligibility")
    func sleepWake() async throws {
        let delays = Delays()
        let ready = try answer()
        var time = Date(timeIntervalSince1970: 100)
        var runs: [[String]] = []
        let supervisor = Supervisor(
            readInfo: { .success(ready) },
            process: { args in
                runs.append(args); return Process()
            },
            refreshVoice: { 0 }, delay: delays.wait, readIntegrations: { _ in .success([]) }, now: { time },
            runProcess: { _ in throw HelperReadFailure.start })
        defer { supervisor.stop() }
        await supervisor.start()
        try await eventually { delays.seconds.contains(5) }
        let before = runs.count
        supervisor.willSleep()
        delays.pending.forEach { $0.finish() }
        await supervisor.refresh()
        #expect(runs.count == before)
        await supervisor.didWake()
        try await eventually { delays.seconds.filter { $0 == 5 }.count == 2 }
        #expect(runs.count == before)
        time += 5
        await supervisor.didWake()
        // The first wake scheduled the remaining wait; another refresh cannot bypass it.
        #expect(runs.count == before)
        let at = try #require(delays.seconds.lastIndex(of: 5))
        delays.pending[at].finish()
        try await eventually { runs.count == before + 1 }
        supervisor.stop()
        delays.pending.forEach { $0.finish() }
        await supervisor.refresh()
        #expect(runs.count == before + 1)
    }

    @Test("mac-failure-visible-start, mac-failure-visible-decode: each failure reaches status after one read")
    func infoFailuresVisible() async throws {
        let ready = try answer(started: false)
        let result = TestValue<Result<Info, HelperReadFailure>>(.failure(.start))
        let supervisor = Supervisor(
            readInfo: { result.value }, process: { _ in Process() }, refreshVoice: { 0 },
            readIntegrations: { _ in .success([]) })
        defer { supervisor.stop() }
        for failure in [HelperReadFailure.start, .exited, .decode, .unreachable] {
            result.value = .failure(failure)
            await supervisor.refresh()
            #expect(supervisor.isBroken && supervisor.failures.first?.reason == failure.reason)
        }
        result.value = .success(ready)
        await supervisor.refresh()
        #expect(!supervisor.isBroken && supervisor.failures.isEmpty)
    }

    @Test(
        "mac-failure-visible-unreachable: keep last integrations and flag a broken integration without supervisor failures"
    )
    func retainIntegrations() async throws {
        let ready = try answer(started: false)
        let file = URL(filePath: #filePath).deletingLastPathComponent()
            .appending(path: "../../../../fixtures/wire/life/read_integrations.json").standardized
        let rows = try JSONDecoder.wire.decode([Integration].self, from: Data(contentsOf: file))
        let result = TestValue<Result<[Integration], HelperReadFailure>>(.success(rows))
        let supervisor = Supervisor(
            readInfo: { .success(ready) }, process: { _ in Process() }, refreshVoice: { 0 },
            readIntegrations: { _ in result.value })
        defer { supervisor.stop() }
        await supervisor.refresh()
        let ids = supervisor.integrations.map(\.id)
        for failure in [HelperReadFailure.unreachable, .decode, .http(503)] {
            result.value = .failure(failure)
            await supervisor.refreshIntegrations()
            #expect(supervisor.integrations.map(\.id) == ids)
            #expect(supervisor.isBroken && supervisor.integrationsFailure == failure)
        }
        result.value = .success(rows)
        await supervisor.refreshIntegrations()
        #expect(supervisor.integrationsFailure == nil)
        #expect(supervisor.isBroken == rows.contains { $0.state == .broken })
        var json = try #require(JSONSerialization.jsonObject(with: Data(contentsOf: file)) as? [[String: Any]])
        json[0]["state"] = "broken"
        let broken = try JSONDecoder.wire.decode(
            [Integration].self, from: JSONSerialization.data(withJSONObject: json))
        result.value = .success(broken)
        await supervisor.refreshIntegrations()
        #expect(supervisor.failures.isEmpty && supervisor.isBroken)
    }

    @Test("restart-during-refresh-rereads: a stale answer never launches commands")
    func restartDuringRead() async throws {
        let ready = try answer(started: false)
        let (stream, gate) = AsyncStream<Info>.makeStream()
        var reads = 0
        let supervisor = Supervisor(
            readInfo: {
                reads += 1
                if reads > 1 { return .success(ready) }
                for await info in stream { return .success(info) }
                return .failure(.unreachable)
            },
            process: { _ in
                Issue.record("no stale process start"); return Process()
            }, refreshVoice: { 0 },
            readIntegrations: { _ in .success([]) })
        defer { supervisor.stop(); gate.finish() }
        let first = Task { await supervisor.refresh() }
        try await eventually { reads == 1 }
        let restarted = Task { await supervisor.restart() }
        try await eventually { supervisor.info == nil && reads == 1 }
        gate.yield(try answer())
        await first.value
        await restarted.value
        #expect(reads == 2 && supervisor.info?.started == false)
    }

    @Test(
        "settings-open-at-login-live, settings-switches-preserve-config: hooks and desired commands follow fresh answers"
    )
    func settingsHooksAndCommands() async throws {
        let info = TestValue(try answer(login: true, wanted: [["gateway"], ["agent-service"]]))
        var applied: [Bool] = []
        var checks: [Bool] = []
        var launched: [[String]] = []
        var voice = 0
        let supervisor = Supervisor(
            readInfo: { .success(info.value) },
            process: { args in
                launched.append(args); return Process()
            },
            refreshVoice: {
                voice += 1; return 0
            }, readIntegrations: { _ in .success([]) }, runProcess: { _ in })
        supervisor.onOpenAtLogin = { applied.append($0) }
        supervisor.onUpdateChecks = { checks.append($0) }
        var first = 0
        supervisor.onFirstInfo = { _ in first += 1 }
        defer { supervisor.stop() }
        await supervisor.start()
        info.value = try answer(
            login: false, checks: true, wanted: [["gateway"]], fingerprint: "changed", gateway: "changed")
        await supervisor.refresh()
        info.value = try answer(
            login: false, wanted: [["gateway"], ["agent-service"]], fingerprint: "again", gateway: "again")
        await supervisor.refresh()
        try await eventually { voice == 3 }
        #expect(applied == [true, false] && first == 1)
        #expect(checks == [false, true, false])
        #expect(launched.filter { $0 == ["gateway"] }.count == 3)
        #expect(launched.filter { $0 == ["agent-service"] }.count == 2)
        #expect(launched.filter { $0 == ["memory", "nightly"] }.count == 1)
    }

    // Regression case: update-waits-for-import.
    @Test("an update waits for a running import or live voice conversation, one begun since the last read included")
    func updateWaitsForImport() async throws {
        let info = TestValue(try answer(wanted: [["gateway"]], importRunning: true))
        let supervisor = Supervisor(
            readInfo: { .success(info.value) },
            process: sleepingServices, refreshVoice: { 0 }, readIntegrations: { _ in .success([]) },
            readHandoffs: { _, _, _ in .failure(.unreachable) })
        defer { supervisor.stop() }
        await supervisor.start()
        #expect(supervisor.updateWorkers != nil)
        #expect(!supervisor.canDrain)
        info.value = try answer(wanted: [["gateway"]])
        await supervisor.refresh()
        try await soon { supervisor.canDrain }
        info.value = try answer(wanted: [["gateway"]], importRunning: true)
        #expect(await supervisor.drainForUpdate() == false)
        #expect(supervisor.updateWorkers != nil)
        info.value = try answer(wanted: [["gateway"]], liveVoiceRunning: true)
        #expect(await supervisor.drainForUpdate() == false)
        await supervisor.refresh()
        try await soon { supervisor.drainBlocker == "liveVoice" }
        info.value = try answer(wanted: [["gateway"]])
        await supervisor.refresh()
        try await soon { supervisor.canDrain }
        #expect(await supervisor.drainForUpdate())
    }

    // Regression case: update-waits-for-recovery-key.
    @Test("an update waits while a backup makes its recovery key and until that key is saved")
    func updateWaitsForTheRecoveryKey() async throws {
        let info = try answer(wanted: [["gateway"]])
        let supervisor = Supervisor(
            readInfo: { .success(info) },
            process: sleepingServices, refreshVoice: { 0 }, readIntegrations: { _ in .success([]) },
            readHandoffs: { _, _, _ in .failure(.unreachable) })
        defer { supervisor.stop() }
        let replay = try Replay()
        let (gate, release) = AsyncStream<Void>.makeStream()
        defer { release.finish() }
        replay.holdRun = { args in
            guard args.starts(with: ["backup", "start"]) else { return }
            for await _ in gate { break }
        }
        replay.replies["backup folders"] = (0, #"[{"name":"iCloud Drive","path":"/fake/drive"}]"#, "")
        replay.replies["backup start /fake/drive"] = (0, "MADE-UP-KEY", "")
        let setup = Setup(supervisor: supervisor, step: .backup, host: replay.setup().host)
        await supervisor.start()
        await setup.readFolders()
        setup.select(folder: try #require(setup.folders.first))
        try await soon { supervisor.canDrain }

        let backup = Task { await setup.startBackup() }
        try await eventually { setup.isBackupInFlight }
        #expect(!supervisor.canDrain)
        release.yield()
        await backup.value
        #expect(setup.backupKey == "MADE-UP-KEY")
        #expect(await supervisor.drainForUpdate() == false)
        #expect(supervisor.updateWorkers != nil)
        await setup.savedKey()
        try await soon { supervisor.canDrain }
    }

    // Regression case: update-waits-out-a-refresh.
    @Test("a routine refresh under way delays the update, never skips it")
    func updateWaitsOutARefresh() async throws {
        let info = try answer(wanted: [["gateway"]])
        let refresh = TestValue<(@MainActor () async -> Void)?>(nil)
        let reads = TestValue(0)
        let supervisor = Supervisor(
            readInfo: {
                reads.value += 1
                let read = reads.value
                if let begin = refresh.value {
                    // The drain's own read: a refresh begins under it and is still reading when it answers.
                    refresh.value = nil
                    Task { await begin() }
                    while reads.value == read { await Task.yield() }
                } else if read > 2 {
                    try? await Task.sleep(for: .milliseconds(150))
                }
                return .success(info)
            },
            process: sleepingServices, refreshVoice: { 0 }, readIntegrations: { _ in .success([]) },
            readHandoffs: { _, _, _ in .failure(.unreachable) })
        defer { supervisor.stop() }
        await supervisor.start()
        try await soon { supervisor.canDrain }
        refresh.value = { await supervisor.refresh() }
        #expect(await supervisor.drainForUpdate())
        #expect(reads.value == 3)
    }

    @Test("supervisor uses gatewayCommand and nightlyCommand from appAnswer without hardcoding")
    internal func supervisorUsesCommandsFromAppAnswer() async throws {
        let info: TestValue<Info> = TestValue(
            try answerWithCommands(
                wanted: [["custom-gateway"], ["archive"]],
                gateway: "v1",
                gatewayCommand: ["custom-gateway"],
                nightlyCommand: ["custom", "nightly"]
            ))
        var launched: [[String]] = []
        let supervisor: Supervisor = .init(
            readInfo: { .success(info.value) },
            process: { args in
                launched.append(args)
                return Process()
            },
            refreshVoice: { 0 }, readIntegrations: { _ in .success([]) }, runProcess: { _ in /* no-op */ })
        defer { supervisor.stop() }
        await supervisor.start()
        info.value = try answerWithCommands(
            wanted: [["custom-gateway"], ["archive"]],
            gateway: "v2",
            gatewayCommand: ["custom-gateway"],
            nightlyCommand: ["custom", "nightly"]
        )
        await supervisor.refresh()
        #expect(launched.filter { $0 == ["custom-gateway"] }.count == 2)
        #expect(launched.filter { $0 == ["archive"] }.count == 1)
        #expect(launched.filter { $0 == ["custom", "nightly"] }.count == 1)
    }
}

@MainActor
@Test("mac-failure-visible-start: a nightly retry tap retries the failed run without changing automatic cadence")
func retryNightlyFailure() async throws {
    let ready = try answer(wanted: [])
    let canRun = TestValue(false)
    var attempts = 0
    let supervisor = Supervisor(
        readInfo: { .success(ready) },
        process: { _ in
            attempts += 1; return Process()
        },
        refreshVoice: { 0 }, readIntegrations: { _ in .success([]) },
        runProcess: { _ in
            if !canRun.value { throw HelperReadFailure.start }
        })
    defer { supervisor.stop() }
    await supervisor.start()
    #expect(supervisor.failures.contains { $0.id == "nightly" })
    canRun.value = true
    await supervisor.retry("nightly")
    #expect(attempts == 2 && !supervisor.failures.contains { $0.id == "nightly" })
    await supervisor.refresh()
    #expect(attempts == 2)
}

@MainActor
@Test("mac-helper-startup-recovers: failed status reads recover with one launch hook and retain the last good answer")
func startupReadRecovery() async throws {
    let delays = Delays()
    let ready = try answer(wanted: [])
    let replies = TestValue<[Info?]>([nil, nil, ready, nil, ready])
    var reads = 0
    var hooks = 0
    let supervisor = Supervisor(
        readInfo: {
            reads += 1
            return infoResult(replies.value.removeFirst())
        }, process: { _ in Process() }, refreshVoice: { 0 }, delay: delays.wait,
        readIntegrations: { _ in .success([]) }, runProcess: { _ in })
    var checks: [Bool] = []
    supervisor.onUpdateChecks = { checks.append($0) }
    supervisor.onFirstInfo = { _ in hooks += 1 }
    defer { supervisor.stop() }
    await supervisor.start()
    try await eventually { delays.seconds == [1] }
    #expect(hooks == 0 && supervisor.info == nil && checks.isEmpty)
    delays.advance()
    try await eventually { delays.seconds == [1, 2] }
    delays.advance()
    try await eventually { delays.seconds == [1, 2, 60] }
    #expect(reads == 3 && hooks == 1 && supervisor.info?.started == true)
    await supervisor.refresh()
    #expect(supervisor.info?.started == true && supervisor.helperFailure == .unreachable && hooks == 1)
    await supervisor.refresh()
    #expect(supervisor.helperFailure == nil && hooks == 1)
    supervisor.stop()
    await supervisor.refresh()
    #expect(reads == 5 && checks == [false])
}

@MainActor @Test("supervisor-relaunch-failure: a crash followed by launch failure waits for both command delays")
func failedRelaunchRecovery() async throws {
    let delays = Delays()
    let ready = try answer()
    let time = TestValue(Date(timeIntervalSince1970: 100))
    let canRun = TestValue(true)
    var archives: [Process] = []
    let supervisor = Supervisor(
        readInfo: { .success(ready) },
        process: { args in
            let process = Process()
            if args == ["archive"] { archives.append(process) }
            return process
        }, refreshVoice: { 0 }, delay: delays.wait, readIntegrations: { _ in .success([]) }, now: { time.value },
        runProcess: { _ in if !canRun.value { throw HelperReadFailure.start } })
    defer { supervisor.stop() }
    await supervisor.start()
    let first = try #require(archives.first)
    canRun.value = false
    first.terminationHandler?(first)
    try await eventually { delays.seconds.contains(5) }
    time.value += 5
    delays.pending[try #require(delays.seconds.lastIndex(of: 5))].finish()
    try await eventually { delays.seconds.contains(10) }
    #expect(archives.count == 2)
    await supervisor.refresh()
    #expect(archives.count == 2)
    canRun.value = true
    time.value += 10
    delays.pending[try #require(delays.seconds.lastIndex(of: 10))].finish()
    try await eventually { archives.count == 3 }
    #expect(!supervisor.failures.contains { $0.id == "archive" })
}

@MainActor
@Test(
    "mac-supervisor-sleep-wake: timer fires keep the nightly cadence despite jitter; wake inside the interval does not tick"
)
func nightlyTimerCadence() async throws {
    var time = Date(timeIntervalSince1970: 100)
    var fire: (@MainActor () -> Void)?
    var runs = 0
    let ready = try answer(wanted: [])
    let supervisor = Supervisor(
        readInfo: { .success(ready) },
        process: { _ in
            runs += 1; return Process()
        },
        refreshVoice: { 0 }, readIntegrations: { _ in .success([]) }, now: { time }, runProcess: { _ in },
        makeTimer: { interval, callback in
            #expect(interval == 1800)
            fire = callback
            return Timer(timeInterval: interval, repeats: true) { _ in }
        })
    defer { supervisor.stop() }
    await supervisor.start()
    #expect(runs == 1)
    let timerFire = try #require(fire)
    time += 1800
    timerFire()
    time += 1800
    timerFire()
    #expect(runs == 3)
    time += 1799.99
    timerFire()
    #expect(runs == 4)
    supervisor.willSleep()
    time += 60
    await supervisor.didWake()
    #expect(runs == 4)
}

@MainActor
@Test(
    "mac-secondary-failures-visible: voice refresh and each archive action publish accurate, dismissible errors until recovery"
)
func secondaryOperationsSurfaceAndRecover() async throws {
    let voiceCode = OSAllocatedUnfairLock<Int32>(initialState: 1)
    let ready = try answer(wanted: [])
    let supervisor = Supervisor(
        readInfo: { .success(ready) }, process: { _ in Process() }, refreshVoice: { voiceCode.withLock { $0 } },
        readIntegrations: { _ in .success([]) }, runProcess: { _ in })
    defer { supervisor.stop() }
    await supervisor.start()
    try await eventually { supervisor.failures.contains { $0.id == "voiceRefresh" } }
    await supervisor.perform(.voiceExport) { 1 }
    await supervisor.perform(.voiceImport) { -1 }
    #expect(supervisor.isBroken)
    #expect(
        supervisor.failures.contains {
            $0.id == "voiceImport" && $0.reason == "Life couldn't import these recordings." && $0.canDismiss
                && !$0.canRetry
        })
    #expect(
        supervisor.failures.contains {
            $0.id == "voiceExport" && $0.reason == "Life couldn't export these recordings." && $0.canDismiss
        })
    #expect(
        supervisor.failures.contains {
            $0.id == "voiceRefresh" && $0.reason == "Life couldn't refresh voice." && $0.canRetry
        })
    #expect(supervisor.failures.filter { $0.id.hasPrefix("voice") }.count == 3)
    voiceCode.withLock { $0 = 0 }
    await supervisor.retry("voiceRefresh")
    #expect(!supervisor.failures.contains { $0.id == "voiceRefresh" })
    #expect(supervisor.failures.contains { $0.id == "voiceExport" && !$0.canRetry })
    // Its place already holds something: what to do, and no "Try again", which can't work.
    await supervisor.perform(.voiceExport) { 3 }
    await supervisor.perform(.voiceImport) { 3 }
    #expect(
        supervisor.failures.filter { !$0.canRetry && $0.canDismiss }.map(\.reason) == [
            "Choose an empty folder.", "This computer already has recordings.",
        ])
    await supervisor.perform(.voiceExport) { 1 }
    #expect(supervisor.failures.contains { $0.reason == "Life couldn't export these recordings." })
    await supervisor.perform(.voiceImport) { 0 }
    #expect(supervisor.failures.map(\.id) == ["voiceExport"])
    await supervisor.perform(.voiceExport) { 0 }
    #expect(!supervisor.isBroken)
}

@MainActor @Test("S6 supervisor loads menu-bar handoffs, acknowledges them immediately, and flags the menu bar icon")
func supervisorAcknowledgesHandoffsAndFlagsMenuBar() async throws {
    let ready = try answer(wanted: [])
    let handoff = ComputerHandoff(
        id: "setup:backup",
        title: "Set up backup",
        detail: "Choose a backup location",
        action: .setupPage(page: "backup"),
        requestedAt: "2026-12-18T14:00:00.000Z",
        acknowledgedAt: nil
    )
    let ackedIds = TestValue<[String]>([])
    let openedIds = TestValue<[String]>([])
    let dismissedIds = TestValue<[String]>([])
    let current = TestValue<[ComputerHandoff]>([handoff])
    let supervisor = Supervisor(
        readInfo: { .success(ready) },
        process: { _ in Process() },
        refreshVoice: { 0 },
        readIntegrations: { _ in .success([]) },
        readHandoffs: { _, after, waitMs in
            if after != nil && waitMs > 0 {
                try? await Task.sleep(for: .seconds(60))
                return .failure(.unreachable)
            }
            return .success(ComputerHandoffsReply(handoffs: current.value, version: "v1"))
        },
        ackHandoffs: { _, ids in
            ackedIds.value.append(contentsOf: ids)
            return true
        },
        openHandoffAction: { _, id in
            openedIds.value.append(id)
            return true
        },
        dismissHandoffAction: { _, id in
            dismissedIds.value.append(id)
            current.value.removeAll { $0.id == id }
            return true
        },
        runProcess: { _ in }
    )
    defer { supervisor.stop() }
    await supervisor.start()
    #expect(supervisor.handoffs.map(\.id) == ["setup:backup"])
    #expect(supervisor.handoffs.first?.acknowledgedAt != nil)
    #expect(ackedIds.value == ["setup:backup"])
    #expect(supervisor.isBroken)
    await supervisor.openHandoff("setup:backup")
    #expect(openedIds.value == ["setup:backup"])
    await supervisor.dismissHandoff("setup:backup")
    #expect(dismissedIds.value == ["setup:backup"])
    #expect(supervisor.handoffs.isEmpty)
    #expect(!supervisor.isBroken)
}

/// Real processes take real time.
@MainActor private func soon(_ condition: () -> Bool) async throws {
    for _ in 0..<500 {
        if condition() { return }
        try await Task.sleep(for: .milliseconds(20))
    }
    #expect(condition())
}

@MainActor
@Test("mac-updates-voice-drain: a finished voice refresh lets an update start, and a failed one is tried again")
func voiceRefreshEndsAndRetries() async throws {
    let delays = Delays()
    let ready = try answer(wanted: [["gateway"], ["archive"]])
    let code = TestValue<Int32>(1)
    var refreshes = 0
    var sleepers: [Process] = []
    let supervisor = Supervisor(
        readInfo: { .success(ready) },
        process: { args in
            let process = sleepingServices(args)
            guard args.first != "memory" else { return process }
            sleepers.append(process)
            return process
        },
        refreshVoice: {
            refreshes += 1
            return code.value
        }, delay: delays.wait, readIntegrations: { _ in .success([]) },
        readHandoffs: { _, _, _ in .failure(.unreachable) }, handoffDelay: delays.wait)
    defer { supervisor.stop() }
    await supervisor.start()
    try await soon { supervisor.canDrain }
    #expect(refreshes == 1)
    code.value = 0
    await supervisor.refresh()
    try await soon { refreshes == 2 && supervisor.canDrain }
    #expect(!supervisor.failures.contains { $0.id == "voiceRefresh" })
    await supervisor.refresh()
    #expect(refreshes == 2)
    #expect(await supervisor.drainForUpdate())
    #expect(sleepers.allSatisfy { !$0.isRunning })
    // The update was refused after the drain: Life starts again, voice's stopped jobs with it.
    await supervisor.start()
    try await soon { refreshes == 3 && supervisor.canDrain }
}

@MainActor
@Test("mac-startup-admission: gateway launches before admission, non-gateway workers wait for admission to succeed")
func startupAdmissionBarrierKeepsGatewayAliveAndGatesWorkers() async throws {
    let delays = Delays()
    let ready = try answer(wanted: [["gateway"], ["archive"], ["watch"]])
    let admitCode = TestValue<Int32>(1)
    var infoReads = 0
    var launched: [[String]] = []
    let supervisor = Supervisor(
        admitStartup: { admitCode.value },
        startGatewayBeforeAdmission: true,
        readInfo: {
            infoReads += 1
            return .success(ready)
        },
        process: { args in
            launched.append(args)
            return Process()
        },
        refreshVoice: { 0 },
        delay: delays.wait,
        readIntegrations: { _ in .success([]) },
        runProcess: { _ in /* no-op */ }
    )
    defer { supervisor.stop() }
    await supervisor.start()
    try await eventually { delays.seconds == [1] }
    // On admission failure: ONLY gateway launched (for diagnostic minimal mode), readInfo never ran, no workers started.
    #expect(launched == [["gateway"]])
    #expect(infoReads == 0)
    #expect(supervisor.helperFailure != nil)

    // Once admission succeeds on retry: readInfo runs, gateway is NOT restarted, and archive + watch launch.
    admitCode.value = 0
    delays.advance()
    try await eventually { infoReads == 1 }
    #expect(supervisor.helperFailure == nil)
    #expect(launched.filter { $0 == ["gateway"] }.count == 1)
    #expect(launched.contains(["archive"]))
    #expect(launched.contains(["watch"]))
}

@MainActor
@Test(
    "mac-startup-admission-gateway-retry: a pre-admission gateway launch failure backs off and retries before info is loaded"
)
func preAdmissionGatewayFailureRetries() async throws {
    let delays = Delays()
    let time = TestValue(Date(timeIntervalSince1970: 100))
    let ready = try answer(wanted: [["gateway"], ["archive"]])
    let gatewayFails = TestValue(true)
    var gatewayAttempts = 0
    let supervisor = Supervisor(
        admitStartup: { 0 },
        startGatewayBeforeAdmission: true,
        readInfo: { .success(ready) },
        process: { args in
            if args == ["gateway"] { gatewayAttempts += 1 }
            return Process()
        },
        refreshVoice: { 0 },
        delay: delays.wait,
        readIntegrations: { _ in .success([]) },
        now: { time.value },
        runProcess: { _ in
            if gatewayAttempts == 1 && gatewayFails.value { throw HelperReadFailure.start }
        }
    )
    defer { supervisor.stop() }
    await supervisor.start()
    // Pre-admission gateway launch failure scheduled a default 5s backoff retry (did not wedge with a dead process).
    #expect(gatewayAttempts == 1)
    #expect(delays.seconds.contains(5))
    gatewayFails.value = false
    time.value = time.value.addingTimeInterval(5)
    delays.advance()
    try await eventually { gatewayAttempts == 2 }
    #expect(gatewayAttempts == 2)
}

@MainActor
@Test(
    "mac-frozen-restart-unblocks-hung-read: restart() cancels an in-flight readInfo and resumes waiters instead of deadlocking"
)
func restartRecoversFromHungReadInfo() async throws {
    let ready = try answer(wanted: [["gateway"]])
    let firstReadStarted = TestValue(false)
    let firstReadCancelled = TestValue(false)
    let reads = TestValue(0)
    let supervisor = Supervisor(
        readInfo: {
            reads.value += 1
            if reads.value == 1 {
                firstReadStarted.value = true
                do {
                    try await Task.sleep(for: .seconds(60))
                } catch {
                    firstReadCancelled.value = true
                    return .failure(.unreachable)
                }
            }
            return .success(ready)
        },
        process: { _ in Process() },
        refreshVoice: { 0 },
        readIntegrations: { _ in .success([]) },
        readHandoffs: { _, _, _ in .failure(.unreachable) },
        runProcess: { _ in }
    )
    defer { supervisor.stop() }

    let initialTask = Task { await supervisor.start() }
    try await eventually { firstReadStarted.value }

    // A second refresh queues behind the hung read; restart() must resume it and recover cleanly.
    let waiterDone = TestValue(false)
    let waiterTask = Task {
        await supervisor.refresh()
        waiterDone.value = true
    }
    await Task.yield()

    await supervisor.restart()
    #expect(firstReadCancelled.value)
    #expect(reads.value >= 2)
    #expect(supervisor.info != nil)
    #expect(!supervisor.isFrozen)
    try await eventually { waiterDone.value }
    await initialTask.value
    await waiterTask.value
}

@MainActor
@Test("mac-update-holds-nightly: isUpdateActive skips starting nightly and runs it once update ends")
func updateHoldsNightlyUntilFinished() async throws {
    var time = Date(timeIntervalSince1970: 100)
    var fire: (@MainActor () -> Void)?
    var nightlyRuns = 0
    let ready = try answer(wanted: [])
    let supervisor = Supervisor(
        readInfo: { .success(ready) },
        process: { args in
            if args == ["memory", "nightly"] { nightlyRuns += 1 }
            return Process()
        },
        refreshVoice: { 0 }, readIntegrations: { _ in .success([]) }, now: { time }, runProcess: { _ in },
        makeTimer: { interval, callback in
            fire = callback
            return Timer(timeInterval: interval, repeats: true) { _ in }
        })
    defer { supervisor.stop() }
    await supervisor.start()
    #expect(nightlyRuns == 1)

    // While an accepted update is active, due nightly ticks are skipped.
    supervisor.isUpdateActive = true
    time += 1800
    let timerFire = try #require(fire)
    timerFire()
    #expect(nightlyRuns == 1)

    // Clearing isUpdateActive runs the deferred due nightly immediately.
    supervisor.isUpdateActive = false
    #expect(nightlyRuns == 2)
}

@MainActor
@Test("mac-update-drain-blocker: drainBlocker exposes closed busy reasons")
func drainBlockerReportsClosedReasons() async throws {
    let info = TestValue(try answer(wanted: [["gateway"]], importRunning: true))
    let handoffs = TestValue<[ComputerHandoff]>([])
    let supervisor = Supervisor(
        readInfo: { .success(info.value) },
        process: sleepingServices, refreshVoice: { 0 }, readIntegrations: { _ in .success([]) },
        readHandoffs: { _, after, waitMs in
            if after != nil && waitMs > 0 {
                try? await Task.sleep(for: .seconds(60))
                return .failure(.unreachable)
            }
            return .success(ComputerHandoffsReply(handoffs: handoffs.value, version: "v1"))
        },
        ackHandoffs: { _, _ in true })
    defer { supervisor.stop() }
    await supervisor.start()
    #expect(supervisor.drainBlocker == "import")

    info.value = try answer(wanted: [["gateway"]], importRunning: false)
    handoffs.value = [
        ComputerHandoff(
            id: "setup:backup", title: "Save key", detail: "Save it", action: .setupPage(page: "backup"),
            requestedAt: "2026-12-27T00:00:00.000Z", acknowledgedAt: "2026-12-27T00:00:01.000Z")
    ]
    await supervisor.refresh()
    #expect(supervisor.drainBlocker == "ownerStep")

    handoffs.value = []
    await supervisor.refresh()
    try await soon { supervisor.canDrain }
    #expect(supervisor.drainBlocker == nil)
}
