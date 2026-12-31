import AppKit
import Darwin
import Foundation
import LifeAppWire
import MacRecovery

private struct Watch {
    var tx: Transaction
    var team = ""
    var observation = Observation()
    var quietSince: Int64?
    var stopAskedAt: Int64?

    private var lives: [NSRunningApplication] {
        NSRunningApplication.runningApplications(withBundleIdentifier: "app.life.mac")
            .filter { $0.bundleURL?.path == Files.app.path }
    }

    mutating func transition(_ phase: Transaction.Phase) throws {
        let commitNow = Files.now
        tx.phase = phase; tx.since = commitNow; observation = Observation()
        if phase == .migrating, tx.writeBoundaryAt == nil {
            tx.writeBoundaryAt = commitNow
            tx.migrationHeartbeatAt = commitNow
        }
        try Files.saveDurably(tx, Transaction.file)
        if phase == .migrating { try acknowledgeBoundary() }
    }

    /// The new version may convert the data now, so the previous app must never open again.
    func acknowledgeBoundary() throws {
        try Files.saveDurably(tx.id, tx.writeBoundaryAckFile)
        Files.remove(tx.backup)
    }

    func identity(_ url: URL, expectedShape: String) throws -> String {
        var st = stat()
        guard url.resolvingSymlinksInPath().path == url.path, lstat(url.path, &st) == 0,
            st.st_mode & S_IFMT == S_IFDIR, st.st_uid == getuid(),
            try Files.team(url, app: true) == team, Files.shape(url) == expectedShape
        else { throw RecoveryError.unsafe }
        return try Files.version(url)
    }

    func sourceIdentity(_ url: URL) throws -> String { try identity(url, expectedShape: tx.shape) }
    func targetIdentity(_ url: URL) throws -> String { try identity(url, expectedShape: tx.effectiveTargetShape) }

    func launch() {
        let machine = NSWorkspace.OpenConfiguration()
        machine.arguments = [LaunchArgument.byMachine]
        machine.activates = false
        NSWorkspace.shared.openApplication(at: Files.app, configuration: machine) { _, error in
            if let error { HelperRead.log(error) }
        }
    }

    /// Over, however it ended: Life runs, and no copy of it is left but the one a parked update may need.
    func finish() {
        Files.remove(tx.swap)
        if tx.phase == .updated || tx.hasCrossedWriteBoundary { Files.remove(tx.backup) }
        for _ in 0..<15 {
            guard lives.isEmpty, !LifeProcesses.isInstalling,
                FileManager.default.fileExists(atPath: Files.app.path)
            else { return }
            launch()
            RunLoop.current.run(until: Date(timeIntervalSinceNow: 4))
        }
    }

    /// Ends what runs from Life.app before it is replaced: asked first, then made to. True once nothing does. Nothing
    /// has been converted, or both versions store the same shape, so ending a command here loses no data.
    mutating func stopLife(now: Int64) -> Bool {
        guard let asked = stopAskedAt else {
            for life in lives { life.terminate() }
            stopAskedAt = now
            return false
        }
        let waited = now - asked
        if !lives.isEmpty, waited < 60000 { return false }
        let hasStoppedJobs = LifeProcesses.stopJobs()
        let left = LifeProcesses.running()
        if waited >= 60000 { for pid in left { kill(pid, waited >= 70000 ? SIGKILL : SIGTERM) } }
        return hasStoppedJobs && left.isEmpty
    }

    mutating func healthy(_ version: String, after: Int64) -> Bool {
        var health = Files.read(Health.self, tx.folder.appending(path: "health"))
        if let h = health,
            LifeProcesses.path(h.pid) != Files.app.appending(path: "Contents/MacOS/Life").path
                || !h.workers.allSatisfy({
                    LifeProcesses.path($0) == Files.app.appending(path: "Contents/Helpers/life").path
                })
        {
            health = nil
        }
        return observation.stable(
            health, serving: Files.read(Serving.self, Files.root.appending(path: "serving.json")),
            attempt: tx.id, version: version, after: after, now: Files.now)
    }

    /// An app still being replaced may not read yet: that counts as unsafe only after the long quiet.
    private func earlyVersion() -> String? {
        do { return try Files.version(Files.app) } catch { return nil }
    }

    mutating func tick() throws {
        // Read all external signals BEFORE sampling `now` so concurrent writers never look ahead of `now`.
        let cancelled = Files.read(UUID.self, tx.folder.appending(path: "cancel")) == tx.id
        let begun = Files.read(UUID.self, tx.folder.appending(path: "begin")) == tx.id
        let installingSince = Files.read(Int64.self, tx.installFile)
        let downloadBeatAt = Files.read(Int64.self, tx.downloadBeatFile)
        let migration = Files.read(MigrationProgress.self, tx.migrationFile)
        let now = Files.now
        guard now >= tx.since else { throw RecoveryError.unsafe }
        if tx.phase == .prepared {
            if let next = tx.preparedStep(now: now, cancelled: cancelled, begun: begun) {
                try transition(next)
            }
            return
        }
        let elapsed = tx.elapsed(now: now, installingSince: installingSince, downloadBeatAt: downloadBeatAt)
        if LifeProcesses.isInstalling { quietSince = nil } else if quietSince == nil { quietSince = now }
        let quietFor = now - (quietSince ?? now)
        let exists = FileManager.default.fileExists(atPath: Files.app.path)
        let early = quietFor >= 2000 && quietFor < 10000 && exists ? earlyVersion() : nil
        let quiet = quietFor >= tx.quietNeeded(installed: early)
        let version = quiet && exists ? try early ?? Files.version(Files.app) : nil
        let running = version == tx.old && !lives.isEmpty
        if let migration, migration.attempt == tx.id, migration.version == tx.target,
            tx.phase == .migrating, migration.at > (tx.migrationHeartbeatAt ?? 0)
        {
            tx.migrationHeartbeatAt = migration.at
            tx.migrationStep = migration.step
            tx.migrationTotal = migration.total
            try Files.saveDurably(tx, Transaction.file)
        }
        let stable =
            quiet
            && ([.preflight, .validating].contains(tx.phase)
                ? healthy(tx.target, after: tx.started)
                : ([.restored, .restarting].contains(tx.phase) && healthy(tx.old, after: tx.since)))
        let phase = tx.nextPhase(
            elapsed: elapsed, quiet: quiet, installed: version, cancelled: cancelled, running: running, stable: stable,
            migration: migration, now: now)
        // Never settled with no app installed, while the previous one can still be put back.
        if phase.terminal, !exists, !tx.hasCrossedWriteBoundary { return }
        if phase != tx.phase {
            if ![.manual, .repairNeeded].contains(phase), let version {
                let expected = version == tx.target ? tx.effectiveTargetShape : tx.shape
                guard try identity(Files.app, expectedShape: expected) == version else { throw RecoveryError.unsafe }
            }
            try transition(phase)
            if phase == .restarting || phase == .restored { launch() }
            return
        }
        guard quiet, tx.phase == .restoring else { return }
        // Defense in depth: never overwrite converted data once the write boundary was crossed.
        guard !tx.hasCrossedWriteBoundary else { try transition(.repairNeeded); return }
        if exists {
            guard version == tx.target, try targetIdentity(Files.app) == tx.target else { throw RecoveryError.unsafe }
        }
        guard stopLife(now: now) else { return }
        guard try sourceIdentity(tx.backup) == tx.old else { throw RecoveryError.unsafe }
        // A copy cut short by a crash is made again.
        Files.remove(tx.swap)
        try FileManager.default.copyItem(at: tx.backup, to: tx.swap)
        guard try sourceIdentity(tx.swap) == tx.old, try !exists || targetIdentity(Files.app) == tx.target
        else { throw RecoveryError.unsafe }
        // The checks take a while: something may have started from the app meanwhile. The next look ends it.
        guard !LifeProcesses.isInstalling, LifeProcesses.running().isEmpty else { return }
        guard
            renamex_np(tx.swap.path, Files.app.path, UInt32(exists ? RENAME_SWAP : RENAME_EXCL)) == 0
        else { throw RecoveryError.unsafe }
        try transition(.restored); launch()
    }
}

private func run() throws {
    guard let found = Transaction.active, CommandLine.arguments.first == found.executable.path
    else { return }
    try Files.prepare(Files.root); try Files.prepare(found.folder)
    // Life looks at this lock at its start (`Transaction.heal`), for an instant.
    var held = Transaction.watchLock(in: found.folder)
    for _ in 0..<20 where held == nil {
        Thread.sleep(forTimeInterval: 0.2)
        held = Transaction.watchLock(in: found.folder)
    }
    guard let lock = held else { return }
    defer { close(lock) }
    // Read again now that nobody else can settle it.
    guard let tx = Transaction.active, tx.id == found.id else { return }
    var watch = Watch(tx: tx)
    // Settled, but the watcher died before it opened Life again.
    if tx.phase.terminal {
        watch.finish()
        Files.remove(tx.plist)
        return
    }
    do {
        watch.team = try Files.team(tx.executable, app: false)
        if tx.hasCrossedWriteBoundary {
            try watch.acknowledgeBoundary()
        } else {
            guard try watch.sourceIdentity(tx.backup) == tx.old else { throw RecoveryError.unsafe }
        }
        try Files.save(getpid(), tx.folder.appending(path: "watcher"))
        if tx.phase == .prepared {
            guard try watch.sourceIdentity(Files.app) == tx.old else { throw RecoveryError.unsafe }
            try Files.save(tx.id, tx.folder.appending(path: "ready"))
        }
        while !watch.tx.phase.terminal {
            try watch.tick()
            let handedOver = FileManager.default.fileExists(atPath: watch.tx.installFile.path)
            let pause = watch.tx.looksOften(handedOver: handedOver) ? 0.5 : 2
            RunLoop.current.run(until: Date(timeIntervalSinceNow: pause))
        }
    } catch {
        HelperRead.log(error)
        // Exiting with an error, launchd runs this again: with no app installed, restoring is tried until it works.
        guard watch.tx.hasCrossedWriteBoundary || FileManager.default.fileExists(atPath: Files.app.path)
        else { throw error }
        try watch.transition(watch.tx.hasCrossedWriteBoundary ? .repairNeeded : .manual)
    }
    watch.finish()
    Files.remove(tx.plist)
}

do { try run() } catch { exit(1) }
