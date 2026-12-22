import AppKit
import Darwin
import Foundation
import LifeAppWire
import MacRecovery

private func path(_ pid: Int32) -> String? {
    var bytes = [UInt8](repeating: 0, count: 4096)
    let n = proc_pidpath(pid, &bytes, UInt32(bytes.count))
    return n > 0 ? String(decoding: bytes.prefix(Int(n)), as: UTF8.self) : nil
}

// Any Sparkle install in flight blocks a restore, even one belonging to another app.
private func quiescent(workers: Bool) -> Bool {
    var ids = [Int32](repeating: 0, count: 65536)
    let count = proc_listallpids(&ids, Int32(ids.count * 4))
    guard count > 0, count < ids.count else { return false }
    for pid in ids.prefix(Int(count)) where pid > 0 {
        var info = proc_bsdinfo()
        let size = Int32(MemoryLayout<proc_bsdinfo>.size)
        guard proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &info, size) == size else {
            if kill(pid, 0) == 0 { return false }
            continue
        }
        let name = withUnsafeBytes(of: info.pbi_name) { String(decoding: $0.prefix(while: { $0 != 0 }), as: UTF8.self) }
        if ["Autoupdate", "Updater", "InstallerLauncher", "Installer", "org.sparkle-project.Installer"].contains(name) {
            return false
        }
        if info.pbi_uid == getuid() {
            guard let executable = path(pid) else { if kill(pid, 0) == 0 { return false }; continue }
            if executable.contains("Sparkle.framework/") || executable.contains("/Autoupdate/") { return false }
            if workers && executable.hasPrefix(Files.app.path + "/") { return false }
        }
    }
    return true
}

private struct Watch {
    var tx: Transaction
    let team: String
    var observation = Observation()
    var quietSince: Int64?
    var requestedStop = false

    mutating func transition(_ phase: Transaction.Phase, now: Int64 = Files.now) throws {
        tx.phase = phase; tx.since = now; observation = Observation(); quietSince = nil
        if phase == .migrating, tx.writeBoundaryAt == nil {
            tx.writeBoundaryAt = now
            tx.migrationHeartbeatAt = now
        }
        try Files.save(tx, Transaction.file)
        if phase == .migrating {
            try Files.save(tx.id, tx.writeBoundaryAckFile)
        }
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
        NSWorkspace.shared.openApplication(at: Files.app, configuration: .init()) { _, error in
            if let error { HelperRead.log(error) }
        }
    }

    mutating func healthy(_ version: String, after: Int64) -> Bool {
        var health = Files.read(Health.self, tx.folder.appending(path: "health"))
        if let h = health,
            path(h.pid) != Files.app.appending(path: "Contents/MacOS/Life").path
                || !h.workers.allSatisfy({ path($0) == Files.app.appending(path: "Contents/Helpers/life").path })
        {
            health = nil
        }
        return observation.stable(
            health, serving: Files.read(Serving.self, Files.root.appending(path: "serving.json")),
            attempt: tx.id, version: version, after: after, now: Files.now)
    }

    mutating func tick() throws {
        let now = Files.now
        guard now >= tx.since else { throw RecoveryError.unsafe }
        let elapsed = now - tx.since
        let cancelled = Files.read(UUID.self, tx.folder.appending(path: "cancel")) == tx.id
        if tx.phase == .prepared {
            if cancelled || elapsed >= 300000 {
                try transition(.failed)
            } else if Files.read(UUID.self, tx.folder.appending(path: "begin")) == tx.id {
                try transition(.installing)
            }
            return
        }
        if !quiescent(workers: false) { quietSince = nil } else if quietSince == nil { quietSince = now }
        let quiet = now - (quietSince ?? now) >= 10000
        let exists = FileManager.default.fileExists(atPath: Files.app.path)
        let version = quiet && exists ? try Files.version(Files.app) : nil
        let running =
            version == tx.old
            && NSRunningApplication.runningApplications(withBundleIdentifier: "app.life.mac")
                .contains(where: { $0.bundleURL?.path == Files.app.path })
        let migration = Files.read(MigrationProgress.self, tx.migrationFile)
        if let migration, migration.attempt == tx.id, migration.version == tx.target,
            tx.phase == .migrating, migration.at > (tx.migrationHeartbeatAt ?? 0)
        {
            tx.migrationHeartbeatAt = migration.at
            tx.migrationStep = migration.step
            tx.migrationTotal = migration.total
            try Files.save(tx, Transaction.file)
        }
        let stable =
            quiet
            && ([.preflight, .validating].contains(tx.phase)
                ? healthy(tx.target, after: tx.started)
                : ([.restored, .restarting].contains(tx.phase) && healthy(tx.old, after: tx.since)))
        let phase = tx.nextPhase(
            elapsed: elapsed, quiet: quiet, installed: version, cancelled: cancelled, running: running, stable: stable,
            migration: migration, now: now)
        if phase != tx.phase {
            if ![.manual, .repairNeeded].contains(phase), let version {
                let expected = version == tx.target ? tx.effectiveTargetShape : tx.shape
                guard try identity(Files.app, expectedShape: expected) == version else { throw RecoveryError.unsafe }
            }
            try transition(phase, now: now)
            if phase == .restarting || phase == .restored { launch() }
            return
        }
        guard quiet, tx.phase == .restoring else { return }
        // Defense in depth: never overwrite converted data once the write boundary was crossed.
        guard !tx.hasCrossedWriteBoundary else { try transition(.repairNeeded, now: now); return }
        if exists {
            guard version == tx.target, try targetIdentity(Files.app) == tx.target else { throw RecoveryError.unsafe }
            if !requestedStop {
                for app in NSRunningApplication.runningApplications(withBundleIdentifier: "app.life.mac")
                where app.bundleURL?.path == Files.app.path { app.terminate() }
                requestedStop = true
            }
        }
        guard quiescent(workers: true) else { return }
        guard try sourceIdentity(tx.backup) == tx.old else { throw RecoveryError.unsafe }
        let swap = tx.folder.appending(path: "Restore.app")
        if !FileManager.default.fileExists(atPath: swap.path) {
            try FileManager.default.copyItem(at: tx.backup, to: swap)
        }
        guard try sourceIdentity(swap) == tx.old, try !exists || targetIdentity(Files.app) == tx.target,
            quiescent(workers: true),
            renamex_np(swap.path, Files.app.path, UInt32(exists ? RENAME_SWAP : RENAME_EXCL)) == 0
        else { throw RecoveryError.unsafe }
        try transition(.restored, now: now); launch()
    }
}

private func run() throws {
    guard let tx = Transaction.active, tx.rehearsed, CommandLine.arguments.first == tx.executable.path else { return }
    try Files.prepare(Files.root); try Files.prepare(tx.folder)
    let lock = open(tx.folder.appending(path: "watch.lock").path, O_CREAT | O_RDWR | O_NOFOLLOW, 0o600)
    guard lock >= 0 else { throw RecoveryError.unsafe }
    defer { close(lock) }
    guard flock(lock, LOCK_EX | LOCK_NB) == 0 else { return }
    var watch = Watch(tx: tx, team: try Files.team(tx.executable, app: false))
    do {
        guard try watch.sourceIdentity(tx.backup) == tx.old else { throw RecoveryError.unsafe }
        try Files.save(getpid(), tx.folder.appending(path: "watcher"))
        if tx.phase == .prepared {
            guard try watch.sourceIdentity(Files.app) == tx.old else { throw RecoveryError.unsafe }
            try Files.save(tx.id, tx.folder.appending(path: "ready"))
        }
        while !watch.tx.phase.terminal {
            try watch.tick()
            RunLoop.current.run(until: Date(timeIntervalSinceNow: 2))
        }
    } catch { try watch.transition(watch.tx.hasCrossedWriteBoundary ? .repairNeeded : .manual) }
    if FileManager.default.fileExists(atPath: tx.plist.path) {
        do { try FileManager.default.removeItem(at: tx.plist) } catch { HelperRead.log(error) }
    }
}

do { try run() } catch { exit(1) }
