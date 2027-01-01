import AppKit
import Foundation
import LifeAppCore
import LifeAppWire
import Sparkle
import Testing
@testable import LifeApp

@MainActor struct HelperUpdatesTests {
    private let latest = "https://example.test/life/releases/latest/download/appcast.xml"

    private func status(paired: Bool, updateTo: String? = nil) throws -> SatelliteStatus {
        let target = updateTo.map { "\"\($0)\"" } ?? "null"
        let json =
            #"{"paired":\#(paired),"paused":false,"screenSpoolCount":0,"syncedPhotosCount":0,"updateTo":\#(target)}"#
        return try JSONDecoder().decode(SatelliteStatus.self, from: Data(json.utf8))
    }

    @Test("helper-follows-host-feed: the host's version has its own feed, anything else none")
    func feed() {
        #expect(
            HelperUpdates.feed(latest, for: "1.6.0") == "https://example.test/life/releases/download/v1.6.0/appcast.xml"
        )
        for version in [nil, "", "1.6", "1.6.0/../v1.0.0", "v1.6.0", "1.6.0 "] {
            #expect(HelperUpdates.feed(latest, for: version) == nil)
        }
        #expect(HelperUpdates.feed(nil, for: "1.6.0") == nil)
        #expect(HelperUpdates.feed("https://example.test/appcast.xml", for: "1.6.0") == nil)
    }

    @Test("helper-follows-private-feed: a feed set on this Mac gives the host's version, any other address none")
    func privateFeed() throws {
        let mine = "https://my-mac.example.test:8445/mac/appcast.xml"
        #expect(
            HelperUpdates.feed(mine, for: "1.6.1") == "https://my-mac.example.test:8445/mac/appcast-1.6.1.xml")
        #expect(HelperUpdates.feed(mine, for: "1.6.1/../..") == nil)
        for other in [
            "http://my-mac.example.test/mac/appcast.xml", "https:///mac/appcast.xml", "\(mine)?v=1", "\(mine)#x",
            "https://my-mac.example.test/other/mac/appcast.xml", "",
        ] {
            #expect(HelperUpdates.feed(other, for: "1.6.1") == nil)
        }

        let name = "helper-feed-\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: name))
        defer { defaults.removePersistentDomain(forName: name) }
        #expect(HelperUpdates.releaseFeed(defaults: defaults, bundled: latest) == latest)
        defaults.set(mine, forKey: "SUFeedURL")
        #expect(HelperUpdates.releaseFeed(defaults: defaults, bundled: latest) == mine)
        // A build with no updater stays without one.
        #expect(HelperUpdates.releaseFeed(defaults: defaults, bundled: nil) == nil)
    }

    @Test("helper-menu-never-passes-host: his own check reads the host's version, also when no update is due")
    func menuCheck() throws {
        let json =
            #"{"hostVersion":"1.7.9","paired":true,"paused":false,"screenSpoolCount":0,"syncedPhotosCount":0,"updateTo":null}"#
        let current = try JSONDecoder().decode(SatelliteStatus.self, from: Data(json.utf8))
        #expect(HelperUpdates.menuVersion(current, own: "1.7.8") == "1.7.9")
        // Its host's version unknown, or its status unreadable: never the newest.
        #expect(HelperUpdates.menuVersion(try status(paired: true), own: "1.7.8") == "1.7.8")
        #expect(HelperUpdates.menuVersion(nil, own: "1.7.8") == "1.7.8")
        #expect(HelperUpdates.menuVersion(try status(paired: false), own: "1.7.8") == nil)
    }

    @Test("an app that would need a password, or a build with no updater, asks for a click instead of starting")
    func needsClick() async throws {
        let folder = URL.temporaryDirectory.appending(path: UUID().uuidString)
        let app = folder.appending(path: "Life.app")
        try FileManager.default.createDirectory(at: app, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: folder) }
        #expect(HelperUpdates.isReplaceable(app))
        #expect(!HelperUpdates.isReplaceable(URL(filePath: "/System/Applications/Calculator.app")))
        #expect(!HelperUpdates.isReplaceable(folder.appending(path: "Gone.app")))

        var said: [String] = []
        let system = URL(filePath: "/System/Applications/Calculator.app")
        let noUpdater = HelperUpdates(releaseFeed: nil, readTarget: { nil }, report: { said.append("\($0) \($1)") })
        await noUpdater.follow("1.6.0", app: app)
        await noUpdater.reporting?.value
        let locked = HelperUpdates(releaseFeed: latest, readTarget: { nil }, report: { said.append("\($0) \($1)") })
        await locked.follow("1.7.0", app: system)
        await locked.reporting?.value
        #expect(said == ["needsClick 1.6.0", "needsClick 1.7.0"])
        await locked.follow(nil)
        await locked.reporting?.value
        #expect(said.count == 2)
    }

    /// A background updater for `target`, told so without starting Sparkle: the app it is given can't be replaced.
    private func following(
        _ target: String, reads: @escaping () async -> String? = { nil },
        report: @escaping (String, String) async -> Void = { _, _ in }, relaunch: @escaping () -> Void = {},
        now: @escaping () -> Date = { Date() }
    ) async -> HelperUpdates {
        let updates = HelperUpdates(
            releaseFeed: latest, readTarget: reads, report: report, prepareToRelaunch: relaunch, now: now)
        await updates.follow(target, app: URL(filePath: "/System/Applications/Calculator.app"))
        await updates.reporting?.value
        return updates
    }

    @Test("helper-update-failures: Sparkle's failed checks ask for a click after three in a row on one version")
    func failures() async {
        var said: [String] = []
        let updates = await following("1.6.0", report: { said.append("\($0) \($1)") })
        let updater = SPUUpdater(
            hostBundle: .main, applicationBundle: .main, userDriver: updates, delegate: updates)
        func end(_ error: NSError?) async -> String? {
            said = []
            updates.updater(updater, didFinishUpdateCycleFor: .updatesInBackground, error: error)
            await updates.reporting?.value
            return said.last
        }
        let offline = NSError(domain: NSURLErrorDomain, code: NSURLErrorNotConnectedToInternet)
        let refused = NSError(domain: NSPOSIXErrorDomain, code: Int(EACCES))
        #expect(await end(offline) == "available 1.6.0")
        #expect(await end(offline) == "available 1.6.0")
        #expect(await end(nil) == nil)
        #expect(await end(offline) == "needsClick 1.6.0")
        // The driver's own callback counts nothing: Sparkle ends the cycle with the same error.
        await updates.follow("1.7.0", app: URL(filePath: "/System/Applications/Calculator.app"))
        updates.showUpdaterError(offline) {}
        updates.showUpdateNotFoundWithError(offline) {}
        #expect(await end(offline) == "available 1.7.0")
        #expect(await end(offline) == "available 1.7.0")
        #expect(await end(refused) == "needsClick 1.7.0")
    }

    @Test("helper-update-progress: a download that moves says so every 5 minutes, one that stalls says nothing")
    func progress() async {
        var said: [String] = []
        var now = Date(timeIntervalSince1970: 0)
        let updates = await following("1.6.0", report: { said.append("\($0) \($1)") }, now: { now })
        func after(_ minutes: Double, _ event: () -> Void) async -> [String] {
            now += minutes * 60
            said = []
            event()
            await updates.reporting?.value
            return said
        }
        #expect(await after(0) { updates.showDownloadInitiated {} } == ["updating 1.6.0"])
        #expect(await after(4) { updates.showDownloadDidReceiveData(ofLength: 1) } == [])
        #expect(await after(1) { updates.showDownloadDidReceiveData(ofLength: 1) } == ["updating 1.6.0"])
        #expect(await after(30) { updates.showDownloadDidReceiveData(ofLength: 0) } == [])
        #expect(await after(0) { updates.showExtractionReceivedProgress(0.5) } == ["updating 1.6.0"])
        #expect(await after(5) { updates.showExtractionReceivedProgress(0.5) } == [])
        #expect(await after(0) { updates.showExtractionReceivedProgress(0.6) } == ["updating 1.6.0"])
        // A second try starts afresh.
        #expect(await after(0) { updates.showDownloadInitiated {} } == ["updating 1.6.0"])
    }

    /// Sparkle builds these itself and offers no initializer.
    private func state(_ stage: SPUUserUpdateStage) throws -> SPUUserUpdateState {
        let state = try #require(class_createInstance(SPUUserUpdateState.self, 0) as? SPUUserUpdateState)
        state.setValue(stage.rawValue, forKey: "stage")
        return state
    }

    /// By selector: Sparkle marks this initializer deprecated, and warnings are errors here.
    private func release(_ version: String, type: String = "application") throws -> SUAppcastItem {
        let fields: NSDictionary = [
            "enclosure": [
                "url": "https://example.test/Life.zip", "length": "1", "sparkle:version": version,
                "sparkle:shortVersionString": version, "sparkle:installationType": type,
            ]
        ]
        let blank = try #require(class_createInstance(SUAppcastItem.self, 0) as? SUAppcastItem)
        let item = blank.perform(NSSelectorFromString("initWithDictionary:"), with: fields)
        return try #require(item?.takeUnretainedValue() as? SUAppcastItem)
    }

    @Test("helper-update-found: only the version still wanted installs, and a resumed install is never left for quit")
    func found() async throws {
        for stage in [SPUUserUpdateStage.notDownloaded, .downloaded, .installing] {
            let refusal: SPUUserUpdateChoice = stage == .installing ? .skip : .dismiss
            for (item, wanted, expected) in [
                (try release("1.6.0"), "1.6.0", SPUUserUpdateChoice.install),
                (try release("1.6.0"), "1.7.0", refusal), (try release("1.6.0"), nil, refusal),
                (try release("1.7.0"), "1.6.0", refusal),
                (try release("1.6.0", type: "package"), "1.6.0", refusal),
            ] {
                var relaunches = 0
                var replies: [SPUUserUpdateChoice] = []
                let updates = await following("1.6.0", reads: { wanted }, relaunch: { relaunches += 1 })
                let shown = try state(stage)
                await withCheckedContinuation { done in
                    updates.showUpdateFound(with: item, state: shown) {
                        replies.append($0)
                        done.resume()
                    }
                }
                #expect(replies == [expected])
                #expect(relaunches == (expected == .install && stage == .installing ? 1 : 0))
            }
        }
    }

    @Test("helper-update-ready: the host moving on or a disconnect during the download cancels the install")
    func ready() async {
        for (wanted, expected) in [("1.6.0", SPUUserUpdateChoice.install), ("1.7.0", .skip), (nil, .skip)] {
            var relaunches = 0
            var replies: [SPUUserUpdateChoice] = []
            let updates = await following("1.6.0", reads: { wanted }, relaunch: { relaunches += 1 })
            await withCheckedContinuation { done in
                updates.showReady {
                    replies.append($0)
                    done.resume()
                }
            }
            #expect(replies == [expected])
            #expect(relaunches == (expected == .install ? 1 : 0))
        }
    }

    @Test("helper-retires-host-prompt: an update question left open on the host is answered when it becomes a helper")
    func retiresPrompt() throws {
        let root = URL.temporaryDirectory.appending(path: UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        for (stage, refusal) in [
            (SPUUserUpdateStage.notDownloaded, SPUUserUpdateChoice.dismiss), (.installing, .skip),
        ] {
            let host = MacUpdates(session: UpdateSession(root: root))
            let window = SparkleWindow()
            window.showsOffers = true
            host.standard = window
            var replies: [SPUUserUpdateChoice] = []
            host.showUpdateFound(with: try release("9.9.9"), state: try state(stage)) { replies.append($0) }
            #expect(replies.isEmpty)
            let offer = try #require(window.click)
            #expect(host.retire())
            offer(.install)
            #expect(host.retire())
            #expect(replies == [refusal])

            replies = []
            host.showReady { replies.append($0) }
            let install = try #require(window.click)
            #expect(host.retire())
            install(.install)
            #expect(replies == [.skip])
        }
    }

    @Test("An offer already open can't start an update once Life prepares to move its files")
    func openOfferWaitsForStorage() throws {
        let root = URL.temporaryDirectory.appending(path: UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        defer { StorageState.shared.isPreparing = false }
        for (isPreparing, expected) in [(true, SPUUserUpdateChoice.dismiss), (false, .install)] {
            let session = UpdateSession(root: root)
            let host = MacUpdates(session: session)
            let window = SparkleWindow()
            window.showsOffers = true
            host.standard = window
            var replies: [SPUUserUpdateChoice] = []
            host.showUpdateFound(with: try release("9.9.9"), state: try state(.notDownloaded)) { replies.append($0) }
            let offer = try #require(window.click)
            StorageState.shared.isPreparing = isPreparing
            offer(.install)
            StorageState.shared.isPreparing = false
            #expect(replies == [expected])
            #expect(session.isActive == !isPreparing)
        }
    }

    @Test("parked-then-host-heartbeat: a Mac that opened parked, or was a helper, watches for updates once it hosts")
    func heartbeatStartsWhenItBecomesTheHost() throws {
        let root = URL.temporaryDirectory.appending(path: UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let host = MacUpdates(session: UpdateSession(root: root))
        var starts = 0
        host.startUpdater = { starts += 1 }

        host.apply(automatic: false, hostHeartbeat: false)
        #expect(host.heartbeat == nil)

        host.apply(automatic: false)
        #expect(host.heartbeat != nil)

        _ = host.retire()
        #expect(host.heartbeat == nil)

        host.apply(automatic: false)
        #expect(host.heartbeat != nil)
        #expect(starts == 1)
        _ = host.retire()
    }

    @Test("helper-alert-left-open: an alert nobody closes ends Sparkle's session first and holds nothing else in Life")
    func alertLeftOpen() async throws {
        // Lets the main queue run under a modal alert, as in the app itself.
        _ = NSApplication.shared
        let root = URL.temporaryDirectory.appending(path: UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let host = MacUpdates(session: UpdateSession(root: root))
        let window = SparkleWindow()
        host.standard = window
        let error = NSError(domain: NSURLErrorDomain, code: NSURLErrorNotConnectedToInternet)
        let shows: [(@escaping () -> Void) -> Void] = [
            { host.showUpdateNotFoundWithError(error, acknowledgement: $0) },
            { host.showUpdaterError(error, acknowledgement: $0) },
            { host.showUpdateInstalledAndRelaunched(false, acknowledgement: $0) },
        ]
        for show in shows {
            var isAcknowledged = false
            var isLifeRunning = false
            let (wasAcknowledged, ranUnderAlert): (Bool, Bool) = await withCheckedContinuation { done in
                // Stays open as Sparkle's does, until something else of Life has run under it.
                window.alert = {
                    let ackAtAlert = isAcknowledged
                    DispatchQueue.main.async { isLifeRunning = true }
                    // Parallel @MainActor tests can sit ahead in DispatchQueue.main's FIFO queue.
                    let end = Date(timeIntervalSinceNow: 60)
                    while !isLifeRunning, Date() < end {
                        RunLoop.main.run(mode: .modalPanel, before: Date(timeIntervalSinceNow: 0.05))
                    }
                    done.resume(returning: (ackAtAlert, isLifeRunning))
                }
                show { isAcknowledged = true }
                #expect(isAcknowledged)
            }
            #expect(wasAcknowledged)
            #expect(ranUnderAlert)
        }
    }

    @Test("helper-duties: only a paired helper opens at login, restarts its collector and follows its host")
    func duties() async throws {
        var role = MacRole.host
        var canRetire = false
        var collectorStarts = false
        var current: SatelliteStatus?
        var done: [String] = []
        let mac = HelperMac(
            .init(
                role: { role },
                retireHost: {
                    done.append("retire"); return canRetire
                },
                readStatus: { current },
                openAtLogin: { done.append("login \($0)") },
                restartCollector: {
                    done.append("collector"); return collectorStarts
                },
                follow: { done.append("follow \($0 ?? "none")") }))
        var now = Date(timeIntervalSince1970: 0)
        func tick(after seconds: TimeInterval = 900) async -> [String] {
            now += seconds
            done = []
            await mac.tick(now: now)
            await mac.restarting?.value
            return done
        }
        #expect(await tick() == [])
        role = .parked
        #expect(await tick() == [])
        // Paired while this process still runs as the host, first with its update session open.
        role = .helper
        #expect(await tick() == ["retire"])
        canRetire = true
        #expect(await tick() == ["retire"])
        // An unreadable status changes nothing and is read again a minute later.
        current = try status(paired: true, updateTo: "1.6.0")
        #expect(await tick(after: 60) == ["login true", "follow 1.6.0", "collector"])
        collectorStarts = true
        #expect(await tick(after: 60) == ["login true", "follow 1.6.0", "collector"])
        #expect(await tick(after: 60) == [])
        // A newer host is followed at the next tick, then tried again only after 15 minutes.
        current = try status(paired: true, updateTo: "1.7.0")
        #expect(await tick(after: 60) == ["login true", "follow 1.7.0"])
        #expect(await tick(after: 60) == [])
        #expect(await tick() == ["login true", "follow 1.7.0"])
        current = try status(paired: true)
        #expect(await tick() == ["login true", "follow none"])
        mac.hurry()
        #expect(await tick(after: 60) == ["login true", "follow none"])
        current = try status(paired: false)
        #expect(await tick() == ["login false"])
    }

    @Test("helper-slow-collector: a collector restart that takes long is started once and holds back no update")
    func slowCollector() async throws {
        let current = try status(paired: true, updateTo: "1.6.0")
        var restarts = 0
        var follows = 0
        var finish: CheckedContinuation<Bool, Never>?
        let mac = HelperMac(
            .init(
                role: { .helper }, retireHost: { true }, readStatus: { current }, openAtLogin: { _ in },
                restartCollector: {
                    restarts += 1
                    return await withCheckedContinuation { finish = $0 }
                },
                follow: { _ in follows += 1 }))
        for minutes in [0.0, 15, 30] {
            await mac.tick(now: Date(timeIntervalSince1970: minutes * 60))
            while finish == nil { await Task.yield() }
        }
        #expect(follows == 3)
        #expect(restarts == 1)
        finish?.resume(returning: true)
        await mac.restarting?.value
        await mac.tick(now: Date(timeIntervalSince1970: 45 * 60))
        #expect(mac.restarting == nil)
        #expect(restarts == 1)
    }
}
