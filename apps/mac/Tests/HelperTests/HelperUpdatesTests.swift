import Foundation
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

    @Test("helper-update-answers: a resumed install that is no longer wanted is cancelled, not left for quit")
    func answers() {
        for stage in [SPUUserUpdateStage.notDownloaded, .downloaded, .installing] {
            #expect(HelperUpdates.answer(isWanted: true, stage: stage) == .install)
            #expect(HelperUpdates.answer(isWanted: false, stage: stage) == (stage == .installing ? .skip : .dismiss))
        }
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
        let noUpdater = HelperUpdates(releaseFeed: nil, readTarget: { "1.6.0" }, report: { said.append($0) })
        await noUpdater.follow("1.6.0", app: app)
        let locked = HelperUpdates(releaseFeed: latest, readTarget: { "1.6.0" }, report: { said.append($0) })
        await locked.follow("1.6.0", app: URL(filePath: "/System/Applications/Calculator.app"))
        #expect(said == ["needsClick", "needsClick"])
        await locked.follow(nil)
        #expect(said.count == 2)
    }

    @Test("three failures in a row, or a refused permission, ask for a click")
    func failures() async {
        func states(_ errors: [NSError]) async -> [String] {
            var said: [String] = []
            let updates = HelperUpdates(releaseFeed: latest, readTarget: { nil }, report: { said.append($0) })
            for (index, error) in errors.enumerated() {
                updates.failed(error)
                while said.count <= index { await Task.yield() }
            }
            return said
        }
        let offline = NSError(domain: NSURLErrorDomain, code: NSURLErrorNotConnectedToInternet)
        #expect(await states([offline, offline, offline]) == ["available", "available", "needsClick"])
        let refused = NSError(domain: NSPOSIXErrorDomain, code: Int(EACCES))
        #expect(await states([refused]) == ["needsClick"])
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
        #expect(await tick(after: 60) == ["login true", "collector", "follow 1.6.0"])
        collectorStarts = true
        #expect(await tick(after: 60) == ["login true", "collector", "follow 1.6.0"])
        #expect(await tick(after: 60) == [])
        current = try status(paired: true)
        #expect(await tick() == ["login true", "follow none"])
        mac.hurry()
        #expect(await tick(after: 60) == ["login true", "follow none"])
        current = try status(paired: false)
        #expect(await tick() == ["login false"])
    }
}
