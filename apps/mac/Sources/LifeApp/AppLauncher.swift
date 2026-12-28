import AppKit
import Foundation
import MacRecovery

enum MacRole {
    case host, parked, helper

    static func at(_ support: URL) -> Self {
        let files = FileManager.default
        if files.fileExists(atPath: support.appending(path: "satellite/config.json").path) { return .helper }
        return files.fileExists(atPath: support.appending(path: "move-parked.json").path) ? .parked : .host
    }

    @MainActor func start(host: () -> Void, manualUpdates: () -> Void) {
        if self == .host { host() } else { manualUpdates() }
    }
}

/// Launch Services reopens the existing instance, or starts a new one after a crash.
/// Pairing stays between the client and the authenticated host. No launch arguments.
@MainActor
struct AppLauncher {
    let client: URL
    let supported: Bool
    var launch: @MainActor (URL, [URL]) async throws -> Void = { app, links in
        let config = NSWorkspace.OpenConfiguration()
        config.activates = true
        config.createsNewApplicationInstance = false
        if links.isEmpty {
            _ = try await NSWorkspace.shared.openApplication(at: app, configuration: config)
        } else {
            _ = try await NSWorkspace.shared.open(links, withApplicationAt: app, configuration: config)
        }
    }

    init(
        host: URL = Bundle.main.bundleURL,
        system: OperatingSystemVersion = ProcessInfo.processInfo.operatingSystemVersion
    ) {
        client = host.appending(path: LifeProcesses.embeddedClientRelativePath, directoryHint: .isDirectory)
        supported = system.majorVersion > 26 || (system.majorVersion == 26 && system.minorVersion >= 5)
    }

    static func appLinks(_ urls: [URL]) -> [URL] { urls.filter { $0.scheme?.lowercased() == "life" } }

    var canUseClient: Bool { supported && FileManager.default.fileExists(atPath: client.path) }

    func openOrFocusApp(links: [URL] = [], role: MacRole, updates: UpdateSession?) async -> Bool {
        guard canUseClient, role != .parked,
            updates?.needsRecoveryWindow(role: role) != true
        else { return false }
        do {
            try await launch(client, Self.appLinks(links))
            return true
        } catch {
            return false
        }
    }

    private func owns(_ url: URL?) -> Bool { url?.standardizedFileURL.path == client.standardizedFileURL.path }

    var isRunning: Bool { NSWorkspace.shared.runningApplications.contains { owns($0.bundleURL) } }

    func quit<App>(_ apps: [App], location: (App) -> URL?, terminate: (App) -> Void) {
        for app in apps where owns(location(app)) { terminate(app) }
    }
}
