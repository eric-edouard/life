import Foundation
import LifeAppWire
import Testing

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
    #expect(condition())
}

func setupCatalog() throws -> SetupCatalog {
    let file = URL(filePath: #filePath).deletingLastPathComponent()
        .appending(path: "../../../../apps/voice/fixtures/wire/life/life_app.json").standardized
    return try JSONDecoder().decode(Info.self, from: Data(contentsOf: file)).setup
}

func infoResult(_ info: Info?) -> Result<Info, HelperReadFailure> {
    info.map { .success($0) } ?? .failure(.unreachable)
}

func answer(
    started: Bool = true, paired: Bool = true, login: Bool = false, wanted: [[String]] = [["archive"]],
    fingerprint: String = "initial", gateway: String = "initial"
) throws -> Info {
    let commands = String(decoding: try JSONEncoder().encode(wanted), as: UTF8.self)
    let setup = String(decoding: try JSONEncoder().encode(try setupCatalog()), as: UTF8.self)
    return
        try JSONDecoder().decode(
            Info.self,
            from: Data(
                """
                {"started":\(started),"phonePaired":\(paired),"nightlyEveryMinutes":30,"restartAfterSeconds":5,
                 "supervised":\(commands),"status":{"url":"http://invalid.test/","key":"made-up"},
                 "openAtLogin":\(login),"updateChecks":false,"settingsFingerprint":"\(fingerprint)","gatewayFingerprint":"\(gateway)",
                 "setup":\(setup)}
                """.utf8))
}

@MainActor private final class TestValue<Value> {
    var value: Value
    init(_ value: Value) { self.value = value }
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
        "mac-supervisor-crash-loop, mac-failure-visible-crash-loop, mac-helper-startup-recovers, helper-launch-failure-backs-off, supervisor-relaunch-failure: refresh cannot bypass a launch failure's pending command retry"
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
            }, refreshVoice: {}, delay: delays.wait, readIntegrations: { _ in .success([]) }, now: { time },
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
        await supervisor.retry("archive")
        #expect(!supervisor.failures.contains { $0.id == "archive" })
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
            refreshVoice: {}, delay: delays.wait, readIntegrations: { _ in .success([]) }, now: { time },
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
            readInfo: { result.value }, process: { _ in Process() }, refreshVoice: {},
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
            .appending(path: "../../../../apps/voice/fixtures/wire/life/status_integrations.json").standardized
        let rows = try JSONDecoder.life().decode([Integration].self, from: Data(contentsOf: file))
        let result = TestValue<Result<[Integration], HelperReadFailure>>(.success(rows))
        let supervisor = Supervisor(
            readInfo: { .success(ready) }, process: { _ in Process() }, refreshVoice: {},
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
        let broken = try JSONDecoder.life().decode(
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
            }, refreshVoice: {},
            readIntegrations: { _ in .success([]) })
        defer { supervisor.stop(); gate.finish() }
        let first = Task { await supervisor.refresh() }
        try await eventually { reads == 1 }
        await supervisor.restart()
        gate.yield(try answer())
        await first.value
        #expect(reads == 2 && supervisor.info?.started == false)
    }

    @Test(
        "settings-open-at-login-live, settings-switches-preserve-config: hooks and desired commands follow fresh answers"
    )
    func settingsHooksAndCommands() async throws {
        let info = TestValue(try answer(login: true, wanted: [["gateway"], ["desk"]]))
        var applied: [Bool] = []
        var launched: [[String]] = []
        var voice = 0
        let supervisor = Supervisor(
            readInfo: { .success(info.value) },
            process: { args in
                launched.append(args); return Process()
            },
            refreshVoice: { voice += 1 }, readIntegrations: { _ in .success([]) }, runProcess: { _ in })
        supervisor.onOpenAtLogin = { applied.append($0) }
        var first = 0
        supervisor.onFirstInfo = { _ in first += 1 }
        defer { supervisor.stop() }
        await supervisor.start()
        info.value = try answer(login: false, wanted: [["gateway"]], fingerprint: "changed", gateway: "changed")
        await supervisor.refresh()
        info.value = try answer(login: false, wanted: [["gateway"], ["desk"]], fingerprint: "again", gateway: "again")
        await supervisor.refresh()
        try await eventually { voice == 3 }
        #expect(applied == [true, false] && first == 1)
        #expect(launched.filter { $0 == ["gateway"] }.count == 3)
        #expect(launched.filter { $0 == ["desk"] }.count == 2)
        #expect(launched.filter { $0 == ["memory", "nightly"] }.count == 1)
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
        refreshVoice: {}, readIntegrations: { _ in .success([]) },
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
