import Foundation
import Testing
@testable import LifeApp

@MainActor
struct AppLauncherTests {
    @Test func launchAndReopen() async throws {
        let host = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
        let client = host.appending(path: "Contents/Helpers/Life.app", directoryHint: .isDirectory)
        var launcher = AppLauncher(host: host, system: .init(majorVersion: 26, minorVersion: 5, patchVersion: 0))
        var deliveries: [[URL]] = []
        launcher.launch = { app, links in
            #expect(app == client)
            deliveries.append(links)
        }
        #expect(await launcher.openOrFocusApp(role: .host, updatePhase: nil) == false)
        try FileManager.default.createDirectory(at: client, withIntermediateDirectories: true)
        defer { do { try FileManager.default.removeItem(at: host) } catch { Issue.record(error) } }
        let life = try #require(URL(string: "life://thread"))
        let setup = try #require(URL(string: "life-setup://pair"))
        #expect(await launcher.openOrFocusApp(links: [life, setup], role: .host, updatePhase: nil))
        #expect(await launcher.openOrFocusApp(role: .helper, updatePhase: nil))
        #expect(await launcher.openOrFocusApp(links: [life], role: .host, updatePhase: nil))
        #expect(await launcher.openOrFocusApp(role: .parked, updatePhase: nil) == false)
        #expect(await launcher.openOrFocusApp(role: .host, updatePhase: "failed") == false)
        var older = AppLauncher(host: host, system: .init(majorVersion: 26, minorVersion: 4, patchVersion: 9))
        older.launch = launcher.launch
        #expect(await older.openOrFocusApp(role: .host, updatePhase: nil) == false)
        #expect(deliveries == [[life], [], [life]])
        launcher.launch = { _, _ in throw CocoaError(.fileReadCorruptFile) }
        #expect(await launcher.openOrFocusApp(role: .host, updatePhase: nil) == false)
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
