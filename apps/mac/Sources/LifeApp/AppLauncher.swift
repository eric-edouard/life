import AppKit
import Foundation
import LifeAppCore
import LifeAppWire
import MacRecovery

/// Launch Services reopens the existing instance, or starts a new one after a crash.
/// Pairing stays between the client and the authenticated host. No launch arguments.
@MainActor
struct AppLauncher {
    let client: URL
    let supported: Bool
    private let system: OperatingSystemVersion
    var launch: @MainActor (URL, [URL], Bool) async throws -> Void = { app, links, activates in
        let config = NSWorkspace.OpenConfiguration()
        config.activates = activates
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
        self.system = system
        supported = system.majorVersion > 26 || (system.majorVersion == 26 && system.minorVersion >= 5)
    }

    static func appLinks(_ urls: [URL]) -> [URL] { urls.filter { $0.scheme?.lowercased() == "life" } }

    var canUseClient: Bool { supported && FileManager.default.fileExists(atPath: client.path) }

    func openOrFocusApp(links: [URL] = [], role: MacRole, updates: UpdateSession?) async -> Bool {
        guard canUseClient, role != .parked,
            updates?.needsRecoveryWindow(role: role) != true
        else { return false }
        do {
            try await launch(client, Self.appLinks(links), true)
            return true
        } catch {
            HelperRead.log(error)
            return false
        }
    }

    /// Back after an update nobody watched, behind whatever is in front now.
    func reopen(role: MacRole) async {
        guard canUseClient, role != .parked else { return }
        do { try await launch(client, [], false) } catch { HelperRead.log(error) }
    }

    /// Why the app didn't open, for the person who asked. macOS may also have been refused the folder an earlier build
    /// of the app kept its data in, which looks the same from here.
    var problem: (title: String, detail: String) {
        guard supported else {
            let version = "\(system.majorVersion).\(system.minorVersion)"
            return (
                "The Life app needs macOS 26.5 or later",
                "This Mac has macOS \(version). Life keeps running, and this window still works."
            )
        }
        guard canUseClient else {
            return ("The Life app is missing", "Download Life again and replace the copy in Applications.")
        }
        return (
            "The Life app didn't open",
            "Open it again. If macOS asks whether Life can access data from other apps, choose Allow. "
                + "If it still doesn't open, download Life again and replace the copy in Applications."
        )
    }

    private func owns(_ url: URL?) -> Bool { url?.standardizedFileURL.path == client.standardizedFileURL.path }

    var isRunning: Bool { NSWorkspace.shared.runningApplications.contains { owns($0.bundleURL) } }

    func quit<App>(_ apps: [App], location: (App) -> URL?, terminate: (App) -> Void) {
        for app in apps where owns(location(app)) { terminate(app) }
    }
}
