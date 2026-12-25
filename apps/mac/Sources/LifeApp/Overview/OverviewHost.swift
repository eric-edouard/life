import AppKit
import Foundation
import LifeAppCore
import LifeAppWire
import LifeWire
import UniformTypeIdentifiers

/// What the overview does outside its own state: the gateway's reads, the helper, other windows and System Settings.
/// Life.app passes the real ones; tests pass fakes and check their effect.
@MainActor
struct OverviewHost {
    var overview: @MainActor () async -> Result<OverviewState, HelperReadFailure>
    var activity: @MainActor (ActivityPage.Layer, String?) async -> Result<ActivityPage, HelperReadFailure>
    /// One conversation's words, from its start or from where the last part ended; nil once they were deleted.
    var words: @MainActor (String, Int?) async -> Result<ActivityText?, HelperReadFailure>
    var settings: @MainActor @Sendable () async -> Result<SettingsView, HelperReadFailure>
    var changeSettings: @MainActor @Sendable ([SettingChangeRequest.Change], Bool) async -> String?
    var run: @MainActor ([String]) async -> Helper.CommandResult
    /// System Settings.
    var open: @MainActor (URL) -> Void
    /// A messaging network's sign-in window: the network, its title, whether its server is still to download.
    var signIn: @MainActor (String, String, Bool, @escaping @MainActor () -> Void) -> Void
    /// Setup's window, at one of its pages.
    var showSetup: @MainActor (String) -> Void
    var chooseExport: @MainActor () async -> URL?
    var chooseRecordings: @MainActor () async -> URL?
    /// The window back in front, after his browser.
    var activate: @MainActor () -> Void
    var sleep: @MainActor (Duration) async throws -> Void = { try await Task.sleep(for: $0) }
}

extension OverviewHost {
    static func mac(supervisor: Supervisor) -> Self {
        func read<T: Decodable>(_ path: String, surface: String) async -> Result<T, HelperReadFailure>
        where T: Sendable {
            guard let status = supervisor.info?.status else { return .failure(.unreachable) }
            let started = Date.now
            let result: Result<T, HelperReadFailure> = await status.readResult(path)
            let outcome: String
            switch result {
            case .success: outcome = "ok"
            case .failure: outcome = "error"
            }
            UsageReporter.shared.recordReadLatency(
                surface: surface, durationSeconds: Date.now.timeIntervalSince(started), outcome: outcome)
            return result
        }
        return Self(
            overview: { await read("status/overview", surface: "other") },
            activity: { await read(activityPath($0, cursor: $1), surface: "activity") },
            words: { id, from in
                let answer: Result<ActivityText, HelperReadFailure> = await read(
                    wordsPath(id, from: from), surface: "activity")
                switch answer {
                case .success(let text): return .success(text)
                case .failure(.http(404)): return .success(nil)
                case .failure(let failure): return .failure(failure)
                }
            },
            settings: {
                guard let status = supervisor.info?.status else { return .failure(.unreachable) }
                let started = Date.now
                let result = await status.settings()
                let outcome: String
                switch result {
                case .success: outcome = "ok"
                case .failure: outcome = "error"
                }
                UsageReporter.shared.recordReadLatency(
                    surface: "settings", durationSeconds: Date.now.timeIntervalSince(started), outcome: outcome)
                return result
            },
            changeSettings: { changes, confirmed in
                guard let status = supervisor.info?.status else { return HelperReadFailure.unreachable.reason }
                return await status.changeSettings(changes, confirmed: confirmed)
            },
            run: { await Helper.run($0) },
            open: {
                // macOS's "Quit & Reopen" then comes back to the map, never to a page setup kept.
                UserDefaults.standard.removeObject(forKey: Setup.returningFromSettings)
                NSWorkspace.shared.open($0)
            },
            signIn: { network, title, isDownloadingServer, done in
                NetworkSignInWindow.show(
                    network: network, title: title, isDownloadingServer: isDownloadingServer, supervisor: supervisor,
                    onDone: done)
            },
            showSetup: { SetupWindow.show(supervisor: supervisor, step: $0) },
            chooseExport: {
                await OverviewWindow.choose(
                    message: "Choose the export you downloaded.", types: [.zip, .json, .folder], canChooseFiles: true)
            },
            chooseRecordings: {
                await OverviewWindow.choose(
                    message: "Choose a folder made by Export recordings…", types: [.folder], canChooseFiles: false)
            },
            activate: { OverviewWindow.focus() })
    }

    static func activityPath(_ layer: ActivityPage.Layer, cursor: String?) -> String {
        var query: [String: String] = [:]
        if layer != .all { query["layer"] = layer.rawValue }
        query["cursor"] = cursor
        return path("status/overview/activity", query)
    }

    /// A read's path, its values escaped whole: a `+` or an `&` inside one stays part of it.
    static func wordsPath(_ id: String, from: Int?) -> String {
        var query = ["id": id]
        query["from"] = from.map(String.init)
        return path("status/overview/words", query)
    }

    private static func path(_ path: String, _ query: [String: String]) -> String {
        guard !query.isEmpty else { return path }
        let plain = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "-._~"))
        let words = query.sorted { $0.key > $1.key }.map { name, value in
            "\(name)=\(value.addingPercentEncoding(withAllowedCharacters: plain) ?? "")"
        }
        return "\(path)?\(words.joined(separator: "&"))"
    }
}
