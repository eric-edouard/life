import AppKit
import Combine
import Foundation
import LifeAppCore
import LifeAppWire
import MacRecovery
import Sparkle
import SwiftUI

/// Privacy: Sparkle reads GitHub's latest release feed on request or while updateChecks is on.
/// The signed app supplies the feed and public key. Local builds have neither.
@MainActor final class MacUpdates: NSObject, ObservableObject, SPUStandardUserDriverDelegate {
    static func release(in bundle: Bundle = .main) -> MacUpdates? {
        guard let key = bundle.object(forInfoDictionaryKey: "SUPublicEDKey") as? String, !key.isEmpty,
            let feed = bundle.object(forInfoDictionaryKey: "SUFeedURL") as? String,
            let url = URL(string: feed), url.scheme == "https", url.host != nil
        else { return nil }
        return MacUpdates()
    }

    lazy var standard: any SPUUserDriver = SPUStandardUserDriver(hostBundle: .main, delegate: self)
    private lazy var updater = SPUUpdater(hostBundle: .main, applicationBundle: .main, userDriver: self, delegate: self)
    lazy var lookup: any BackgroundLookup = updater
    weak var supervisor: Supervisor? {
        didSet {
            supervisor?.isUpdateActive = session.isActive
            session.onActiveChanged = { [weak self] active in
                self?.supervisor?.isUpdateActive = active
            }
        }
    }
    let session: UpdateSession
    /// Set once this Mac is a helper: its own updater answers the menu.
    var helper: HelperUpdates?
    init(session: UpdateSession = UpdateSession()) {
        self.session = session
        super.init()
    }
    var automatic = false
    /// His switch: the offered release is downloaded before he chooses to install it. Nil until his settings are read.
    var downloadsAhead: Bool?
    /// The release on offer, as its signed feed describes it. Nil when the feed says too little to check it here.
    var offered: AheadDownload.Package?
    lazy var ahead = AheadDownload(
        folder: session.root.appending(path: "ahead", directoryHint: .isDirectory),
        key: Bundle.main.object(forInfoDictionaryKey: "SUPublicEDKey") as? String ?? "")
    var heartbeat: Task<Void, Never>?
    var cancelDownload: (id: UUID, run: () -> Void)?
    var cancelWaiting: (id: UUID, run: () -> Void)?
    /// Ends the question open in Sparkle's own window, once: Sparkle's session stays open until it is answered.
    var cancelPrompt: (() -> Void)?
    var pollDelay: @MainActor () async throws -> Void = { try await Task.sleep(for: .seconds(1)) }
    var readActiveTransaction: @MainActor () -> LifeAppWire.Transaction? = { LifeAppWire.Transaction.active }
    var armAction: ((LifeAppWire.Transaction, UInt64) async throws -> Void)?
    var relaunchRefusal: (LifeAppWire.Transaction) async -> String? = { tx in await MacUpdates.relaunchRefusal(tx) }
    var canDrainCheck: (@MainActor () -> Bool)?
    var drainAction: (@MainActor () async -> Bool)?
    var clearLeftovers: () async -> LifeProcesses.Leftover? = { await MacUpdates.clearLife() }
    /// How long Life waits before it tries once more to end what kept running.
    var clearAgainAfterMs: Int64 = 30_000
    /// The gateway that serves this Mac's workers now, or nil while one of them is missing.
    lazy var servingGateway: @MainActor () -> Int32? = { [weak self] in self?.supervisor?.updateWorkers?.gateway }
    /// A release came up while the last update was still being watched.
    var checksOnceSettled = false
    var handOverAction: (@MainActor (LifeAppWire.Transaction) -> Bool)?
    var isInstalledBundleCheck: () -> Bool = { Bundle.main.bundleURL.path == Files.app.path }
    var drainedAttemptId: UUID?
    var lastDownloadBeatAt: Int64 = 0
    var startUpdater: (() throws -> Void)?
    private var started = false
    private var isUpdaterRunning = false
    @Published private(set) var canCheck = true
    @Published private(set) var hasUpdate = false

    func disableAutomaticUpdates() {
        automatic = false
        ahead.clear()
        session.disable()
        let cancel = cancelDownload
        cancelDownload = nil
        let cancelWait = cancelWaiting
        cancelWaiting = nil
        cancel?.run()
        cancelWait?.run()
    }

    func apply(automatic: Bool, hostHeartbeat: Bool = true) {
        self.automatic = automatic
        if !automatic {
            disableAutomaticUpdates()
        }
        // Sparkle should never start a download on its own.
        updater.automaticallyDownloadsUpdates = false
        updater.automaticallyChecksForUpdates = automatic
        if !started {
            started = true
            do { if let startUpdater { try startUpdater() } else { try updater.start() } } catch {
                canCheck = false; return
            }
            isUpdaterRunning = true
            updater.publisher(for: \.canCheckForUpdates).assign(to: &$canCheck)
        }
        // A Mac that opened parked, or was a helper, becomes the host here without opening again.
        guard hostHeartbeat, helper == nil, isUpdaterRunning, heartbeat == nil else { return }
        heartbeat = Task { [weak self] in
            var beat = 0
            while !Task.isCancelled {
                do {
                    guard let self else { return }
                    // A full tick writes files. A request from the phone gets one at once.
                    if beat.isMultiple(of: 5) || session.hasRequest { tick() }
                }
                beat += 1
                do { try await Task.sleep(for: .seconds(1)) } catch { return }
            }
        }
    }

    /// This Mac became a helper: nothing of the host's updater goes on. False while its Sparkle session still runs.
    func retire() -> Bool {
        if let cancel = cancelPrompt {
            cancelPrompt = nil
            cancel()
            standard.dismissUpdateInstallation()
        }
        guard started else { return true }
        heartbeat?.cancel()
        heartbeat = nil
        disableAutomaticUpdates()
        updater.automaticallyChecksForUpdates = false
        return !updater.sessionInProgress
    }

    var storageBusy: Bool {
        session.blocksStorage(sparkleRuns: updater.sessionInProgress)
    }

    func check() {
        guard !StorageState.shared.isPreparing else { return }
        if let helper {
            helper.check()
            return
        }
        // A broken helper must not strand an installation or opt it in to automatic checks.
        if !started { apply(automatic: false) }
        guard updater.canCheckForUpdates else { return }
        NSApp.activate()
        updater.checkForUpdates()
    }

    /// Background check for phone-triggered check and retry: never activates Life or pops a Mac window.
    @discardableResult
    func checkSilently() -> Bool {
        guard !StorageState.shared.isPreparing else { return false }
        if !started { apply(automatic: false) }
        // While its question is open Sparkle says it can check, yet ignores a background one.
        guard lookup.canCheckForUpdates, !lookup.sessionInProgress else { return false }
        lookup.checkForUpdatesInBackground()
        return true
    }

    func noteUpdateAvailable() {
        hasUpdate = true
    }

    // Sparkle still owns the prompt. A scheduled alert can sit behind other windows while Life has none open.
    nonisolated var supportsGentleScheduledUpdateReminders: Bool { true }

    nonisolated func standardUserDriverWillHandleShowingUpdate(
        _ handleShowingUpdate: Bool, forUpdate update: SUAppcastItem, state: SPUUserUpdateState
    ) {
        MainActor.assumeIsolated { noteUpdateAvailable() }
    }

    nonisolated func standardUserDriverWillFinishUpdateSession() {
        MainActor.assumeIsolated { hasUpdate = false }
    }
}

/// What a silent check asks of Sparkle.
@MainActor
protocol BackgroundLookup {
    var canCheckForUpdates: Bool { get }
    var sessionInProgress: Bool { get }
    func checkForUpdatesInBackground()
}

extension SPUUpdater: BackgroundLookup {}

struct UpdateRow: View {
    @ObservedObject var updates: MacUpdates

    var body: some View {
        Button(action: updates.check) {
            HStack(spacing: Brand.Spacing.s) {
                if updates.hasUpdate {
                    Circle()
                        .fill(Brand.flag)
                        .frame(width: Brand.Size.statusDot, height: Brand.Size.statusDot)
                }
                Text(updates.hasUpdate ? "Update available…" : "Check for Updates…")
                Spacer()
                if let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String {
                    Text(version).foregroundStyle(Brand.muted).accessibilityLabel("Installed version \(version)")
                }
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(!updates.canCheck)
        .menuRow()
    }
}
