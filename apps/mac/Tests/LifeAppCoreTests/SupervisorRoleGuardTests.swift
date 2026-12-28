import Foundation
import LifeAppWire
import LifeWire
import Testing
@testable import LifeAppCore

@MainActor @Suite struct SupervisorRoleGuardTests {
    private func makeSupportDir() throws -> URL {
        let dir = URL.temporaryDirectory.appending(path: "life-role-test-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir
    }

    private func writeMarker(_ name: String, under root: URL) throws {
        let url = root.appending(path: name)
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try Data("{}".utf8).write(to: url)
    }

    @Test("mac-role-files: satellite/config.json wins over move-parked.json, and neither means host")
    func macRoleFromFiles() throws {
        let root = try makeSupportDir()
        defer { try? FileManager.default.removeItem(at: root) }

        #expect(MacRole.at(root) == .host)
        try writeMarker("move-parked.json", under: root)
        #expect(MacRole.at(root) == .parked)
        try writeMarker("satellite/config.json", under: root)
        #expect(MacRole.at(root) == .helper)
        try FileManager.default.removeItem(at: root.appending(path: "move-parked.json"))
        #expect(MacRole.at(root) == .helper)
        try FileManager.default.removeItem(at: root.appending(path: "satellite/config.json"))
        #expect(MacRole.at(root) == .host)
    }

    @Test("role-guard-start-paths: host starts processes; helper and parked never launch any across all entry points")
    func roleGuardCoversAllStartPaths() async throws {
        let hostInfo = try answer(started: true, paired: true, wanted: [["gateway"], ["archive"]])
        for role in [MacRole.host, .helper, .parked] {
            var admits = 0
            var infoReads = 0
            var launched: [[String]] = []
            var voiceRefreshes = 0
            var integrationReads = 0

            let supervisor = Supervisor(
                role: { role },
                admitStartup: {
                    admits += 1
                    return 0
                },
                startGatewayBeforeAdmission: true,
                readInfo: {
                    infoReads += 1
                    return .success(hostInfo)
                },
                process: { args in
                    launched.append(args)
                    let p = Process()
                    p.executableURL = URL(filePath: "/usr/bin/true")
                    return p
                },
                refreshVoice: {
                    voiceRefreshes += 1
                    return 0
                },
                delay: { _ in
                    try await Task.sleep(for: .seconds(3600))
                },
                readIntegrations: { _ in
                    integrationReads += 1
                    return .success([])
                },
                readHandoffs: { _, _, waitMs in
                    if waitMs > 0 { try? await Task.sleep(for: .milliseconds(waitMs)) }
                    return .success(ComputerHandoffsReply(handoffs: [], version: "0"))
                },
                handoffDelay: { _ in
                    try await Task.sleep(for: .seconds(3600))
                },
                runProcess: { _ in
                    // stubbed: we assert on `launched` without spawning real child processes
                })
            defer { supervisor.stop() }

            await supervisor.start()
            await supervisor.retry("app")
            await supervisor.retry("gateway")
            await supervisor.retry("nightly")
            await supervisor.retry(Supervisor.Operation.voiceRefresh.rawValue)
            await supervisor.restart()
            await supervisor.resumeFromMove()
            supervisor.willSleep()
            await supervisor.didWake()
            supervisor.checkHeartbeat()

            if role == .host {
                #expect(admits > 0)
                #expect(infoReads > 0)
                #expect(launched.contains(["gateway"]))
                #expect(launched.contains(["archive"]))
                #expect(launched.contains(["memory", "nightly"]))
                #expect(voiceRefreshes > 0)
                #expect(integrationReads > 0)
            } else {
                #expect(admits == 0, "role \(role) must not run admit")
                #expect(infoReads == 0, "role \(role) must not run app info")
                #expect(launched.isEmpty, "role \(role) must not launch any host process, got \(launched)")
                #expect(voiceRefreshes == 0, "role \(role) must not refresh voice")
                #expect(integrationReads == 0, "role \(role) must not read host integrations")
                #expect(!supervisor.isFrozen)
                #expect(!supervisor.isBroken)
            }
        }
    }

    @Test("menu-route-repro: opening setup on a helper with parked data never launches gateway or admit")
    func menuRouteReproNeverStartsHostOnHelper() async throws {
        let root = try makeSupportDir()
        defer { try? FileManager.default.removeItem(at: root) }
        try writeMarker("satellite/config.json", under: root)
        try writeMarker("move-parked.json", under: root)

        var admits = 0
        var infoReads = 0
        var launched: [[String]] = []
        var hostCommands: [[String]] = []

        let supervisor = Supervisor(
            role: { MacRole.at(root) },
            admitStartup: {
                admits += 1
                return 1
            },
            startGatewayBeforeAdmission: true,
            readInfo: {
                infoReads += 1
                return .failure(.unreachable)
            },
            process: { args in
                launched.append(args)
                return Process()
            },
            refreshVoice: { 0 },
            delay: { _ in try await Task.sleep(for: .seconds(3600)) },
            runProcess: { _ in })
        defer { supervisor.stop() }

        let defaults = try #require(UserDefaults(suiteName: "life.role.repro.\(UUID().uuidString)"))
        let host = SetupHost(
            progress: SetupProgress { _ in (0, "", "") },
            run: { args, _ in
                hostCommands.append(args)
                return (0, "{}", "")
            },
            stream: { args, _ in
                hostCommands.append(args)
                return 0
            },
            computer: {
                hostCommands.append(["computer"])
                return .failure(.unreachable)
            },
            languageMode: { _, _ in .failure(.unreachable) },
            icloudAccounts: { "" },
            open: { _ in },
            activate: {},
            closeWindow: {},
            signIn: { _, _, _, _ in },
            qrImage: { _ in nil },
            defaults: defaults,
            sleep: { _ in try await Task.sleep(for: .seconds(3600)) })

        // Reproduces clicking a host menu row -> SetupWindow.show -> setup.start() / setup.refresh() -> supervisor.refresh().
        let setup = Setup(supervisor: supervisor, step: .agents, host: host)
        defer { setup.pause() }
        await setup.start()
        await setup.refresh()
        await supervisor.retry("app")

        #expect(admits == 0)
        #expect(infoReads == 0)
        #expect(launched.isEmpty)
        #expect(hostCommands.isEmpty)
        #expect(supervisor.failures.isEmpty)
    }

    @Test("host-becomes-helper-live: flipping to helper while running retires host processes and blocks further starts")
    func hostBecomesHelperWhileRunning() async throws {
        let root = try makeSupportDir()
        defer { try? FileManager.default.removeItem(at: root) }

        let hostInfo = try answer(started: true, paired: true, wanted: [["gateway"], ["archive"]])
        var spawned: [Process] = []
        var launched: [[String]] = []
        var admits = 0

        let supervisor = Supervisor(
            role: { MacRole.at(root) },
            admitStartup: {
                admits += 1
                return 0
            },
            startGatewayBeforeAdmission: true,
            readInfo: { .success(hostInfo) },
            process: { args in
                launched.append(args)
                let p = Process()
                if args.first == "memory" {
                    p.executableURL = URL(filePath: "/usr/bin/true")
                } else {
                    p.executableURL = URL(filePath: "/bin/sleep")
                    p.arguments = ["60"]
                }
                spawned.append(p)
                return p
            },
            refreshVoice: { 0 },
            delay: { _ in try await Task.sleep(for: .seconds(3600)) },
            readIntegrations: { _ in .success([]) },
            readHandoffs: { _, _, waitMs in
                if waitMs > 0 { try? await Task.sleep(for: .milliseconds(waitMs)) }
                return .success(ComputerHandoffsReply(handoffs: [], version: "0"))
            },
            handoffDelay: { _ in try await Task.sleep(for: .seconds(3600)) })
        defer {
            supervisor.stop()
            for p in spawned where p.isRunning { p.terminate() }
        }

        await supervisor.start()
        #expect(admits == 1)
        #expect(launched.contains(["gateway"]))
        #expect(launched.contains(["archive"]))
        let runningBefore = spawned.filter { $0.arguments == ["60"] }
        #expect(runningBefore.count == 2)
        #expect(runningBefore.allSatisfy { $0.isRunning })

        // Pair as helper while Life is running.
        try writeMarker("satellite/config.json", under: root)
        let countBefore = launched.count
        let admitsBefore = admits

        await supervisor.refresh()
        await supervisor.retry("gateway")
        await supervisor.restart()
        await supervisor.didWake()
        supervisor.checkHeartbeat()

        try await eventually { runningBefore.allSatisfy { !$0.isRunning } }
        #expect(launched.count == countBefore)
        #expect(admits == admitsBefore)
        #expect(supervisor.failures.isEmpty)
        #expect(!supervisor.isFrozen)
        #expect(!supervisor.isBroken)
    }

    @Test("parked-unpark-flow: parked Mac starts nothing until move resume or move restore removes move-parked.json")
    func parkedResumeAndRestoreStartHostOnlyAfterUnpark() async throws {
        let root = try makeSupportDir()
        defer { try? FileManager.default.removeItem(at: root) }
        let parkedFile = root.appending(path: "move-parked.json")
        try writeMarker("move-parked.json", under: root)

        let hostInfo = try answer(started: true, paired: true, wanted: [["gateway"], ["archive"]])
        var admits = 0
        var launched: [[String]] = []

        let supervisor = Supervisor(
            role: { MacRole.at(root) },
            admitStartup: {
                admits += 1
                return 0
            },
            startGatewayBeforeAdmission: true,
            readInfo: { .success(hostInfo) },
            process: { args in
                launched.append(args)
                return Process()
            },
            refreshVoice: { 0 },
            delay: { _ in try await Task.sleep(for: .seconds(3600)) },
            readIntegrations: { _ in .success([]) },
            readHandoffs: { _, _, waitMs in
                if waitMs > 0 { try? await Task.sleep(for: .milliseconds(waitMs)) }
                return .success(ComputerHandoffsReply(handoffs: [], version: "0"))
            },
            handoffDelay: { _ in try await Task.sleep(for: .seconds(3600)) },
            runProcess: { _ in })
        defer { supervisor.stop() }

        @MainActor final class Box { var resumeShouldSucceed = false }
        let box = Box()
        let defaults = try #require(UserDefaults(suiteName: "life.parked.unpark.\(UUID().uuidString)"))
        let host = SetupHost(
            progress: SetupProgress { _ in (0, "", "") },
            run: { args, _ in
                if args == ["move", "resume"] {
                    guard box.resumeShouldSucceed else {
                        return (1, #"{"ok":false,"error":"still parked"}"#, "")
                    }
                    try? FileManager.default.removeItem(at: parkedFile)
                    return (0, #"{"ok":true}"#, "")
                }
                return (0, "{}", "")
            },
            stream: { _, _ in 0 },
            streamInput: { args, _, line in
                if args.prefix(2) == ["move", "restore"] {
                    try? FileManager.default.removeItem(at: parkedFile)
                    line(#"{"ok":true}"#)
                    return 0
                }
                return 0
            },
            computer: { .failure(.unreachable) },
            languageMode: { _, _ in .failure(.unreachable) },
            icloudAccounts: { "" },
            open: { _ in },
            activate: {},
            closeWindow: {},
            signIn: { _, _, _, _ in },
            qrImage: { _ in nil },
            defaults: defaults,
            sleep: { _ in try await Task.sleep(for: .seconds(3600)) })

        let setup = Setup(supervisor: supervisor, step: .move, host: host)
        defer { setup.pause() }
        #expect(setup.effectiveMoveMode == .resting)

        // While parked, supervisor.start() and failed resumeMove() launch zero host processes.
        await supervisor.start()
        await setup.resumeMove()
        #expect(admits == 0)
        #expect(launched.isEmpty)

        // Once move resume removes move-parked.json, host services start normally.
        box.resumeShouldSucceed = true
        await setup.resumeMove()
        #expect(MacRole.at(root) == .host)
        #expect(admits == 1)
        #expect(launched.contains(["gateway"]))
        #expect(launched.contains(["archive"]))

        // Re-park and verify restoreMove() removes move-parked.json before resumeFromMove() starts host services.
        try writeMarker("move-parked.json", under: root)
        await supervisor.refresh()
        let admitsAfterRepark = admits
        let launchedAfterRepark = launched.count
        setup.moveFolder = "/tmp/sample-backup"
        let ok = await setup.restoreMove(key: "sample-recovery-key")
        #expect(ok)
        #expect(MacRole.at(root) == .host)
        #expect(admits > admitsAfterRepark)
        #expect(launched.count > launchedAfterRepark)
    }
}
