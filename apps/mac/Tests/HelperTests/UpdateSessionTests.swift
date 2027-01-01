import AppKit
import Foundation
import LifeAppWire
import Sparkle
import Testing
@testable import LifeApp
@testable import MacRecovery

@MainActor struct UpdateSessionTests {
    private func isolated() throws -> URL {
        let root = URL.temporaryDirectory.appending(path: UUID().uuidString).resolvingSymlinksInPath()
        try Files.prepare(root)
        return root
    }

    @Test func requestedCheckIsOneShotAndCannotAnswerAnOffer() throws {
        let root = try isolated()
        defer { try? FileManager.default.removeItem(at: root) }
        let session = UpdateSession(root: root)
        let driver = MacUpdates(session: session)
        let file = root.appending(path: "check.json")
        var count = 0
        let tick = {
            driver.tick {
                count += 1; return true
            }
        }
        try Files.save(Files.now, file)
        tick()
        driver.automatic = true
        for at in [Files.now - 61000, Files.now + 61000, Int64.min] {
            try Files.save(at, file)
            tick()
        }
        session.status.phase = "waiting"
        try Files.save(Files.now, file)
        tick()
        session.status.phase = "current"
        tick()
        #expect(count == 0)
        // Sparkle's open question is ended first, never accepted.
        var replies: [SPUUserUpdateChoice] = []
        driver.standard = SparkleWindow()
        _ = session.offer(target: "1.2.3", notes: nil, eligible: false) { replies.append($0) }
        try Files.save(Files.now, file)
        tick()
        tick()
        #expect(count == 1)
        #expect(replies == [.dismiss])
    }

    @Test("An offer nobody answered never blocks moving Life's files, an update under way does")
    func storageWaitsOnlyForARunningUpdate() throws {
        let root = try isolated()
        defer { try? FileManager.default.removeItem(at: root) }
        let session = UpdateSession(root: root)
        #expect(!session.blocksStorage(sparkleRuns: false))
        #expect(session.blocksStorage(sparkleRuns: true))
        let id = session.offer(target: "1.2.3", notes: nil, eligible: true) { _ in }
        #expect(!session.blocksStorage(sparkleRuns: true))
        // A resumed install goes on when Life quits.
        session.canRefresh = false
        #expect(session.blocksStorage(sparkleRuns: true))
        session.canRefresh = true
        for phase in ["downloading", "waiting", "installing"] {
            session.status.phase = phase
            #expect(session.blocksStorage(sparkleRuns: true))
        }
        session.status.phase = "available"
        session.take(id)?(.dismiss)
        session.beginRefresh()
        #expect(session.blocksStorage(sparkleRuns: false))
    }

    @Test func singleWinner() throws {
        let root = try isolated()
        defer { try? FileManager.default.removeItem(at: root) }
        let session = UpdateSession(root: root)
        var choices: [SPUUserUpdateChoice] = []
        let first = session.offer(target: "1.2.3", notes: nil, eligible: true) { choices.append($0) }
        let second = session.offer(target: "1.2.4", notes: nil, eligible: true) { choices.append($0) }
        session.take(first)?(.install)
        let id = try #require(session.status.offerId)
        try Files.save(
            Decision(offerId: id, action: .later, at: Files.now), root.appending(path: "decision-\(id).json"))
        #expect(session.choice(now: Files.now) == .later)
        #expect(session.choice(now: Files.now) == nil)
        session.take(second)?(.dismiss)
        session.take(second)?(.install)
        #expect(choices == [.dismiss, .dismiss])
    }

    @Test func expiryAndOptOut() throws {
        let root = try isolated()
        defer { try? FileManager.default.removeItem(at: root) }
        let session = UpdateSession(root: root)
        let generation = session.offer(target: "1.2.3", notes: nil, eligible: true) { _ in
            Issue.record("unexpected reply")
        }
        for at in [Files.now - 61000, Files.now + 61000] {
            let id = try #require(session.status.offerId)
            try Files.save(Decision(offerId: id, action: .update, at: at), root.appending(path: "decision-\(id).json"))
            #expect(session.choice(now: Files.now) == nil)
            #expect(session.status.offerId != id)
        }
        // offerId stays valid past 60s (no spurious 60s rotation) and only rotates after 24h.
        let current = try #require(session.status.offerId)
        #expect(session.choice(now: Files.now + 60_000) == nil)
        #expect(session.status.offerId == current)
        #expect(session.choice(now: Files.now + 3_600_000) == nil)
        #expect(session.status.offerId == current)
        #expect(session.choice(now: Files.now + UpdateSession.offerLifetimeMs) == nil)
        #expect(session.status.offerId != current)
        session.disable()
        #expect(session.status.offerId == nil)
        #expect(session.take(generation) != nil)
    }

    @Test func desktopOnly() throws {
        let root = try isolated()
        defer { try? FileManager.default.removeItem(at: root) }
        let tx = Transaction(old: "1.0.0", target: "1.1.0", shape: String(repeating: "0", count: 64))
        #expect(!tx.eligible(size: 123456))
        #expect(throws: (any Error).self) { try Files.team(root, app: true) }
        let session = UpdateSession(root: root)
        _ = session.offer(target: tx.target, notes: String(repeating: "a", count: 3000), eligible: false) { _ in
            Issue.record("unexpected reply")
        }
        let status = try #require(Files.read(UpdateStatus.self, root.appending(path: "status.json")))
        #expect(status.phase == "desktop")
        #expect(status.offerId == nil)
        #expect((status.notes?.utf16.count ?? 0) <= 2000)
        #expect(status.notes?.hasSuffix("…") == true)
    }

    @Test("mac-updates-whole-line-preview: multi-line notes cut cleanly at a line boundary")
    func wholeLinePhonePreview() {
        let lines = (1...30).map {
            "- Item \($0): " + String(repeating: "word ", count: 16).trimmingCharacters(in: .whitespaces)
        }
        let full = lines.joined(separator: "\n")
        #expect(full.utf16.count > 2000)
        let preview = UpdateSession.phonePreviewNotes(full)
        #expect(preview != nil)
        #expect((preview?.utf16.count ?? 0) <= 2000)
        #expect(preview?.hasSuffix("word") == true)
        #expect(preview?.hasSuffix("…") == false)
    }

    @Test func sparkleCallbacks() async throws {
        let root = try isolated()
        defer { try? FileManager.default.removeItem(at: root) }
        let session = UpdateSession(root: root)
        let driver = MacUpdates(session: session)
        let tx = Transaction(old: "1.0.0", target: "1.1.0", shape: "")
        session.begin(tx)
        var cancelled = 0
        driver.showDownloadInitiated { cancelled += 1 }
        #expect(cancelled == 1)
        let result: SPUUserUpdateChoice = await withCheckedContinuation { continuation in
            driver.showReady { continuation.resume(returning: $0) }
        }
        #expect(result == .skip)
        var acknowledged = 0
        driver.showUpdaterError(RecoveryError.unsafe) { acknowledged += 1 }
        #expect(session.status.phase == "failed")
        driver.dismissUpdateInstallation()
        #expect(session.remote == nil)
        session.begin(tx)
        driver.showUpdateInstalledAndRelaunched(true) { acknowledged += 1 }
        #expect(session.status.phase == "checking")
        driver.dismissUpdateInstallation()
        session.begin(tx)
        driver.showUpdateNotFoundWithError(RecoveryError.unsafe) { acknowledged += 1 }
        #expect(acknowledged == 3)
    }

    @Test func localCancellationIsDeferredAndDevelopmentCannotPublish() throws {
        let root = try isolated()
        defer { try? FileManager.default.removeItem(at: root) }
        let session = UpdateSession(root: root)
        session.status.phase = "downloading"
        session.endDownload()
        #expect(session.status.phase == "desktop" && session.status.deferred == true)
        #expect(!UpdateSession().canPublish)
    }

    @Test func recoveryAfterInterruption() throws {
        var tx = Transaction(old: "1.0.0", target: "1.1.0", shape: "")
        let root = try isolated()
        defer { try? FileManager.default.removeItem(at: root) }
        let journal = root.appending(path: "transaction.json")
        func resume(
            _ phase: Transaction.Phase, installed: String?, quiet: Bool = true, elapsed: Int64 = 600000,
            cancelled: Bool = false, running: Bool = false, stable: Bool = false
        ) throws -> Transaction.Phase {
            tx.phase = phase
            try Files.save(tx, journal)
            let resumed = try #require(Files.read(Transaction.self, journal))
            return resumed.nextPhase(
                elapsed: elapsed, quiet: quiet, installed: installed, cancelled: cancelled, running: running,
                stable: stable)
        }
        #expect(try resume(.prepared, installed: "1.0.0") == .failed)
        #expect(try resume(.installing, installed: "1.0.0", elapsed: 100, cancelled: true, running: true) == .failed)
        #expect(try resume(.installing, installed: "1.0.0") == .restarting)
        #expect(try resume(.restarting, installed: "1.0.0", stable: true) == .failed)
        #expect(try resume(.installing, installed: nil, quiet: false) == .manual)
        #expect(try resume(.installing, installed: nil) == .restoring)
        #expect(try resume(.installing, installed: "1.2.0") == .manual)
        #expect(try resume(.restoring, installed: "1.1.0", elapsed: 120000) == .manual)
        #expect(try resume(.restoring, installed: nil) == .restoring)
        #expect(try resume(.installing, installed: "1.1.0") == .validating)
        #expect(try resume(.validating, installed: "1.1.0", elapsed: 200000) == .validating)
        #expect(try resume(.validating, installed: "1.1.0", stable: true) == .updated)
        #expect(try resume(.validating, installed: "1.1.0") == .restoring)
        #expect(try resume(.restoring, installed: "1.0.0") == .restored)
        #expect(try resume(.restored, installed: "1.0.0") == .manual)
        #expect(try resume(.restored, installed: "1.0.0", stable: true) == .rolledBack)
        #expect(try resume(.manual, installed: "1.0.0", stable: true) == .manual)
    }

    @Test("mac-updates-slow-download: a slow download never uses up the time to install")
    func slowDownload() {
        var tx = Transaction(old: "1.0.0", target: "1.1.0", shape: "")
        let minute: Int64 = 60000
        func elapsed(_ minutes: Int64, install: Int64? = nil) -> Int64 {
            tx.elapsed(now: tx.since + minutes * minute, installingSince: install.map { tx.since + $0 * minute })
        }
        #expect(elapsed(10) == 10 * minute)
        tx.phase = .installing
        #expect(elapsed(50) == 0 && elapsed(60) == 10 * minute)
        #expect(elapsed(55, install: 54) == minute)
        // Left over or clock regression before phase start: negative elapsed.
        #expect(elapsed(20, install: -1) < 0)
        #expect(tx.elapsed(now: tx.since - 1, installingSince: nil) < 0)
        #expect(tx.canHandOver(now: tx.since + 57 * minute) && !tx.canHandOver(now: tx.since + 58 * minute))
        tx.phase = .preflight
        #expect(elapsed(10, install: 9) == 10 * minute && !tx.canHandOver(now: tx.since))
    }

    @Test("mac-updates-offer: what is offered again, and never without both store shapes")
    func offer() {
        func suppressed(_ prior: Transaction.Phase?, refused: Bool = false, asked: Bool = true) -> Bool {
            Transaction.isSuppressed(prior: prior, refused: refused, userInitiated: asked)
        }
        #expect(!suppressed(.failed) && suppressed(.failed, asked: false))
        #expect(suppressed(.rolledBack) && suppressed(.manual) && suppressed(.repairNeeded))
        #expect(!suppressed(nil) && suppressed(nil, refused: true) && !suppressed(.updated))
        let shape = String(repeating: "a", count: 64)
        #expect(Transaction(old: "1", target: "2", shape: shape, feedShape: shape).hasShapes)
        #expect(!Transaction(old: "1", target: "2", shape: shape, feedShape: nil).hasShapes)
        #expect(!Transaction(old: "1", target: "2", shape: nil, feedShape: shape).hasShapes)
    }

    @Test("mac-updates-what-is-life: only Life's own jobs, processes and installer count")
    func whatIsLife() {
        let voice: [String: Any] = [
            "Label": "com.ericedouard.life.voice-server",
            "ProgramArguments": ["/usr/bin/env", "A=b", "/Applications/Life.app/Contents/Helpers/life", "serve"],
        ]
        #expect(LifeProcesses.jobLabel(voice) == "com.ericedouard.life.voice-server")
        let bridge: [String: Any] = [
            "Label": "com.ericedouard.life.bridge-line", "ProgramArguments": ["/Users/someone/bridges/line"],
        ]
        #expect(LifeProcesses.jobLabel(bridge) == nil)
        #expect(LifeProcesses.jobLabel(voice.merging(["Label": "com.example.mine"]) { $1 }) == nil)

        let autoupdate = "/Users/someone/Library/Caches/x/Autoupdate"
        #expect(LifeProcesses.isInstaller(executable: autoupdate, arguments: [autoupdate, "app.life.mac", "/", "u"]))
        #expect(!LifeProcesses.isInstaller(executable: autoupdate, arguments: [autoupdate, "com.example.app"]))
        let progress = "/x/Updater.app/Contents/MacOS/Updater"
        #expect(LifeProcesses.isInstaller(executable: progress, arguments: [progress, "/Applications/Life.app/", "1"]))
        #expect(!LifeProcesses.isInstaller(executable: progress, arguments: [progress, "/Applications/Other.app"]))
        #expect(!LifeProcesses.isInstaller(executable: progress, arguments: []))

        let node = "/Applications/Life.app/Contents/Resources/t3/bin/node"
        #expect(LifeProcesses.isFromApp(executable: node) && LifeProcesses.isLentTool(executable: node))
        #expect(LifeProcesses.isLentTool(executable: "/Applications/Life.app/Contents/Helpers/llama/llama-server"))
        // A command of Life's may be an import: it gets its 20 seconds before it is asked to end.
        let life = "/Applications/Life.app/Contents/Helpers/life"
        #expect(!LifeProcesses.isLentTool(executable: life))
        // An agent waiting for an answer waits for days, and only reads.
        #expect(LifeProcesses.isEventWait(executable: life, arguments: [life, "events", "wait", "dec_0123456789ab"]))
        for command in [["events", "list"], ["import", "events", "wait"], ["watch"], []] {
            #expect(!LifeProcesses.isEventWait(executable: life, arguments: [life] + command))
        }
        #expect(!LifeProcesses.isEventWait(executable: "/tmp/life", arguments: ["/tmp/life", "events", "wait"]))
        #expect(
            LifeProcesses.isEmbeddedClient(
                executable: "/Applications/Life.app/Contents/Helpers/Life.app/Contents/MacOS/Life"))
        #expect(!LifeProcesses.isEmbeddedClient(executable: "/Applications/Life.app/Contents/Helpers/life"))
        #expect(
            !LifeProcesses.isEmbeddedClient(
                executable: "/Applications/Life.app.old/Contents/Helpers/Life.app/Contents/MacOS/Life"))
        #expect(!LifeProcesses.isFromApp(executable: "/Applications/Life.app.old/Contents/Helpers/life"))
        #expect(LifeProcesses.arguments(getpid()) == CommandLine.arguments)
        #expect(LifeProcesses.path(getpid()) != nil)
    }

    @MainActor
    @Test("mac-updates-dialogs: a dialog left open on the Mac does not keep an update from quitting Life")
    func openDialog() {
        let dialog = NSAlert().window
        #expect(dialog.preventsApplicationTerminationWhenModal)
        MacUpdates.letDialogsQuit([dialog])
        #expect(!dialog.preventsApplicationTerminationWhenModal)
    }

    @Test("mac-updates-heal: a record nobody can finish is parked or moved aside, never waited on")
    func heal() throws {
        let root = try isolated()
        defer { try? FileManager.default.removeItem(at: root) }
        let file = root.appending(path: "transaction.json")
        let aside = root.appending(path: "transaction.json.unreadable")
        var tx = Transaction(old: "1.0.0", target: "1.1.0", shape: "")
        let folder = root.appending(path: tx.id.uuidString)
        var started = 0
        func heal() { Transaction.heal(root: root, patience: 1) { _ in started += 1 } }

        heal()
        // Its folder is gone: nothing can finish or restore it.
        try Files.saveDurably(tx, file)
        heal()
        #expect(!FileManager.default.fileExists(atPath: file.path))
        #expect(FileManager.default.fileExists(atPath: aside.path))
        try Data("{".utf8).write(to: file)
        heal()
        #expect(!FileManager.default.fileExists(atPath: file.path))
        #expect(started == 0)

        // Watched: left to its watcher.
        try Files.prepare(folder)
        tx.phase = .validating
        try Files.saveDurably(tx, file)
        let lock = try #require(Transaction.watchLock(in: folder))
        heal()
        #expect(Files.read(Transaction.self, file)?.phase == .validating && started == 0)
        // Life quit while downloading: the watcher ends the attempt now, not an hour later. After the hand-over it goes on.
        let cancel = folder.appending(path: "cancel")
        let install = folder.appending(path: "install")
        #expect(!FileManager.default.fileExists(atPath: cancel.path))
        tx.phase = .installing
        try Files.saveDurably(tx, file)
        try Files.save(Files.now, install)
        heal()
        #expect(!FileManager.default.fileExists(atPath: cancel.path))
        Files.remove(install)
        heal()
        #expect(Files.read(UUID.self, cancel) == tx.id && started == 0)
        tx.phase = .validating
        try Files.saveDurably(tx, file)
        close(lock)

        // Nobody watches and no watcher starts.
        heal()
        #expect(Files.read(Transaction.self, file)?.phase == .manual && started == 1)
        let previous = folder.appending(path: "Previous")
        try Files.prepare(previous)
        heal()
        #expect(FileManager.default.fileExists(atPath: previous.path))
        tx.writeBoundaryAt = Files.now
        try Files.saveDurably(tx, file)
        heal()
        #expect(Files.read(Transaction.self, file)?.phase == .repairNeeded)
        #expect(!FileManager.default.fileExists(atPath: previous.path))
        heal()
        #expect(started == 2)

        // One that can't be read now stays.
        chmod(file.path, 0)
        heal()
        #expect(FileManager.default.fileExists(atPath: file.path))
    }

    @Test("mac-updates-parked-clears: a cleared record ends the phone's needs-help, and keeps the failed release out")
    func clearedRecord() throws {
        let root = try isolated()
        defer { try? FileManager.default.removeItem(at: root) }
        let session = UpdateSession(root: root)
        session.status.phase = "manual"
        let file = root.appending(path: "transaction.json")
        try Data("{}".utf8).write(to: file)
        session.clearParked()
        #expect(session.status.phase == "manual")
        Files.remove(file)
        session.clearParked()
        #expect(session.status.phase == "current")
        let current = session.status.current
        try Data("{\"old\":\"\(current)\",\"target\":\"1.1.0\"}".utf8).write(
            to: root.appending(path: "refused.json"))
        session.status.phase = "manual"
        session.clearParked()
        #expect(session.status.phase == "failed" && session.status.target == "1.1.0")
        #expect(RefusedRelease.target(for: current + "0", root: root) == nil)
    }

    @Test func healthWindow() {
        var observation = Observation()
        let attempt = UUID()
        func sample(_ now: Int64, gateway: Int32 = 7, serving: Int32 = 7) -> Bool {
            var health = Health(
                attempt: attempt, version: "2.0.0", gateway: gateway, workers: [gateway, 8], started: 100)
            health.at = now
            return observation.stable(
                health, serving: Serving(pid: serving, at: now), attempt: attempt, version: "2.0.0", after: 90, now: now
            )
        }
        for time: Int64 in stride(from: 1000, through: 81000, by: 10000) { #expect(!sample(time)) }
        #expect(!sample(91000, serving: 42))
        for time: Int64 in stride(from: 101000, through: 181000, by: 10000) { #expect(!sample(time)) }
        #expect(sample(191000))
        #expect(!sample(192000, gateway: 9, serving: 9))
        #expect(!sample(300000, gateway: 9, serving: 9))
    }

    @Test func writeBoundaryRecoveryProtectsMigratedData() throws {
        let oldShape = String(repeating: "a", count: 64)
        let newShape = String(repeating: "b", count: 64)
        var tx = Transaction(
            old: "1.0.0", target: "1.1.0", shape: oldShape, targetShape: newShape, recoveryProtocol: 2)
        // 1. Installing lands in preflight under protocol v2.
        tx.phase = .installing
        #expect(
            tx.nextPhase(
                elapsed: 1000, quiet: true, installed: "1.1.0", cancelled: false, running: false, stable: false)
                == .preflight)
        // 2. Crash or failure BEFORE write boundary still rolls back cleanly.
        tx.phase = .preflight
        let failedPreflight = MigrationProgress(
            attempt: tx.id, version: "1.1.0", stage: "failed", requestWriteBoundary: false, at: tx.since + 5000,
            error: "disk full")
        #expect(
            tx.nextPhase(
                elapsed: 5000, quiet: true, installed: "1.1.0", cancelled: false, running: false, stable: false,
                migration: failedPreflight, now: tx.since + 5000) == .restoring)
        // 3. Requesting the write boundary enters migrating.
        let req = MigrationProgress(
            attempt: tx.id, version: "1.1.0", stage: "migrating", requestWriteBoundary: true, step: 1, total: 3,
            at: tx.since + 6000)
        #expect(
            tx.nextPhase(
                elapsed: 6000, quiet: true, installed: "1.1.0", cancelled: false, running: false, stable: false,
                migration: req, now: tx.since + 6000) == .migrating)
        // 4. Slow migration (> 10 min) with a fresh heartbeat stays in migrating and NEVER rolls back.
        tx.phase = .migrating
        tx.writeBoundaryAt = tx.since + 6000
        let slowElapsed: Int64 = 900_000
        let aliveBeat = MigrationProgress(
            attempt: tx.id, version: "1.1.0", stage: "migrating", requestWriteBoundary: true, step: 2, total: 3,
            at: tx.since + slowElapsed - 10_000)
        #expect(
            tx.nextPhase(
                elapsed: slowElapsed, quiet: true, installed: "1.1.0", cancelled: false, running: false, stable: false,
                migration: aliveBeat, now: tx.since + slowElapsed) == .migrating)
        // 5. Stalled or failed migration AFTER write boundary parks in repairNeeded (NEVER restoring).
        let stalledBeat = MigrationProgress(
            attempt: tx.id, version: "1.1.0", stage: "migrating", requestWriteBoundary: true, step: 2, total: 3,
            at: tx.since + slowElapsed - 130_000)
        #expect(
            tx.nextPhase(
                elapsed: slowElapsed, quiet: true, installed: "1.1.0", cancelled: false, running: false, stable: false,
                migration: stalledBeat, now: tx.since + slowElapsed) == .repairNeeded)
        let failedMigration = MigrationProgress(
            attempt: tx.id, version: "1.1.0", stage: "failed", requestWriteBoundary: true, at: tx.since + slowElapsed,
            error: "schema step failed")
        #expect(
            tx.nextPhase(
                elapsed: slowElapsed, quiet: true, installed: "1.1.0", cancelled: false, running: false, stable: false,
                migration: failedMigration, now: tx.since + slowElapsed) == .repairNeeded)
        // 6. Verifying expires into repairNeeded (never restoring) after write boundary crossed; succeeds on stable.
        let verifyingBeat = MigrationProgress(
            attempt: tx.id, version: "1.1.0", stage: "verifying", requestWriteBoundary: true, step: 3, total: 3,
            at: tx.since + slowElapsed)
        #expect(
            tx.nextPhase(
                elapsed: slowElapsed, quiet: true, installed: "1.1.0", cancelled: false, running: false, stable: false,
                migration: verifyingBeat, now: tx.since + slowElapsed) == .validating)
        tx.phase = .validating
        #expect(
            tx.nextPhase(
                elapsed: 600_000, quiet: true, installed: "1.1.0", cancelled: false, running: false, stable: false)
                == .repairNeeded)
        #expect(
            tx.nextPhase(
                elapsed: 120_000, quiet: true, installed: "1.1.0", cancelled: false, running: false, stable: true)
                == .updated)
    }

    @Test func capabilitiesAreNarrowedAndStaleStageClearsOnFail() throws {
        let root = try isolated()
        defer { try? FileManager.default.removeItem(at: root) }
        let session = UpdateSession(root: root)
        #expect(session.status.capabilities == ["check"])
        _ = session.offer(target: "1.2.3", notes: nil, eligible: false) { _ in _ = () }
        #expect(session.status.capabilities == ["check"])
        _ = session.offer(target: "1.2.3", notes: nil, eligible: true) { _ in _ = () }
        #expect(session.status.capabilities == ["check", "skip"])
        let tx = Transaction(old: "1.0.0", target: "1.2.3", shape: "")
        session.begin(tx)
        #expect(session.status.stage == "preparing")
        #expect(session.status.capabilities == ["check", "cancel"])
        session.fail(reason: "disk_space", requiredBytes: 4_000_000_000)
        #expect(session.status.phase == "failed")
        #expect(session.status.reason == "disk_space")
        #expect(session.status.requiredBytes == 4_000_000_000)
        #expect(session.status.dataState == "untouched")
        #expect(session.status.stage == nil)
        #expect(session.status.progress == nil)
        #expect(session.status.recoveryOfferId != nil)
        #expect(session.status.capabilities == ["check", "retry", "skip"])
    }

    @Test("mac-updates-recovery-retry: failed untouched session issues recoveryOfferId and queues silent retry")
    func recoveryRetryTriggersSilentCheck() throws {
        let root = try isolated()
        defer { try? FileManager.default.removeItem(at: root) }
        let session = UpdateSession(root: root)
        let driver = MacUpdates(session: session)
        driver.automatic = true
        session.status.target = "1.2.0"
        session.fail(reason: "download")
        let recoveryId = try #require(session.status.recoveryOfferId)
        #expect(session.status.capabilities == ["check", "retry", "skip"])
        try Files.save(
            Decision(recoveryOfferId: recoveryId, action: .retry, at: Files.now),
            root.appending(path: "decision-\(recoveryId).json"))
        var checks = 0
        driver.tick {
            checks += 1; return true
        }
        #expect(checks == 1)
        #expect(session.pendingRetryTarget == "1.2.0")
        #expect(session.status.recoveryOfferId == nil)
    }

    @Test("mac-updates-cancel-while-waiting: cancel decision aborts waiting cleanly without marking failed")
    func cancelWhileWaitingClearsActiveAndReturnsToDesktop() async throws {
        let root = try isolated()
        defer { try? FileManager.default.removeItem(at: root) }
        let session = UpdateSession(root: root)
        let driver = MacUpdates(session: session)
        driver.automatic = true
        var activeEvents: [Bool] = []
        session.onActiveChanged = { activeEvents.append($0) }
        var tx = Transaction(old: "1.0.0", target: "1.2.0", shape: "")
        tx.phase = .installing
        let attemptFolder = root.appending(path: tx.id.uuidString)
        try Files.prepare(attemptFolder)
        session.begin(tx)
        driver.readActiveTransaction = { tx }
        var polls = 0
        driver.pollDelay = {
            polls += 1
            if polls == 1 {
                let attemptId = try #require(session.status.attemptId)
                try Files.save(
                    Decision(attemptId: attemptId, action: .cancel, at: Files.now),
                    root.appending(path: "decision-cancel-\(attemptId).json"))
            }
            try await Task.sleep(for: .milliseconds(5))
        }
        let choice: SPUUserUpdateChoice = await withCheckedContinuation { continuation in
            driver.showReady { continuation.resume(returning: $0) }
        }
        #expect(choice == .skip)
        #expect(session.status.phase == "desktop")
        #expect(session.status.deferred == true)
        #expect(session.status.attemptId == nil)
        #expect(!session.isActive)
        #expect(activeEvents == [true, false])
        #expect(UpdateSession.isUserCancelled(tx, root: root))
    }

    @Test("mac-updates-busy-timeout: expired canHandOver fails cleanly with busy_timeout and recoveryOfferId")
    func expiredHandOverFailsWithBusyTimeout() async throws {
        let root = try isolated()
        defer { try? FileManager.default.removeItem(at: root) }
        let session = UpdateSession(root: root)
        let driver = MacUpdates(session: session)
        driver.automatic = true
        session.status.target = "1.2.0"
        let expiredSince = Files.now - 3_500_000
        let tx = Transaction(
            id: UUID(), old: "1.0.0", target: "1.2.0", shape: "", started: expiredSince,
            phase: .installing, since: expiredSince)
        session.begin(tx)
        driver.readActiveTransaction = { tx }
        let choice: SPUUserUpdateChoice = await withCheckedContinuation { continuation in
            driver.showReady { continuation.resume(returning: $0) }
        }
        #expect(choice == .skip)
        #expect(session.status.phase == "failed")
        #expect(session.status.reason == "busy_timeout")
        #expect(session.status.dataState == "untouched")
        #expect(session.status.recoveryOfferId != nil)
        #expect(session.status.capabilities == ["check", "retry", "skip"])
    }

    @Test("mac-updates-disable-while-waiting: turning automatic updates off invokes reply(.skip) without leaking")
    func applyAutomaticFalseWhileWaitingInvokesReplySkip() async throws {
        let root = try isolated()
        defer { try? FileManager.default.removeItem(at: root) }
        let session = UpdateSession(root: root)
        let driver = MacUpdates(session: session)
        driver.automatic = true
        var tx = Transaction(old: "1.0.0", target: "1.2.0", shape: "")
        tx.phase = .installing
        session.begin(tx)
        driver.readActiveTransaction = { tx }
        driver.canDrainCheck = { false }
        driver.pollDelay = {
            driver.disableAutomaticUpdates()
            throw CancellationError()
        }
        let choice: SPUUserUpdateChoice = await withCheckedContinuation { continuation in
            driver.showReady { continuation.resume(returning: $0) }
        }
        #expect(choice == .skip)
        #expect(session.remote == nil)
        #expect(driver.cancelWaiting == nil)
    }

    @Test("mac-updates-cancel-tick-ignored: tick ignores user-cancelled .installing transaction and stays desktop")
    func cancelWhileInstallingIgnoredByTickUntilRecoverySettles() throws {
        let root = try isolated()
        defer { try? FileManager.default.removeItem(at: root) }
        let session = UpdateSession(root: root)
        session.status.current = "1.0.0"
        let driver = MacUpdates(session: session)
        driver.automatic = true
        var tx = Transaction(old: "1.0.0", target: "1.2.0", shape: "")
        tx.phase = .installing
        let attemptFolder = root.appending(path: tx.id.uuidString)
        try Files.prepare(attemptFolder)
        session.begin(tx)
        session.cancelRemote()
        #expect(session.status.phase == "desktop")
        #expect(UpdateSession.isUserCancelled(tx, root: root))
        // Before LifeRecovery settles tx to .failed, tick() still sees tx.phase == .installing.
        driver.readActiveTransaction = { tx }
        driver.tick()
        #expect(session.status.phase == "desktop")
        #expect(session.status.attemptId == nil)
        // Once LifeRecovery moves tx to .failed, tick() still ignores it cleanly.
        tx.phase = .failed
        driver.readActiveTransaction = { tx }
        driver.tick()
        #expect(session.status.phase == "desktop")
    }

    @Test("mac-updates-installing-before-drain: publishes phase=installing and reason=nil before drainForUpdate runs")
    func installingPhasePublishedBeforeDrainForUpdate() async throws {
        let root = try isolated()
        defer { try? FileManager.default.removeItem(at: root) }
        let session = UpdateSession(root: root)
        let driver = MacUpdates(session: session)
        driver.automatic = true
        var tx = Transaction(old: "1.0.0", target: "1.2.0", shape: "")
        tx.phase = .installing
        session.begin(tx)
        driver.readActiveTransaction = { tx }
        driver.canDrainCheck = { true }
        driver.relaunchRefusal = { _ in nil }
        driver.clearLeftovers = { nil }
        driver.handOverAction = { _ in true }
        var phaseDuringDrain: String?
        var reasonDuringDrain: String?
        driver.drainAction = {
            let published = Files.read(UpdateStatus.self, root.appending(path: "status.json"))
            phaseDuringDrain = published?.phase
            reasonDuringDrain = published?.reason
            return true
        }
        let choice: SPUUserUpdateChoice = await withCheckedContinuation { continuation in
            driver.showReady { continuation.resume(returning: $0) }
        }
        #expect(choice == .install)
        #expect(phaseDuringDrain == "installing")
        #expect(reasonDuringDrain == nil)
    }

    /// An attempt waiting to hand over, with nothing busy.
    private func readyToInstall(_ session: UpdateSession, _ tx: Transaction) -> MacUpdates {
        let driver = MacUpdates(session: session)
        driver.automatic = true
        driver.pollDelay = { try await Task.sleep(for: .milliseconds(5)) }
        session.begin(tx)
        driver.readActiveTransaction = { tx }
        driver.canDrainCheck = { true }
        driver.relaunchRefusal = { _ in nil }
        driver.drainAction = { true }
        driver.handOverAction = { _ in true }
        return driver
    }

    @Test(
        "mac-updates-leftovers: a command that would not end is waited for once more, then named",
        arguments: [LifeProcesses.Leftover.command, .job])
    func leftoverIsTriedTwice(left: LifeProcesses.Leftover) async throws {
        for endsAtLast in [true, false] {
            let root = try isolated()
            defer { Files.remove(root) }
            let session = UpdateSession(root: root)
            var tx = Transaction(old: "1.0.0", target: "1.2.0", shape: "")
            tx.phase = .installing
            let driver = readyToInstall(session, tx)
            driver.clearAgainAfterMs = 30
            var tries = 0
            var between: UpdateStatus?
            driver.clearLeftovers = {
                tries += 1
                return tries == 2 && endsAtLast ? nil : left
            }
            driver.canDrainCheck = {
                if tries == 1 { between = session.status }
                return true
            }
            var handedOver = 0
            driver.handOverAction = { _ in
                handedOver += 1; return true
            }
            let choice: SPUUserUpdateChoice = await withCheckedContinuation { continuation in
                driver.showReady { continuation.resume(returning: $0) }
            }
            #expect(tries == 2)
            #expect(between?.phase == "waiting" && between?.capabilities == ["check", "cancel"])
            #expect(handedOver == (endsAtLast ? 1 : 0))
            #expect(choice == (endsAtLast ? .install : .skip))
            #expect(session.status.phase == (endsAtLast ? "installing" : "failed"))
            #expect(session.status.reason == (endsAtLast ? nil : left.rawValue))
        }
    }

    @Test(
        "mac-updates-named-refusal: what stops the hand-over is told by its name",
        arguments: ["watcher", "check_failed"])
    func refusalIsNamed(reason: String) async throws {
        let root = try isolated()
        defer { Files.remove(root) }
        let session = UpdateSession(root: root)
        var tx = Transaction(old: "1.0.0", target: "1.2.0", shape: "")
        tx.phase = .installing
        let driver = readyToInstall(session, tx)
        driver.relaunchRefusal = { _ in reason }
        driver.drainAction = {
            Issue.record("nothing stops"); return false
        }
        let choice: SPUUserUpdateChoice = await withCheckedContinuation { continuation in
            driver.showReady { continuation.resume(returning: $0) }
        }
        #expect(choice == .skip && session.status.reason == reason)
    }

    @Test("mac-updates-reasons: Sparkle's and Life's own failures have their names")
    func failureReasons() {
        func sparkle(_ code: Int) -> NSError { NSError(domain: SUSparkleErrorDomain, code: code) }
        #expect(UpdateSession.failureReason(for: sparkle(3001)) == "signature")
        #expect(UpdateSession.failureReason(for: sparkle(3002)) == "signature")
        #expect(UpdateSession.failureReason(for: sparkle(3000)) == "unpack")
        #expect(UpdateSession.failureReason(for: RecoveryError.unsafe) == "check_failed")
        #expect(UpdateSession.failureReason(for: RecoveryError.watcher) == "watcher")
        #expect(UpdateSession.failureReason(for: sparkle(5000)) == "unknown")
    }

    @Test("mac-updates-done-is-serving: shown as updated once Life works, and as put back if the watcher does that")
    func doneMeansServing() throws {
        let same = String(repeating: "a", count: 64)
        let other = String(repeating: "b", count: 64)
        let root = try isolated()
        defer { Files.remove(root) }
        let session = UpdateSession(root: root)
        session.status = UpdateStatus(current: "1.2.0")
        let driver = MacUpdates(session: session)
        driver.automatic = true
        var tx = Transaction(old: "1.0.0", target: "1.2.0", shape: same, targetShape: other, recoveryProtocol: 2)
        tx.phase = .preflight
        driver.readActiveTransaction = { tx }
        driver.servingGateway = { 7 }
        func shown() -> String {
            driver.tick {
                Issue.record("no lookup while watched"); return true
            }; return session.status.phase
        }
        func serve(_ pid: Int32, at: Int64) throws {
            try Files.save(Serving(pid: pid, at: at), root.appending(path: "serving.json"))
        }

        #expect(shown() == "checking")
        try serve(7, at: Files.now)
        // A conversion is still to come.
        #expect(shown() == "checking")
        tx.phase = .migrating
        #expect(shown() == "checking")
        tx.phase = .validating
        // The connector of before the restart, a silent one, or a missing worker is not Life working.
        try serve(8, at: Files.now)
        #expect(shown() == "checking")
        try serve(7, at: session.started - 1)
        #expect(shown() == "checking")
        try serve(7, at: Files.now)
        driver.servingGateway = { nil }
        #expect(shown() == "checking")
        driver.servingGateway = { 7 }
        try Files.save(Files.now, root.appending(path: "check.json"))
        try Files.save(
            LastFailure(attemptId: "x", phase: "failed", target: nil, reason: nil, dataState: nil, at: 1),
            session.lastFailureFile)
        #expect(shown() == "updated")
        #expect(session.status.dataState == nil && session.status.capabilities == [])
        // The phone's check and the last failure wait for the watcher.
        #expect(FileManager.default.fileExists(atPath: root.appending(path: "check.json").path))
        #expect(FileManager.default.fileExists(atPath: session.lastFailureFile.path))

        tx.phase = .updated
        var lookups = 0
        driver.tick {
            lookups += 1; return true
        }
        #expect(session.status.dataState == "verified" && session.status.capabilities == ["check"])
        #expect(lookups == 1)
        #expect(!FileManager.default.fileExists(atPath: session.lastFailureFile.path))

        // The same data format has nothing to convert. Put back afterwards, the phone is told.
        session.status = UpdateStatus(current: "1.2.0")
        tx = Transaction(old: "1.0.0", target: "1.2.0", shape: same, targetShape: same, recoveryProtocol: 2)
        tx.phase = .preflight
        #expect(shown() == "updated")
        tx.phase = .restoring
        #expect(shown() == "checking" && session.status.stage == "recovering")
        session.status = UpdateStatus(current: "1.0.0")
        tx.phase = .rolledBack
        driver.tick { true }
        #expect(session.status.phase == "rolledBack")
    }

    @Test("mac-updates-one-quiet: a short pause with the new version in place, the long one without it")
    func quietPause() {
        var tx = Transaction(old: "1.0.0", target: "1.2.0", shape: "")
        #expect(tx.quietNeeded(installed: "1.2.0") == 2000)
        for installed in [nil, "1.0.0", "9.9.9"] { #expect(tx.quietNeeded(installed: installed) == 10000) }
        tx.phase = .installing
        #expect(!tx.looksOften(handedOver: false) && tx.looksOften(handedOver: true))
        tx.phase = .validating
        #expect(!tx.looksOften(handedOver: true))
    }

    /// An offer on the phone whose hour is over or that he asked to look up again.
    private func offered(_ root: URL) throws -> (UpdateSession, MacUpdates, String, () -> [SPUUserUpdateChoice]) {
        let session = UpdateSession(root: root)
        let driver = MacUpdates(session: session)
        driver.automatic = true
        driver.standard = SparkleWindow()
        var replies: [SPUUserUpdateChoice] = []
        _ = session.offer(target: "1.2.0", notes: "New", eligible: true) { replies.append($0) }
        session.candidate = Transaction(old: "1.0.0", target: "1.2.0", shape: "")
        return (session, driver, try #require(session.status.offerId), { replies })
    }

    @Test("mac-updates-fresh-offer: a check looks past an unanswered offer, which stays on screen meanwhile")
    func offersStayFresh() throws {
        let root = try isolated()
        defer { Files.remove(root) }
        let (session, driver, id, replies) = try offered(root)
        #expect(!session.isStale(now: Files.now) && session.isStale(now: Files.now + 3_600_000))
        try Files.save(Files.now, root.appending(path: "check.json"))
        #expect(session.hasRequest)
        // Sparkle is still ending the old session: tried again at the next tick.
        driver.tick { false }
        #expect(replies() == [.dismiss] && session.hasRequest)
        driver.dismissUpdateInstallation()
        driver.lookupEnded(isGone: true)
        #expect(session.status.phase == "available" && session.status.offerId == id)
        driver.tick { true }
        #expect(!session.hasRequest)

        // The same release keeps the offer, so a tap made meanwhile counts.
        _ = session.offer(target: "1.2.0", notes: "New", eligible: true) { _ in }
        #expect(session.status.offerId == id && session.refresh == nil)
        // A newer one never takes the old answer.
        session.beginRefresh()
        _ = session.offer(target: "1.3.0", notes: "New", eligible: true) { _ in }
        #expect(session.status.offerId != nil && session.status.offerId != id)
    }

    @Test("mac-updates-refresh-waits: an offer survives its hourly lookup while Sparkle still ends the old session")
    func refreshWaitsForSparkle() throws {
        final class Lookup: BackgroundLookup {
            let canCheckForUpdates = true
            var sessionInProgress = true
            var lookups = 0
            func checkForUpdatesInBackground() { if !sessionInProgress { lookups += 1 } }
        }
        let root = try isolated()
        defer { Files.remove(root) }
        let (session, driver, id, _) = try offered(root)
        let lookup = Lookup()
        driver.lookup = lookup
        driver.startUpdater = {}
        driver.apply(automatic: true, hostHeartbeat: false)
        session.beginRefresh()
        driver.tick()
        // The old session's own end is reported like a lookup that found nothing.
        driver.lookupEnded(isGone: true)
        #expect(session.status.offerId == id && session.status.phase == "available" && lookup.lookups == 0)
        lookup.sessionInProgress = false
        driver.tick()
        #expect(lookup.lookups == 1 && session.refresh?.isChecking == true)
    }

    @Test("mac-updates-refresh-ends: a failed lookup keeps the offer, a withdrawn release ends it")
    func refreshEnds() throws {
        for isGone in [false, true] {
            let root = try isolated()
            defer { Files.remove(root) }
            let (session, driver, id, _) = try offered(root)
            try Files.save(Files.now, root.appending(path: "check.json"))
            driver.tick { true }
            driver.lookupEnded(isGone: isGone)
            #expect(session.status.phase == (isGone ? "current" : "available"))
            #expect(session.status.offerId == (isGone ? nil : id))
        }
    }

    @Test("mac-updates-tap-in-refresh: Update tapped while the offer is looked up starts that version alone")
    func updateDuringRefresh() throws {
        let root = try isolated()
        defer { Files.remove(root) }
        let (session, driver, id, _) = try offered(root)
        try Files.save(Files.now, root.appending(path: "check.json"))
        driver.tick { false }
        try Files.save(
            Decision(offerId: id, action: .update, at: Files.now), root.appending(path: "decision-\(id).json"))
        var lookups = 0
        driver.tick {
            lookups += 1; return true
        }
        #expect(lookups == 1 && session.pendingRetryTarget == "1.2.0" && session.status.phase == "waiting")
        // Only the version he saw goes on by itself.
        #expect(!driver.updateFoundSuppression(for: "1.3.0", userInitiated: false).isPendingRetry)
        session.pendingRetryTarget = "1.2.0"
        #expect(driver.updateFoundSuppression(for: "1.2.0", userInitiated: false).isPendingRetry)
        // A lookup that failed says so, and can be tried again.
        session.pendingRetryTarget = "1.2.0"
        driver.lookupEnded(isGone: false)
        #expect(session.status.phase == "failed" && session.status.reason == "download")
        #expect(session.status.recoveryOfferId != nil && session.pendingRetryTarget == nil)
    }

    @Test("mac-updates-skip-in-refresh: a skip while the offer is looked up is told to Sparkle once it finds it")
    func skipDuringRefresh() throws {
        let root = try isolated()
        defer { Files.remove(root) }
        let (session, driver, id, _) = try offered(root)
        try Files.save(Files.now, root.appending(path: "check.json"))
        driver.tick { false }
        try Files.save(Decision(offerId: id, action: .skip, at: Files.now), root.appending(path: "decision-\(id).json"))
        driver.tick { true }
        #expect(session.status.phase == "current" && session.pendingSkipTarget == "1.2.0")
    }

    @Test(
        "mac-updates-pending-retry-bypasses-suppression: phone retry bypasses prior failed suppression in showUpdateFound"
    )
    func pendingRetryTargetBypassesPriorFailedSuppression() throws {
        let root = try isolated()
        defer { try? FileManager.default.removeItem(at: root) }
        let session = UpdateSession(root: root)
        let driver = MacUpdates(session: session)
        driver.automatic = true
        var failedTx = Transaction(old: "1.0.0", target: "1.2.0", shape: "")
        failedTx.phase = .failed
        driver.readActiveTransaction = { failedTx }
        // Without pendingRetryTarget, a background check is suppressed after a prior .failed transaction.
        let beforeRetry = driver.updateFoundSuppression(for: "1.2.0", userInitiated: false)
        #expect(beforeRetry.suppressed == true)
        #expect(beforeRetry.isPendingRetry == false)
        // With pendingRetryTarget set by phone recovery retry, suppression is bypassed and target consumed.
        session.pendingRetryTarget = "1.2.0"
        let duringRetry = driver.updateFoundSuppression(for: "1.2.0", userInitiated: false)
        #expect(duringRetry.suppressed == false)
        #expect(duringRetry.isPendingRetry == true)
        #expect(session.pendingRetryTarget == nil)
        // A rolledBack transaction stays suppressed (computer-only on Mac) even if pendingRetryTarget were set? No — recoveryChoice never sets retry on rolledBack, and a non-retry background check is suppressed.
        var rolledBackTx = Transaction(old: "1.0.0", target: "1.2.0", shape: "")
        rolledBackTx.phase = .rolledBack
        driver.readActiveTransaction = { rolledBackTx }
        let rolledBackCheck = driver.updateFoundSuppression(for: "1.2.0", userInitiated: false)
        #expect(rolledBackCheck.suppressed == true)
    }

    @Test(
        "mac-updates-local-progress: an install accepted on the Mac shows its bytes, waits for the click, never sticks")
    func localInstallIsFollowed() throws {
        let root = try isolated()
        defer { try? FileManager.default.removeItem(at: root) }
        let session = UpdateSession(root: root)
        let driver = MacUpdates(session: session)
        let window = SparkleWindow()
        driver.standard = window
        func accept() {
            let id = session.offer(target: "1.2.3", notes: nil, eligible: false) { _ in
                Issue.record("unexpected reply")
            }
            _ = session.take(id)
            session.status.phase = "downloading"
        }
        accept()
        driver.showDownloadInitiated { Issue.record("nothing cancels") }
        driver.showDownloadDidReceiveData(ofLength: 40)
        #expect(session.status.progress?.total == nil)
        driver.showDownloadDidReceiveExpectedContentLength(100)
        driver.showDownloadDidReceiveData(ofLength: 90)
        #expect(session.status.progress?.completed == 100 && session.status.progress?.total == 100)
        driver.showDownloadDidStartExtractingUpdate()
        #expect(session.status.phase == "waiting" && session.status.progress == nil)
        #expect(session.status.attemptId == nil)
        driver.dismissUpdateInstallation()
        #expect(session.status.phase == "desktop" && session.status.deferred == true)

        accept()
        var chosen: SPUUserUpdateChoice?
        driver.showReady { chosen = $0 }
        #expect(session.status.phase == "waiting" && chosen == nil)
        window.click?(.install)
        #expect(session.status.phase == "installing" && chosen == .install)
        driver.dismissUpdateInstallation()
        #expect(session.status.phase == "installing")
    }

    @Test("pr1-case-1-slow-arm: fresh arm timestamp after 9m wait + 6m copy/verify and partial-arm cleanup")
    func slowArmStampsFreshSinceAndCleansPartialArmFailure() throws {
        let root = try isolated()
        defer { Files.remove(root) }
        let t0: Int64 = 1_700_000_000_000
        let tx = Transaction(
            id: UUID(), old: "1.3.0", target: "1.4.0", shape: String(repeating: "a", count: 64),
            targetShape: String(repeating: "a", count: 64), recoveryProtocol: 2, started: t0,
            phase: .prepared, since: t0)
        let folder = root.appending(path: tx.id.uuidString)
        try Files.prepare(folder)
        let txFile = root.appending(path: "transaction.json")
        let cancelFile = folder.appending(path: "cancel")
        let armFinishedAt = t0 + 15 * 60_000  // 9m initial wait + 6m backup/signature verification
        var removedJob = 0
        let armed = try tx.finalizeArm(
            file: txFile,
            cancelFile: cancelFile,
            writeJob: {},
            launch: {},
            removeJob: { removedJob += 1 },
            now: { armFinishedAt })
        #expect(armed.started == t0)
        #expect(armed.since == armFinishedAt)
        #expect(armed.phase == .prepared)
        #expect(removedJob == 0)
        let persisted = try #require(Files.read(Transaction.self, txFile))
        #expect(persisted.started == t0)
        #expect(persisted.since == armFinishedAt)
        // First watcher tick 1s after arming must NOT expire!
        #expect(persisted.preparedStep(now: armFinishedAt + 1_000, cancelled: false, begun: false) == nil)

        // Partial-arm failure: launch throws after saveDurably -> writes cancel, removes job, marks .failed.
        #expect(throws: RecoveryError.self) {
            _ = try tx.finalizeArm(
                file: txFile,
                cancelFile: cancelFile,
                writeJob: {},
                launch: { throw RecoveryError.unsafe },
                removeJob: { removedJob += 1 },
                now: { armFinishedAt + 5_000 })
        }
        #expect(removedJob == 1)
        #expect(Files.read(UUID.self, cancelFile) == tx.id)
        #expect(Files.read(Transaction.self, txFile)?.phase == .failed)
    }

    @Test("pr1-case-2-watcher-prepared-step: production preparedStep stays prepared, begins, or expires at 5m")
    func watcherPreparedStep() {
        let t0: Int64 = 1_700_000_000_000
        let armedAt = t0 + 556_000
        let tx = Transaction(
            id: UUID(), old: "1.3.0", target: "1.4.0", shape: "", started: t0, phase: .prepared, since: armedAt)
        #expect(tx.preparedStep(now: armedAt + 1_000, cancelled: false, begun: false) == nil)
        #expect(tx.preparedStep(now: armedAt + 1_000, cancelled: false, begun: true) == .installing)
        #expect(tx.preparedStep(now: armedAt + 1_000, cancelled: true, begun: false) == .failed)
        #expect(tx.preparedStep(now: armedAt + 299_999, cancelled: false, begun: false) == nil)
        #expect(tx.preparedStep(now: armedAt + 300_000, cancelled: false, begun: false) == .failed)
    }

    @Test("pr1-case-3-no-second-prepared-idle-gate: busy again during arm still writes begin and starts download")
    func busyDuringArmStillStartsDownloadImmediately() async throws {
        let root = try isolated()
        defer { Files.remove(root) }
        let session = UpdateSession(root: root)
        let driver = MacUpdates(session: session)
        driver.automatic = true
        driver.pollDelay = { try await Task.sleep(for: .milliseconds(5)) }

        var isIdle = true
        driver.canDrainCheck = { isIdle }

        var tx = Transaction(old: "1.3.0", target: "1.4.0", shape: "")
        let folder = root.appending(path: tx.id.uuidString)
        try Files.prepare(folder)
        var currentTx: Transaction?

        driver.armAction = { armedTx, _ in
            // Host becomes busy again while arming (and stays busy).
            isIdle = false
            tx.phase = .prepared
            currentTx = armedTx
        }
        driver.readActiveTransaction = {
            if let cur = currentTx, cur.phase == .prepared,
                Files.read(UUID.self, folder.appending(path: "begin")) == cur.id
            {
                var installing = cur
                installing.phase = .installing
                currentTx = installing
                return installing
            }
            return currentTx
        }

        let choice: SPUUserUpdateChoice = await withCheckedContinuation { continuation in
            driver.beginRemote(tx: tx, size: 1024) { continuation.resume(returning: $0) }
        }
        #expect(choice == .install)
        #expect(session.status.phase == "downloading")
        #expect(Files.read(UUID.self, folder.appending(path: "begin")) == tx.id)
    }

    @Test("pr1-case-4-migration-skew: tolerates 1ms..5s forward skew on migration.at, rejects >5s skew or 120s stall")
    func migrationClockSkewTolerance() {
        let shapeA = String(repeating: "a", count: 64)
        let shapeB = String(repeating: "b", count: 64)
        let t0: Int64 = 1_700_000_000_000
        let tx = Transaction(
            id: UUID(), old: "1.3.0", target: "1.4.0", shape: shapeA, targetShape: shapeB,
            recoveryProtocol: 2, started: t0, phase: .migrating, since: t0, writeBoundaryAt: t0,
            migrationHeartbeatAt: t0)
        let now = t0 + 10_000
        let skew1ms = MigrationProgress(
            attempt: tx.id, version: "1.4.0", stage: "migrating", requestWriteBoundary: true, at: now + 1)
        #expect(
            tx.nextPhase(
                elapsed: 10_000, quiet: true, installed: "1.4.0", cancelled: false, running: false, stable: false,
                migration: skew1ms, now: now) == .migrating)
        let skew5s = MigrationProgress(
            attempt: tx.id, version: "1.4.0", stage: "migrating", requestWriteBoundary: true, at: now + 5_000)
        #expect(
            tx.nextPhase(
                elapsed: 10_000, quiet: true, installed: "1.4.0", cancelled: false, running: false, stable: false,
                migration: skew5s, now: now) == .migrating)
        let skewTooLarge = MigrationProgress(
            attempt: tx.id, version: "1.4.0", stage: "migrating", requestWriteBoundary: true, at: now + 5_001)
        #expect(
            tx.nextPhase(
                elapsed: 10_000, quiet: true, installed: "1.4.0", cancelled: false, running: false, stable: false,
                migration: skewTooLarge, now: now) == .repairNeeded)
        let stalled = MigrationProgress(
            attempt: tx.id, version: "1.4.0", stage: "migrating", requestWriteBoundary: true, at: now - 120_000)
        #expect(
            tx.nextPhase(
                elapsed: 10_000, quiet: true, installed: "1.4.0", cancelled: false, running: false, stable: false,
                migration: stalled, now: now) == .repairNeeded)
    }

    @Test("pr1-case-5-download-clock: tick 1 non-negative, 58m active download survives, 60m idle & 4h cap expire")
    func downloadProgressClockThroughNextPhase() {
        let minute: Int64 = 60_000
        let t0: Int64 = 1_700_000_000_000
        let tx = Transaction(
            id: UUID(), old: "1.3.0", target: "1.4.0", shape: "", started: t0, phase: .installing, since: t0)
        // Tick 1 (now == since, no beat): elapsed is 0 (never negative) -> stays .installing.
        let e0 = tx.elapsed(now: t0, installingSince: nil, downloadBeatAt: nil)
        #expect(e0 == 0)
        #expect(
            tx.nextPhase(elapsed: e0, quiet: true, installed: "1.3.0", cancelled: false, running: true, stable: false)
                == .installing)
        // 58m continuous download (beat 15s ago): elapsed == 0, canHandOver == true, stays .installing.
        let t58 = t0 + 58 * minute
        let e58 = tx.elapsed(now: t58, installingSince: nil, downloadBeatAt: t58 - 15_000)
        #expect(e58 == 0)
        #expect(tx.canHandOver(now: t58, downloadBeatAt: t58 - 15_000))
        #expect(
            tx.nextPhase(elapsed: e58, quiet: true, installed: "1.3.0", cancelled: false, running: true, stable: false)
                == .installing)
        // 60m idle without progress: elapsed == 600_000 (expired), canHandOver == false.
        let t60 = t0 + 60 * minute
        let e60 = tx.elapsed(now: t60, installingSince: nil, downloadBeatAt: nil)
        #expect(e60 == 600_000)
        #expect(!tx.canHandOver(now: t60, downloadBeatAt: nil))
        #expect(
            tx.nextPhase(elapsed: e60, quiet: true, installed: "1.3.0", cancelled: false, running: true, stable: false)
                == .failed)
        // 4h absolute cap even with fresh download beat: elapsed == 600_000 (expired), canHandOver == false.
        let t240 = t0 + 240 * minute
        let e240 = tx.elapsed(now: t240, installingSince: nil, downloadBeatAt: t240)
        #expect(e240 == 600_000)
        #expect(!tx.canHandOver(now: t240, downloadBeatAt: t240))
        #expect(
            tx.nextPhase(elapsed: e240, quiet: true, installed: "1.3.0", cancelled: false, running: true, stable: false)
                == .failed)
        // Genuine backward clock regression: elapsed < 0 -> .manual.
        let eBack = tx.elapsed(now: t0 - 1, installingSince: nil, downloadBeatAt: nil)
        #expect(eBack < 0)
        #expect(
            tx.nextPhase(
                elapsed: eBack, quiet: true, installed: "1.3.0", cancelled: false, running: true, stable: false)
                == .manual)
        // Backward clock after handover (now < installingSince): elapsed < 0 -> .manual.
        let eInstallBack = tx.elapsed(now: t0 + 5_000, installingSince: t0 + 10_000, downloadBeatAt: nil)
        #expect(eInstallBack < 0)
        #expect(
            tx.nextPhase(
                elapsed: eInstallBack, quiet: true, installed: "1.3.0", cancelled: false, running: true, stable: false)
                == .manual)
    }

    @Test(
        "pr1-case-6-retry-unavailable: canCheckForUpdates==false clears pendingRetryTarget and reissues recoveryOfferId"
    )
    func retryUnavailablePreservesActionableRecoveryOffer() throws {
        let root = try isolated()
        defer { Files.remove(root) }
        let session = UpdateSession(root: root)
        let driver = MacUpdates(session: session)
        driver.automatic = true
        session.status.target = "1.4.0"
        session.fail(reason: "download")
        let firstRecoveryId = try #require(session.status.recoveryOfferId)
        try Files.save(
            Decision(recoveryOfferId: firstRecoveryId, action: .retry, at: Files.now),
            root.appending(path: "decision-\(firstRecoveryId).json"))
        driver.tick { false }
        #expect(session.pendingRetryTarget == nil)
        #expect(session.status.phase == "failed")
        #expect(session.status.recoveryOfferId != nil)
        #expect(session.status.recoveryOfferId != firstRecoveryId)
        #expect(session.status.capabilities == ["check", "retry", "skip"])
    }

    @Test("pr1-case-7-old-callback-interference: releasing cancelled A's suspended task never touches attempt B")
    func oldTaskReleaseDoesNotInterfereWithNewAttempt() async throws {
        let root = try isolated()
        defer { Files.remove(root) }
        let session = UpdateSession(root: root)
        let driver = MacUpdates(session: session)
        driver.automatic = true
        driver.canDrainCheck = { false }

        var txA = Transaction(old: "1.3.0", target: "1.4.0", shape: "")
        txA.phase = .installing
        try Files.prepare(root.appending(path: txA.id.uuidString))
        var txB = Transaction(old: "1.3.0", target: "1.4.0", shape: "")
        txB.phase = .installing
        try Files.prepare(root.appending(path: txB.id.uuidString))

        var activeTx: Transaction? = txA
        driver.readActiveTransaction = { activeTx }

        var releaseA: CheckedContinuation<Void, Never>?
        var enteredPollA: CheckedContinuation<Void, Never>?
        var pollCount = 0
        driver.pollDelay = {
            pollCount += 1
            if pollCount == 1 {
                enteredPollA?.resume()
                enteredPollA = nil
                await withCheckedContinuation { releaseA = $0 }
            } else {
                try await Task.sleep(for: .milliseconds(5))
            }
        }

        session.begin(txA)
        var choiceA: SPUUserUpdateChoice?
        await withCheckedContinuation { (entered: CheckedContinuation<Void, Never>) in
            enteredPollA = entered
            driver.showReady { choiceA = $0 }
        }
        // Cancel A and finish Sparkle's dismissal so attempt B can start.
        let idA = try #require(session.status.attemptId)
        try Files.save(
            Decision(attemptId: idA, action: .cancel, at: Files.now),
            root.appending(path: "decision-cancel-\(idA).json"))
        driver.tick()
        #expect(choiceA == .skip)
        #expect(session.isCancellingSparkleSession)
        driver.dismissUpdateInstallation()
        #expect(!session.isCancellingSparkleSession)

        // Start attempt B while A's suspended Task is still waiting on releaseA.
        activeTx = txB
        session.begin(txB)
        #expect(session.remote?.id == txB.id)
        #expect(session.status.phase == "waiting")

        // Now release A's suspended Task and let it unwind.
        releaseA?.resume()
        releaseA = nil
        try await Task.sleep(for: .milliseconds(30))

        // Attempt B must remain completely intact!
        #expect(session.remote?.id == txB.id)
        #expect(session.status.attemptId == txB.id.uuidString.lowercased())
        #expect(session.status.phase == "waiting")
    }

    @Test("pr1-case-8-extraction-cancel: cancelling after cancelDownload cleared makes showReady reply .skip")
    func extractionCancellationRepliesSkipWithoutLocalUI() async throws {
        let root = try isolated()
        defer { Files.remove(root) }
        let session = UpdateSession(root: root)
        let driver = MacUpdates(session: session)
        let window = SparkleWindow()
        driver.standard = window
        driver.automatic = true

        var tx = Transaction(old: "1.3.0", target: "1.4.0", shape: "")
        tx.phase = .installing
        try Files.prepare(root.appending(path: tx.id.uuidString))
        session.begin(tx)
        driver.showDownloadInitiated {}
        driver.showDownloadDidStartExtractingUpdate()
        #expect(driver.cancelDownload == nil)

        // User cancels during extraction.
        let id = try #require(session.status.attemptId)
        try Files.save(
            Decision(attemptId: id, action: .cancel, at: Files.now),
            root.appending(path: "decision-cancel-\(id).json"))
        driver.tick()
        #expect(session.isCancellingSparkleSession)
        #expect(session.status.phase == "desktop")
        #expect(session.status.target == nil)

        // Sparkle finishes extraction and invokes showReady: must reply .skip immediately, never touching standard UI.
        var readyChoice: SPUUserUpdateChoice?
        driver.showReady { readyChoice = $0 }
        #expect(readyChoice == .skip)
        #expect(window.click == nil)
    }

    @Test("pr1-case-9-serialized-cancel: barrier blocks new offers & late callbacks until dismissUpdateInstallation")
    func serializedSparkleCancellationBarrier() throws {
        let root = try isolated()
        defer { Files.remove(root) }
        let session = UpdateSession(root: root)
        let driver = MacUpdates(session: session)
        let window = SparkleWindow()
        driver.standard = window
        driver.automatic = true

        var txA = Transaction(old: "1.3.0", target: "1.4.0", shape: "")
        txA.phase = .installing
        try Files.prepare(root.appending(path: txA.id.uuidString))
        session.begin(txA)
        let idA = try #require(session.status.attemptId)
        try Files.save(
            Decision(attemptId: idA, action: .cancel, at: Files.now),
            root.appending(path: "decision-cancel-\(idA).json"))
        driver.tick()
        #expect(session.isCancellingSparkleSession)
        #expect(session.status.phase == "desktop")
        #expect(session.status.target == nil)

        // Late Sparkle callbacks for cancelling session A are ignored / acknowledged cleanly without failing.
        driver.showDownloadDidReceiveExpectedContentLength(1000)
        driver.showDownloadDidReceiveData(ofLength: 500)
        driver.showDownloadDidStartExtractingUpdate()
        #expect(session.status.phase == "desktop")
        #expect(session.status.progress == nil)

        var readyChoice: SPUUserUpdateChoice?
        driver.showReady { readyChoice = $0 }
        #expect(readyChoice == .skip)

        var errAck = 0
        driver.showUpdaterError(RecoveryError.unsafe) { errAck += 1 }
        driver.showUpdateNotFoundWithError(RecoveryError.unsafe) { errAck += 1 }
        #expect(errAck == 2)
        #expect(session.status.phase == "desktop")

        // New check/offer is NOT processed by tick() while barrier holds.
        var checks = 0
        try Files.save(Files.now, root.appending(path: "check.json"))
        driver.tick {
            checks += 1; return true
        }
        #expect(checks == 0)

        // Dismissal lifts the barrier; attempt B can now run cleanly.
        driver.dismissUpdateInstallation()
        #expect(!session.isCancellingSparkleSession)
        let txB = Transaction(old: "1.3.0", target: "1.4.0", shape: "")
        session.begin(txB)
        #expect(session.remote?.id == txB.id)
        #expect(session.status.phase == "waiting")
    }

    @Test("pr1-case-16-mac-durable-failure-no-resurrection: idempotent at & skip suppresses restart resurrection")
    func macDurableFailureIdempotencyAndNoLiveResurrection() throws {
        let root = try isolated()
        defer { Files.remove(root) }
        let originalAt: Int64 = 1_700_000_000_000
        let tx = Transaction(
            id: UUID(), old: "1.3.0", target: "1.4.0", shape: "", started: originalAt - 5_000,
            phase: .failed, since: originalAt)
        let session = UpdateSession(root: root)
        session.status.current = "1.3.0"
        let driver = MacUpdates(session: session)
        driver.automatic = true
        driver.readActiveTransaction = { tx }

        driver.tick()
        #expect(session.status.phase == "failed")
        #expect(session.status.capabilities == ["check", "retry", "skip"])
        #expect(session.status.attemptId == tx.id.uuidString.lowercased())
        let firstRecord = try #require(Files.read(LastFailure.self, session.lastFailureFile))
        #expect(firstRecord.attemptId == tx.id.uuidString.lowercased())
        #expect(firstRecord.at == originalAt)
        #expect(firstRecord.cleared == nil)

        // Repeated ticks never refresh `at`.
        driver.tick()
        let secondRecord = try #require(Files.read(LastFailure.self, session.lastFailureFile))
        #expect(secondRecord.at == originalAt)

        // Explicit skip clears last-failure.json (keeping attemptId) and moves live status to current.
        let recoveryId = try #require(session.status.recoveryOfferId)
        try Files.save(
            Decision(recoveryOfferId: recoveryId, action: .skip, at: Files.now),
            root.appending(path: "decision-\(recoveryId).json"))
        driver.tick()
        #expect(session.status.phase == "current")
        let clearedRecord = try #require(Files.read(LastFailure.self, session.lastFailureFile))
        #expect(clearedRecord.attemptId == tx.id.uuidString.lowercased())
        #expect(clearedRecord.cleared == true)

        // Simulated host restart with the same failed transaction.json must NOT resurrect the failure!
        let restartedSession = UpdateSession(root: root)
        restartedSession.status.current = "1.3.0"
        let restartedDriver = MacUpdates(session: restartedSession)
        restartedDriver.automatic = true
        restartedDriver.readActiveTransaction = { tx }
        restartedDriver.tick()
        #expect(restartedSession.status.phase == "current")
    }

    @Test(
        "pr1-mac-chronological-and-failure-time: older tx preserves newer failure; new failures stamp occurrence time")
    func macChronologicalReconciliationAndFailureOccurrenceTime() throws {
        let root = try isolated()
        defer { Files.remove(root) }
        let oldAt = Files.now - 3_480_000  // 58m earlier

        // 1. Newly detected delayed pre-arm busy timeout records occurrence time (Files.now), NOT tx.since (58m ago).
        let session = UpdateSession(root: root)
        session.status.current = "1.3.0"
        session.status.target = "1.4.0"
        let preArmTx = Transaction(
            id: UUID(), old: "1.3.0", target: "1.4.0", shape: "", started: oldAt, phase: .prepared, since: oldAt)
        session.begin(preArmTx)
        let beforeFail = Files.now
        session.fail(reason: "busy_timeout")
        #expect(session.status.capabilities == ["check", "retry", "skip"])
        let preArmFail = try #require(Files.read(LastFailure.self, session.lastFailureFile))
        #expect(preArmFail.attemptId == preArmTx.id.uuidString.lowercased())
        #expect(preArmFail.at >= beforeFail)
        #expect(preArmFail.at > oldAt + 3_000_000)

        // 2. Newly detected delayed download failure on an .installing tx also records occurrence time, NOT tx.since.
        let downloadTx = Transaction(
            id: UUID(), old: "1.3.0", target: "1.4.0", shape: "", started: oldAt, phase: .installing, since: oldAt)
        try Files.saveDurably(downloadTx, root.appending(path: "transaction.json"))
        session.begin(downloadTx)
        let beforeDlFail = Files.now
        session.fail(reason: "download")
        let dlFail = try #require(Files.read(LastFailure.self, session.lastFailureFile))
        #expect(dlFail.attemptId == downloadTx.id.uuidString.lowercased())
        #expect(dlFail.at >= beforeDlFail)
        #expect(dlFail.at > oldAt + 3_000_000)

        // 3. Older .updated transaction on disk does NOT clear newer failure B or resurrect .updated across tick/restart.
        let olderUpdatedTx = Transaction(
            id: UUID(), old: "1.2.0", target: "1.3.0", shape: "", started: oldAt - 60_000, phase: .updated,
            since: oldAt)
        let driver = MacUpdates(session: session)
        driver.automatic = true
        driver.readActiveTransaction = { olderUpdatedTx }
        driver.tick()
        #expect(Files.read(LastFailure.self, session.lastFailureFile)?.attemptId == dlFail.attemptId)

        let restartedAfterUpdated = UpdateSession(root: root)
        restartedAfterUpdated.status.current = "1.3.0"
        let restartedDriver1 = MacUpdates(session: restartedAfterUpdated)
        restartedDriver1.automatic = true
        restartedDriver1.readActiveTransaction = { olderUpdatedTx }
        restartedDriver1.tick()
        #expect(restartedAfterUpdated.status.phase == "current")
        #expect(Files.read(LastFailure.self, restartedAfterUpdated.lastFailureFile)?.attemptId == dlFail.attemptId)

        // 4. Older .failed transaction on disk does NOT overwrite newer failure B or resurrect across tick/restart.
        let olderFailedTx = Transaction(
            id: UUID(), old: "1.3.0", target: "1.3.1", shape: "", started: oldAt - 60_000, phase: .failed,
            since: oldAt)
        let restartedAfterFailed = UpdateSession(root: root)
        restartedAfterFailed.status.current = "1.3.0"
        let restartedDriver2 = MacUpdates(session: restartedAfterFailed)
        restartedDriver2.automatic = true
        restartedDriver2.readActiveTransaction = { olderFailedTx }
        restartedDriver2.tick()
        #expect(restartedAfterFailed.status.phase == "current")
        #expect(Files.read(LastFailure.self, restartedAfterFailed.lastFailureFile)?.attemptId == dlFail.attemptId)
    }

    @Test("pr1-case-19-honest-failure-attribution: crossed boundary never claims untouched; narrowed Sparkle codes")
    func honestFailureAttribution() throws {
        let root = try isolated()
        defer { Files.remove(root) }
        let session = UpdateSession(root: root)
        var tx = Transaction(old: "1.3.0", target: "1.4.0", shape: "")
        tx.phase = .migrating
        tx.writeBoundaryAt = Files.now
        try Files.saveDurably(tx, root.appending(path: "transaction.json"))
        session.status.target = "1.4.0"
        session.begin(tx)
        session.fail(reason: "unknown")
        #expect(session.status.phase == "failed")
        #expect(session.status.dataState == nil)
        #expect(session.status.recoveryOfferId == nil)
        #expect(session.status.capabilities == ["check"])
        #expect(session.status.attemptId == tx.id.uuidString.lowercased())

        // Narrowed Sparkle error codes + NSUnderlyingErrorKey walk.
        let sigErr = NSError(domain: SUSparkleErrorDomain, code: 3001)
        let unarchiveErr = NSError(domain: SUSparkleErrorDomain, code: 3000)
        let downloadErr = NSError(domain: SUSparkleErrorDomain, code: 2001)
        let appcastErr = NSError(domain: SUSparkleErrorDomain, code: 1002)
        let authErr = NSError(domain: SUSparkleErrorDomain, code: 4001)
        let writePermErr = NSError(domain: SUSparkleErrorDomain, code: 4012)
        let wrappedNoSpace = NSError(
            domain: SUSparkleErrorDomain, code: 2001,
            userInfo: [NSUnderlyingErrorKey: NSError(domain: NSPOSIXErrorDomain, code: Int(ENOSPC))])
        #expect(UpdateSession.failureReason(for: sigErr) == "signature")
        #expect(UpdateSession.failureReason(for: unarchiveErr) == "unpack")
        #expect(UpdateSession.failureReason(for: downloadErr) == "download")
        #expect(UpdateSession.failureReason(for: appcastErr) == "download")
        #expect(UpdateSession.failureReason(for: authErr) == "permission")
        #expect(UpdateSession.failureReason(for: writePermErr) == "permission")
        #expect(UpdateSession.failureReason(for: wrappedNoSpace) == "disk_space")
    }
}

/// Sparkle's own window, without the window: the test clicks its button.
@MainActor final class SparkleWindow: NSObject, SPUUserDriver {
    var click: ((SPUUserUpdateChoice) -> Void)?
    var showsOffers = false
    var alert: (() -> Void)?

    func showReady(toInstallAndRelaunch reply: @escaping (SPUUserUpdateChoice) -> Void) { click = reply }
    func show(_: SPUUpdatePermissionRequest, reply _: @escaping (SUUpdatePermissionResponse) -> Void) {
        Issue.record("no permission is asked")
    }
    func showUpdateFound(
        with _: SUAppcastItem, state _: SPUUserUpdateState, reply: @escaping (SPUUserUpdateChoice) -> Void
    ) {
        if showsOffers { click = reply } else { Issue.record("no offer is shown") }
    }
    func showUserInitiatedUpdateCheck(cancellation _: @escaping () -> Void) { click = nil }
    func showUpdateReleaseNotes(with _: SPUDownloadData) { click = nil }
    func showUpdateReleaseNotesFailedToDownloadWithError(_: any Error) { click = nil }
    func showUpdateNotFoundWithError(_: any Error, acknowledgement: @escaping () -> Void) {
        alert?()
        acknowledgement()
    }
    func showUpdaterError(_: any Error, acknowledgement: @escaping () -> Void) {
        alert?()
        acknowledgement()
    }
    func showDownloadInitiated(cancellation _: @escaping () -> Void) { click = nil }
    func showDownloadDidReceiveExpectedContentLength(_: UInt64) { click = nil }
    func showDownloadDidReceiveData(ofLength _: UInt64) { click = nil }
    func showDownloadDidStartExtractingUpdate() { click = nil }
    func showExtractionReceivedProgress(_: Double) { click = nil }
    func showInstallingUpdate(
        withApplicationTerminated _: Bool, retryTerminatingApplication _: @escaping () -> Void
    ) { click = nil }
    func showUpdateInstalledAndRelaunched(_: Bool, acknowledgement: @escaping () -> Void) {
        alert?()
        acknowledgement()
    }
    func dismissUpdateInstallation() { click = nil }
    func showUpdateInFocus() { click = nil }
}
