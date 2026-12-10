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

@MainActor private func eventually(_ condition: () -> Bool) async throws {
    for _ in 0..<1000 {
        if condition() { return }
        await Task.yield()
    }
    #expect(condition())
}

private func answer(
    started: Bool = true, paired: Bool = true, login: Bool = false, wanted: [[String]] = [["archive"]],
    fingerprint: String = "initial", gateway: String = "initial"
) throws -> Info {
    let commands = String(decoding: try JSONEncoder().encode(wanted), as: UTF8.self)
    let setup = String(decoding: try JSONEncoder().encode(SetupCatalog.builtIn), as: UTF8.self)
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

@MainActor @Suite struct SupervisorTests {
    // Regression case: mac-helper-startup-recovers (#2916).
    @Test func macHelperStartupRecoversWithBackoffAndOneLaunchHook() async throws {
        let delays = Delays()
        let ready = try answer()
        var replies: [Info?] = [nil, nil, ready, nil, ready]
        var reads = 0
        var children: [Process] = []
        var launch: [Info] = []
        let supervisor = Supervisor(
            readInfo: {
                reads += 1; return replies.removeFirst()
            },
            process: { args in
                let p = Process()
                p.executableURL = URL(fileURLWithPath: "/bin/sleep")
                p.arguments = ["60"]
                children.append(p)
                return p
            }, refreshVoice: {}, delay: delays.wait, readIntegrations: { _ in [] })
        defer { supervisor.stop() }
        supervisor.onFirstInfo = { launch.append($0) }
        await supervisor.start()
        #expect(reads == 1 && launch.isEmpty && children.isEmpty)
        try await eventually { delays.seconds == [1] }
        delays.advance()
        try await eventually { delays.seconds == [1, 2] }
        #expect(reads == 2 && launch.isEmpty)
        delays.advance()
        try await eventually { delays.seconds == [1, 2, 60] }
        #expect(reads == 3 && children.count == 2 && launch.count == 1)
        #expect(launch.first?.started == true && launch.first?.phonePaired == true)
        await supervisor.refresh()
        try await eventually { delays.seconds.last == 1 }
        #expect(supervisor.info?.started == true && launch.count == 1 && children.count == 2)
        await supervisor.refresh()
        #expect(children.count == 2 && launch.count == 1)
        supervisor.stop()
        let before = reads
        await supervisor.refresh()
        #expect(reads == before)
    }

    @Test func macHelperStartupRecoversAfterProcessLaunchFailureAndRestartReturns() async throws {
        let delays = Delays()
        let ready = try answer()
        var children: [Process] = []
        var reads = 0
        let supervisor = Supervisor(
            readInfo: {
                reads += 1; return ready
            },
            process: { _ in
                let p = Process()
                p.executableURL = URL(fileURLWithPath: children.count < 2 ? "/made-up/missing-helper" : "/bin/sleep")
                p.arguments = ["60"]
                children.append(p)
                return p
            }, refreshVoice: {}, delay: delays.wait, readIntegrations: { _ in [] })
        defer { supervisor.stop() }
        await supervisor.start()
        #expect(children.count == 2)
        await supervisor.refresh()
        #expect(children.count == 3 && children.last?.isRunning == true)
        await supervisor.refresh()
        #expect(children.count == 3)
        // Restart makes one failed read attempt and schedules recovery instead of waiting for it.
        let failing = Supervisor(readInfo: { nil }, process: { _ in Process() }, refreshVoice: {}, delay: delays.wait)
        defer { failing.stop() }
        await failing.restart()
        #expect(failing.info == nil)
    }

    @Test func macHelperStartupRecoversWithCappedRetriesAndStopsPendingReads() async throws {
        let delays = Delays()
        var reads = 0
        let supervisor = Supervisor(
            readInfo: {
                reads += 1; return nil
            }, process: { _ in Process() },
            refreshVoice: {}, delay: delays.wait)
        defer { supervisor.stop() }
        await supervisor.start()
        for expected in [1, 2, 4, 8, 16, 32, 60, 60] {
            try await eventually { delays.seconds.count == reads }
            #expect(delays.seconds.last == expected)
            delays.advance()
            let before = reads
            try await eventually { reads > before }
        }
        supervisor.stop()
        let stoppedAt = reads
        for _ in 0..<20 { await Task.yield() }
        #expect(reads == stoppedAt)
    }

    // Regression case: restart-during-refresh-rereads.
    @Test("restart-during-refresh-rereads") func restartDuringRefreshRereads() async throws {
        let stale = try answer()
        let fresh = try answer(started: false)
        let (stream, gate) = AsyncStream<Info>.makeStream()
        var reads = 0
        var launch: [Info] = []
        let supervisor = Supervisor(
            readInfo: {
                reads += 1
                if reads > 1 { return fresh }
                for await info in stream { return info }
                return nil
            },
            process: { _ in
                Issue.record("stale info must not start helpers"); return Process()
            },
            refreshVoice: {}, delay: { _ in try await Task.sleep(for: .seconds(60)) }, readIntegrations: { _ in [] })
        defer { supervisor.stop(); gate.finish() }
        supervisor.onFirstInfo = { launch.append($0) }
        let poll = Task { await supervisor.refresh() }
        try await eventually { reads == 1 }
        await supervisor.restart()
        #expect(reads == 1)
        gate.yield(stale)
        await poll.value
        #expect(reads == 2 && supervisor.info?.started == false)
        #expect(launch.count == 1 && launch.first?.started == false)
    }

    // Regression case: helper-launch-failure-backs-off.
    @Test("helper-launch-failure-backs-off") func helperLaunchFailureBacksOff() async throws {
        let delays = Delays()
        let ready = try answer()
        var reads = 0
        let supervisor = Supervisor(
            readInfo: {
                reads += 1; return ready
            },
            process: { _ in
                let p = Process()
                p.executableURL = URL(fileURLWithPath: "/made-up/missing-helper")
                return p
            }, refreshVoice: {}, delay: delays.wait, readIntegrations: { _ in [] })
        defer { supervisor.stop() }
        await supervisor.start()
        for expected in [1, 2, 4, 8, 16, 32, 60, 60] {
            try await eventually { delays.seconds.count == reads }
            #expect(delays.seconds.last == expected)
            delays.advance()
            let before = reads
            try await eventually { reads > before }
        }
    }

    // Regression case: supervisor-relaunch-failure.
    @Test("supervisor-relaunch-failure") func aCrashedHelperIsRestartedAndAFailedRelaunchIsRetried() async throws {
        let delays = Delays()
        let ready = try answer()
        var launches: [[String]] = []
        var archives = 0
        let supervisor = Supervisor(
            readInfo: { ready },
            process: { args in
                launches.append(args)
                let p = Process()
                guard args == ["archive"] else {
                    p.executableURL = URL(fileURLWithPath: "/bin/sleep"); p.arguments = ["60"]; return p
                }
                archives += 1
                // The first one ends at once (a crash), its relaunch can't start, the next one stays up.
                p.executableURL = URL(fileURLWithPath: archives == 2 ? "/made-up/missing-helper" : "/bin/sh")
                p.arguments = archives == 1 ? ["-c", "exit 1"] : ["-c", "sleep 60"]
                return p
            }, refreshVoice: {}, delay: delays.wait, readIntegrations: { _ in [] })
        defer { supervisor.stop() }
        await supervisor.start()
        // The nightly ticks at once, beside the helper commands.
        #expect(launches.contains(["memory", "nightly"]))
        // The crash waits `restartAfterSeconds`, then relaunches, which fails.
        try await eventually { delays.seconds.contains(5) }
        delays.pending.remove(at: try #require(delays.seconds.firstIndex(of: 5))).finish()
        try await eventually { archives == 2 }
        await supervisor.refresh()
        #expect(archives == 3)
    }

    @Test func macHelperStartupRecoversReportsAnUnpairedLifeToTheLaunchHook() async throws {
        let unpaired = try answer(paired: false)
        var first: Info?
        let supervisor = Supervisor(
            readInfo: { unpaired },
            process: { _ in
                let p = Process()
                p.executableURL = URL(fileURLWithPath: "/made-up/missing-helper")
                return p
            }, refreshVoice: {},
            delay: { _ in try await Task.sleep(for: .seconds(60)) }, readIntegrations: { _ in [] })
        defer { supervisor.stop() }
        supervisor.onFirstInfo = { first = $0 }
        await supervisor.start()
        #expect(first?.started == true && first?.phonePaired == false)
    }

    @Test func macHelperStartupRecoversWithoutDuplicateConcurrentReads() async throws {
        let ready = try answer(started: false, paired: false)
        let (stream, gate) = AsyncStream<Info>.makeStream()
        var reads = 0
        var hooks = 0
        let supervisor = Supervisor(
            readInfo: {
                reads += 1; if reads > 1 { return ready }; for await info in stream { return info }; return nil
            },
            process: { _ in
                Issue.record("unconfigured Life cannot start helpers"); return Process()
            },
            refreshVoice: {}, delay: { _ in try await Task.sleep(for: .seconds(60)) }, readIntegrations: { _ in [] })
        defer { supervisor.stop(); gate.finish() }
        supervisor.onFirstInfo = { info in
            hooks += 1; #expect(!info.started && !info.phonePaired)
        }
        let first = Task { await supervisor.start() }
        try await eventually { reads == 1 }
        await supervisor.refresh()
        #expect(reads == 1)
        gate.yield(ready)
        await first.value
        #expect(hooks == 1 && reads == 2)
    }
}

@MainActor @Test("settings-open-at-login-live") func loginSettingFollowsInfoChanges() async throws {
    let delays = Delays()
    let replies = try [answer(login: true), answer(login: true), answer(login: false), answer(login: true)]
    var index = 0
    var applied: [Bool] = []
    let supervisor = Supervisor(
        readInfo: {
            defer { index += 1 }; return replies[index]
        },
        process: { _ in
            let p = Process(); p.executableURL = URL(filePath: "/does/not/exist"); return p
        }, refreshVoice: {}, delay: delays.wait, readIntegrations: { _ in [] })
    supervisor.onOpenAtLogin = { applied.append($0) }
    defer { supervisor.stop() }
    await supervisor.start()
    await supervisor.refresh()
    await supervisor.refresh()
    await supervisor.refresh()
    #expect(applied == [true, false, true])
}

@MainActor @Test("settings-switches-preserve-config") func helperSetAndVoiceConfigurationFollowLiveSettings()
    async throws
{
    let delays = Delays()
    let replies = try [
        answer(wanted: [["archive"], ["desk"], ["gateway"]]),
        answer(wanted: [["archive"], ["gateway"]], fingerprint: "paused", gateway: "paused"),
        answer(wanted: [["archive"], ["desk"], ["gateway"]], fingerprint: "resumed", gateway: "resumed"),
    ]
    var index = 0
    var children: [([String], Process)] = []
    var refreshed = 0
    let supervisor = Supervisor(
        readInfo: {
            defer { index += 1 }; return replies[index]
        },
        process: { args in
            let p = Process(); p.executableURL = URL(filePath: "/bin/sleep"); p.arguments = ["60"]
            children.append((args, p)); return p
        }, refreshVoice: { refreshed += 1 }, delay: delays.wait, readIntegrations: { _ in [] })
    defer { supervisor.stop() }
    await supervisor.start()
    let archive = try #require(children.first { $0.0 == ["archive"] }?.1)
    let desk = try #require(children.first { $0.0 == ["desk"] }?.1)
    await supervisor.refresh()
    try await eventually { !desk.isRunning }
    #expect(archive.isRunning)
    await supervisor.refresh()
    #expect(children.filter { $0.0 == ["desk"] }.count == 2)
    #expect(children.filter { $0.0 == ["gateway"] }.count == 3)
    try await eventually { refreshed == 3 }
}
