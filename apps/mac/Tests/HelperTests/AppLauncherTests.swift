import Foundation
import LifeAppCore
import LifeAppWire
import MacRecovery
import Testing
@testable import LifeApp

@MainActor
struct AppLauncherTests {
    @Test func stalledLaunchReleasesTheResponderAndIgnoresLateSuccess() async {
        let (stream, continuation) = AsyncStream<Bool>.makeStream()
        let result = await RunningLife.requestRelaunch(timeout: .milliseconds(20)) {
            for await ready in stream { return ready }
            return false
        }
        #expect(result == false)
        continuation.yield(true)
        continuation.finish()
        var launches = 0
        let retry = await RunningLife.requestRelaunch(timeout: .milliseconds(50)) {
            launches += 1
            if launches == 1 {
                do { try await Task.sleep(for: .seconds(10)) } catch { return false }
            }
            return true
        }
        #expect(launches == 2)
        #expect(retry == true)
        #expect(!RunningLife.answersLaunch(isQuitting: false))
        let duplicate = await RunningLife.requestRelaunch { true }
        #expect(duplicate == nil)
        RunningLife.cancelRelaunch()
        #expect(RunningLife.answersLaunch(isQuitting: false))
        launches = 0
        let failed = await RunningLife.requestRelaunch {
            launches += 1
            return false
        }
        #expect(failed == false)
        #expect(launches == 2)
    }

    @Test func onlyCurrentTapsSurvive() throws {
        let file = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: file) }
        let tap = Data(#"{"id":"42bfdd56-e481-4a46-8546-eaeebcd3fd20","approval":"mac","at":100000}"#.utf8)
        try tap.write(to: file)
        #expect(StorageConverting.pending(at: file, since: 0, now: 99_000) != nil)
        for (start, now) in [(100_001, 101_000), (0, 161_000), (0, 80_000)] {
            try tap.write(to: file)
            #expect(StorageConverting.pending(at: file, since: Int64(start), now: Int64(now)) == nil)
            #expect(!FileManager.default.fileExists(atPath: file.path))
        }
        try Data("bad".utf8).write(to: file)
        #expect(StorageConverting.pending(at: file, since: 0, now: 100_000) == nil)
        #expect(!FileManager.default.fileExists(atPath: file.path))
    }

    @Test func launchAndReopen() async throws {
        let host = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
        let client = host.appending(path: "Contents/Helpers/Life.app", directoryHint: .isDirectory)
        var launcher = AppLauncher(host: host, system: .init(majorVersion: 26, minorVersion: 5, patchVersion: 0))
        var deliveries: [[URL]] = []
        launcher.launch = { app, links, _ in
            #expect(app == client)
            deliveries.append(links)
        }
        #expect(await launcher.openOrFocusApp(role: .host, updates: nil) == false)
        try FileManager.default.createDirectory(at: client, withIntermediateDirectories: true)
        defer { do { try FileManager.default.removeItem(at: host) } catch { Issue.record(error) } }
        let life = try #require(URL(string: "life://thread"))
        let setup = try #require(URL(string: "life-setup://pair"))
        #expect(await launcher.openOrFocusApp(links: [life, setup], role: .host, updates: nil))
        #expect(await launcher.openOrFocusApp(role: .helper, updates: nil))
        #expect(await launcher.openOrFocusApp(links: [life], role: .host, updates: nil))
        #expect(await launcher.openOrFocusApp(role: .parked, updates: nil) == false)
        let live = UpdateSession(root: host)
        live.status.phase = "failed"
        #expect(await launcher.openOrFocusApp(role: .host, updates: live) == false)
        var older = AppLauncher(host: host, system: .init(majorVersion: 26, minorVersion: 4, patchVersion: 9))
        older.launch = launcher.launch
        #expect(await older.openOrFocusApp(role: .host, updates: nil) == false)
        #expect(deliveries == [[life], [], [life]])
        launcher.launch = { _, _, _ in throw CocoaError(.fileReadCorruptFile) }
        #expect(await launcher.openOrFocusApp(role: .host, updates: nil) == false)
        #expect(launcher.problem.title == "The Life app didn't open")
        #expect(older.problem.detail.contains("macOS 26.4"))
        try FileManager.default.removeItem(at: client)
        #expect(launcher.problem.title == "The Life app is missing")
    }

    @Test("window-back-after-unattended-update: behind what is in front, and never on a paused Life")
    func reopensBehind() async throws {
        let host = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
        var launcher = AppLauncher(host: host, system: .init(majorVersion: 27, minorVersion: 0, patchVersion: 0))
        try FileManager.default.createDirectory(at: launcher.client, withIntermediateDirectories: true)
        defer { do { try FileManager.default.removeItem(at: host) } catch { Issue.record(error) } }
        var activated: [Bool] = []
        launcher.launch = { _, links, activates in
            #expect(links.isEmpty)
            activated.append(activates)
        }
        await launcher.reopen(role: .parked)
        await launcher.reopen(role: .helper)
        #expect(activated == [false])
    }

    @Test func coldLaunchReadsRecoveryBeforeHeartbeat() async throws {
        let root = URL.temporaryDirectory.appending(path: UUID().uuidString).resolvingSymlinksInPath()
        try Files.prepare(root)
        defer { Files.remove(root) }
        var launcher = AppLauncher(host: root, system: .init(majorVersion: 27, minorVersion: 0, patchVersion: 0))
        try FileManager.default.createDirectory(at: launcher.client, withIntermediateDirectories: true)
        var launches = 0
        launcher.launch = { _, _, _ in launches += 1 }
        let tx = Transaction(
            id: UUID(), old: "1.0", target: "2.0", shape: "", started: 100, phase: .failed, since: 200)
        try Files.save(tx, root.appending(path: "transaction.json"))
        Transaction.heal(root: root)
        let session = UpdateSession(root: root)
        session.status.current = tx.old
        #expect(session.status.phase == "current")
        #expect(await launcher.openOrFocusApp(role: .host, updates: session) == false)
        #expect(launches == 0)
        session.markFailureCleared(
            attemptId: tx.id.uuidString.lowercased(), phase: tx.phase.rawValue, target: tx.target, reason: nil,
            dataState: nil, at: tx.since)
        #expect(await launcher.openOrFocusApp(role: .host, updates: session))
        #expect(launches == 1)
    }

    @Test func secondLaunchForegroundsOtherCopyWithoutSharingLinks() async throws {
        let source = URL(filePath: "/Applications/Life.app")
        let other = URL(filePath: "/Other/Life.app")
        let links = [try #require(URL(string: "life://thread")), try #require(URL(string: "life-setup://pair"))]
        var deliveries: [[URL]] = []
        var requests = 0
        for holder in [other, source] {
            await RunningLife.forward(links, to: holder, from: source) { app, urls in
                #expect(app == source)
                deliveries.append(urls)
            } foreground: {
                requests += 1
            }
        }
        #expect(requests == 1)
        #expect(deliveries == [links])
    }

    @Test func helperDoesNotStartHost() {
        for role in [MacRole.helper, .parked, .host] {
            var host = false
            var manual = false
            role.start(host: { host = true }, manualUpdates: { manual = true })
            #expect(host == (role == .host))
            #expect(manual == (role != .host))
        }
    }

    @Test func quitOnlyThisCopy() {
        let launcher = AppLauncher(host: URL(filePath: "/Applications/Life.app"))
        var ended: [URL] = []
        launcher.quit([URL(filePath: "/Other/Life.app"), launcher.client], location: { $0 }) { ended.append($0) }
        #expect(ended == [launcher.client])
    }
}
