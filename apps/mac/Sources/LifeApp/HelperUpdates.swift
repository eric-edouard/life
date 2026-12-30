import AppKit
import Foundation
import LifeAppCore
import LifeAppWire
import MacRecovery
import Sparkle

/// What Life.app does on a Mac paired as a helper: opens at login, restarts the collector once per launch (an update
/// leaves the old one running, so nothing is missed meanwhile), and follows its host's version.
@MainActor final class HelperMac {
    struct Duties {
        var role: () -> MacRole
        /// Ends what the host role started in this process. False while its Sparkle session still runs.
        var retireHost: () -> Bool
        var readStatus: () async -> SatelliteStatus?
        var openAtLogin: (Bool) async -> Void
        var restartCollector: () async -> Bool
        var follow: (String?) async -> Void
    }

    private static let every: TimeInterval = 15 * 60
    private let duties: Duties
    private var isHelper = false
    private var hasRestartedCollector = false
    /// The restart now running. Beside the loop and never cut off: ended halfway, this Mac would have no collector.
    private(set) var restarting: Task<Void, Never>?
    private var next = Date.distantPast
    private var followed: String?

    init(_ duties: Duties) { self.duties = duties }

    /// Reads again at the next tick: the host's version is known anew after a wake.
    func hurry() { next = .distantPast }

    /// Every minute: the role can change while Life runs (paired from setup's window), and a version not followed yet
    /// starts at once. The rest, a failed update's next try included, every 15 minutes.
    func tick(now: Date = Date()) async {
        guard duties.role() == .helper else { return }
        if !isHelper {
            guard duties.retireHost() else { return }
            isHelper = true
        }
        guard let status = await duties.readStatus() else { return }
        let isNewVersion = status.updateTo != nil && status.updateTo != followed
        guard now >= next || isNewVersion else { return }
        followed = status.updateTo
        next = now.addingTimeInterval(Self.every)
        await duties.openAtLogin(status.paired)
        guard status.paired else { return }
        if !hasRestartedCollector, restarting == nil {
            restarting = Task {
                hasRestartedCollector = await duties.restartCollector()
                // Nothing is captured until it runs: again in a minute.
                if !hasRestartedCollector { hurry() }
                restarting = nil
            }
        }
        await duties.follow(status.updateTo)
    }
}

/// A helper's updater: installs its host's version without a click, from that version's own signed release feed.
/// Sparkle verifies the archive and refuses older versions. No recovery watcher: a helper converts no data.
/// Privacy: reads GitHub's release feed only while the host's own update checks are on, or when he asks in the menu.
@MainActor final class HelperUpdates: NSObject, SPUUpdaterDelegate {
    private static let failuresBeforeAsking = 3
    /// The collector takes 30 minutes without a word for a stuck Life (`stepHelperFollow`, satellite-follow.ts).
    private static let progressEvery: TimeInterval = 5 * 60

    private let releaseFeed: String?
    private let readTarget: () async -> String?
    /// The state, and the version it is about.
    private let report: (String, String) async -> Void
    private let prepareToRelaunch: () -> Void
    private let now: () -> Date
    private lazy var standard: any SPUUserDriver = SPUStandardUserDriver(hostBundle: .main, delegate: nil)
    private lazy var updater = SPUUpdater(
        hostBundle: .main, applicationBundle: .main, userDriver: self, delegate: self)
    private var isStarted = false
    /// He asked in the menu: Sparkle's own windows, and his click installs.
    private var isManual = false
    private var target: String? {
        didSet { if target != oldValue { failures = 0 } }
    }
    private var failures = 0
    private var progressSaidAt = Date.distantPast
    private var unpacked = 0.0
    /// Reports reach the host in the order they were made.
    private(set) var reporting: Task<Void, Never>?

    /// `releaseFeed` is nil in a build that has no updater.
    init(
        releaseFeed: String?,
        readTarget: @escaping () async -> String? = { await Helper.satelliteStatus()?.updateTo },
        report: @escaping (String, String) async -> Void = {
            _ = await Helper.runBoundedSatellite(["satellite", "update-state", $0, $1])
        },
        prepareToRelaunch: @escaping () -> Void = {
            LaunchOrigin.markUpdate(hadWindow: AppLauncher().isRunning)
            MacUpdates.letDialogsQuit(NSApp.windows)
        },
        now: @escaping () -> Date = { Date() }
    ) {
        self.releaseFeed = releaseFeed
        self.readTarget = readTarget
        self.report = report
        self.prepareToRelaunch = prepareToRelaunch
        self.now = now
    }

    /// The feed set on this Mac: its own default first, as Sparkle reads it on the host (a maintainer's private feed).
    static func releaseFeed(defaults: UserDefaults = .standard, bundled: String?) -> String? {
        bundled.map { defaults.string(forKey: "SUFeedURL") ?? $0 }
    }

    /// The feed of `version` alone: the newest one can already offer a version the host has not taken.
    static func feed(_ latest: String?, for version: String?) -> String? {
        let part = "/releases/latest/download/"
        guard let latest, let version, version.wholeMatch(of: /[0-9]+\.[0-9]+\.[0-9]+/) != nil else { return nil }
        if latest.contains(part) {
            return latest.replacingOccurrences(of: part, with: "/releases/download/v\(version)/")
        }
        guard var address = URLComponents(string: latest), address.scheme == "https", address.host?.isEmpty == false,
            address.path == "/mac/appcast.xml", address.query == nil, address.fragment == nil
        else { return nil }
        address.path = "/mac/appcast-\(version).xml"
        return address.string
    }

    /// Sparkle asks for a password when another user owns the app. Nobody is there to type it.
    static func isReplaceable(_ app: URL) -> Bool {
        let files = FileManager.default
        do {
            let owner = try files.attributesOfItem(atPath: app.path)[.ownerAccountID] as? NSNumber
            return owner?.uint32Value == getuid() && files.isWritableFile(atPath: app.path)
                && files.isWritableFile(atPath: app.deletingLastPathComponent().path)
        } catch {
            HelperRead.log(error)
            return false
        }
    }

    /// A download not started can wait. A resumed install would still happen at quit unless it is skipped.
    static func answer(isWanted: Bool, stage: SPUUserUpdateStage) -> SPUUserUpdateChoice {
        if isWanted { return .install }
        return stage == .installing ? .skip : .dismiss
    }

    func follow(_ version: String?, app: URL = Bundle.main.bundleURL) async {
        guard !isStarted || !updater.sessionInProgress else { return }
        target = version
        guard let version else { return }
        guard Self.feed(releaseFeed, for: version) != nil, Self.isReplaceable(app), start() else {
            say("needsClick")
            return
        }
        // A skip that only cancelled a resumed install must not hide this version for good.
        for key in ["SUSkippedVersion", "SUSkippedMajorVersion", "SUSkippedMajorSubreleaseVersion"] {
            UserDefaults.standard.removeObject(forKey: key)
        }
        isManual = false
        updater.checkForUpdatesInBackground()
    }

    /// His host's version even when none is due: the newest feed could offer one the host has not taken.
    /// With that version unknown it stays on its own. Nil, the newest release, only on a Mac with no host.
    static func menuVersion(_ status: SatelliteStatus?, own: String) -> String? {
        status?.paired == false ? nil : status?.hostVersion ?? own
    }

    /// The menu's own check: his host's version, else, with no host known, the newest release.
    func check() {
        Task {
            let own = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String
            let version = Self.menuVersion(await Helper.satelliteStatus(), own: own ?? "")
            // Without that version's own feed Sparkle would read the newest one.
            guard releaseFeed != nil, version == nil || Self.feed(releaseFeed, for: version) != nil,
                start(), !updater.sessionInProgress
            else { return }
            target = version
            isManual = true
            NSApp.activate()
            updater.checkForUpdates()
        }
    }

    private func start() -> Bool {
        guard !isStarted else { return true }
        updater.automaticallyChecksForUpdates = false
        updater.automaticallyDownloadsUpdates = false
        do { try updater.start() } catch {
            HelperRead.log(error)
            return false
        }
        isStarted = true
        return true
    }

    func feedURLString(for updater: SPUUpdater) -> String? { Self.feed(releaseFeed, for: target) }

    /// Asked again right before each step: he may have disconnected, or the host moved on, while it downloaded.
    private func isStillWanted() async -> Bool {
        guard let target else { return false }
        return await readTarget() == target
    }

    private func say(_ state: String) {
        guard let target else { return }
        let earlier = reporting
        reporting = Task {
            await earlier?.value
            await report(state, target)
        }
    }

    /// A download or its unpacking moved on: said again now and then, so a slow one is never taken for a stuck Life.
    private func sayProgress() {
        guard failures < Self.failuresBeforeAsking, now().timeIntervalSince(progressSaidAt) >= Self.progressEvery
        else { return }
        progressSaidAt = now()
        say("updating")
    }

    /// Every background failure ends here once. Sparkle shows the driver none before it found an update.
    func updater(_ updater: SPUUpdater, didFinishUpdateCycleFor updateCheck: SPUUpdateCheck, error: (any Error)?) {
        guard !isManual, let error else { return }
        failures += 1
        let needsClick =
            UpdateSession.failureReason(for: error) == "permission" || failures >= Self.failuresBeforeAsking
        say(needsClick ? "needsClick" : "available")
    }
}

extension HelperUpdates: SPUUserDriver {
    func show(_ request: SPUUpdatePermissionRequest, reply: @escaping (SUUpdatePermissionResponse) -> Void) {
        reply(SUUpdatePermissionResponse(automaticUpdateChecks: false, sendSystemProfile: false))
    }

    func showUpdateFound(
        with item: SUAppcastItem, state: SPUUserUpdateState, reply: @escaping (SPUUserUpdateChoice) -> Void
    ) {
        if isManual {
            standard.showUpdateFound(with: item, state: state, reply: reply)
            return
        }
        let isRelease =
            item.versionString == target && item.displayVersionString == target && !item.isInformationOnlyUpdate
            && item.installationType == "application"
        Task {
            let isWanted = await isStillWanted()
            let choice = Self.answer(isWanted: isRelease && isWanted, stage: state.stage)
            // A resumed install opens Life again at once, without `showReady`.
            if choice == .install, state.stage == .installing { prepareToRelaunch() }
            reply(choice)
        }
    }

    func showReady(toInstallAndRelaunch reply: @escaping (SPUUserUpdateChoice) -> Void) {
        if isManual {
            standard.showReady { choice in
                if choice == .install { LaunchOrigin.markUpdate() }
                reply(choice)
            }
            return
        }
        Task {
            let isWanted = await isStillWanted()
            if isWanted { prepareToRelaunch() }
            reply(isWanted ? .install : .skip)
        }
    }

    func showDownloadInitiated(cancellation: @escaping () -> Void) {
        if isManual {
            standard.showDownloadInitiated(cancellation: cancellation)
        } else {
            progressSaidAt = .distantPast
            unpacked = 0
            sayProgress()
        }
    }

    func showUpdateNotFoundWithError(_ error: any Error, acknowledgement: @escaping () -> Void) {
        if isManual {
            MacUpdates.tell(acknowledgement) { [standard] in standard.showUpdateNotFoundWithError(error) {} }
        } else {
            acknowledgement()
        }
    }

    func showUpdaterError(_ error: any Error, acknowledgement: @escaping () -> Void) {
        LaunchOrigin.forgetUpdate()
        if isManual {
            MacUpdates.tell(acknowledgement) { [standard] in standard.showUpdaterError(error) {} }
        } else {
            acknowledgement()
        }
    }

    func showUpdateInstalledAndRelaunched(_ relaunched: Bool, acknowledgement: @escaping () -> Void) {
        if isManual {
            MacUpdates.tell(acknowledgement) { [standard] in standard.showUpdateInstalledAndRelaunched(relaunched) {} }
        } else {
            acknowledgement()
        }
    }

    // The rest only draws progress: nothing to show without him.
    func showUserInitiatedUpdateCheck(cancellation: @escaping () -> Void) {
        if isManual { standard.showUserInitiatedUpdateCheck(cancellation: cancellation) }
    }
    func showUpdateReleaseNotes(with data: SPUDownloadData) {
        if isManual { standard.showUpdateReleaseNotes(with: data) }
    }
    func showUpdateReleaseNotesFailedToDownloadWithError(_ error: any Error) {
        if isManual { standard.showUpdateReleaseNotesFailedToDownloadWithError(error) }
    }
    func showDownloadDidReceiveExpectedContentLength(_ length: UInt64) {
        if isManual { standard.showDownloadDidReceiveExpectedContentLength(length) }
    }
    func showDownloadDidReceiveData(ofLength length: UInt64) {
        if isManual {
            standard.showDownloadDidReceiveData(ofLength: length)
        } else if length > 0 {
            sayProgress()
        }
    }
    func showDownloadDidStartExtractingUpdate() {
        if isManual { standard.showDownloadDidStartExtractingUpdate() }
    }
    func showExtractionReceivedProgress(_ progress: Double) {
        if isManual {
            standard.showExtractionReceivedProgress(progress)
        } else if progress > unpacked {
            unpacked = progress
            sayProgress()
        }
    }
    func showInstallingUpdate(
        withApplicationTerminated terminated: Bool, retryTerminatingApplication retry: @escaping () -> Void
    ) {
        if isManual {
            standard.showInstallingUpdate(withApplicationTerminated: terminated, retryTerminatingApplication: retry)
        }
    }
    func dismissUpdateInstallation() {
        if isManual { standard.dismissUpdateInstallation() }
    }
    func showUpdateInFocus() {
        if isManual { standard.showUpdateInFocus?() }
    }
}
