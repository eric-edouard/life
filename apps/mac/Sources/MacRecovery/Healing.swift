import Foundation
import LifeAppWire

extension Transaction {
    /// Tries for this attempt's watcher lock. The caller closes what it gets.
    public static func watchLock(in folder: URL) -> Int32? {
        let lock = open(folder.appending(path: "watch.lock").path, O_CREAT | O_RDWR | O_NOFOLLOW, 0o600)
        guard lock >= 0 else { return nil }
        guard flock(lock, LOCK_EX | LOCK_NB) == 0 else {
            close(lock)
            return nil
        }
        return lock
    }

    private static func isWatched(_ folder: URL) -> Bool {
        guard let lock = watchLock(in: folder) else { return true }
        close(lock)
        return false
    }

    /// A record that was read and makes no sense is moved aside. One that can't be read now stays.
    private static func setAsideBroken(_ file: URL) {
        do {
            let bytes = try Data(contentsOf: file)
            do { _ = try JSONDecoder().decode(Self.self, from: bytes) } catch { setAside(file) }
        } catch { HelperRead.log(error) }
    }

    private static func setAside(_ file: URL) {
        if rename(file.path, file.path + ".unreadable") != 0 { HelperRead.log(RecoveryError.unsafe) }
    }

    /// Starts this attempt's watcher again: its job may be unloaded, its plist gone.
    private func startWatcher() {
        guard FileManager.default.fileExists(atPath: executable.path) else { return }
        do {
            if !FileManager.default.fileExists(atPath: plist.path) { try writeJob() }
            _ = LifeProcesses.launchctl("bootstrap", "gui/\(getuid())", plist.path)
            _ = LifeProcesses.launchctl("kickstart", "gui/\(getuid())/\(label)")
        } catch { HelperRead.log(error) }
    }

    /// Before Life's admission: an update still under way needs its watcher, or Life would wait on it forever. If none
    /// can run (its program is gone, or macOS blocks the background item), the update is parked and Life goes on.
    public static func heal(
        root: URL = Files.root, patience: TimeInterval = 30, start: ((Self) -> Void)? = nil
    ) {
        let file = root.appending(path: "transaction.json")
        guard FileManager.default.fileExists(atPath: file.path) else { return }
        guard let tx = Files.read(Self.self, file) else { setAsideBroken(file); return }
        guard !tx.phase.terminal else { return }
        let folder = root.appending(path: tx.id.uuidString)
        guard FileManager.default.fileExists(atPath: folder.path) else { setAside(file); return }
        // Life starts again before it handed over: the download went with the Life that ran it.
        if [.prepared, .installing].contains(tx.phase),
            !FileManager.default.fileExists(atPath: folder.appending(path: "install").path)
        {
            do { try Files.save(tx.id, folder.appending(path: "cancel")) } catch { HelperRead.log(error) }
        }
        guard !isWatched(folder) else { return }
        if let start { start(tx) } else { tx.startWatcher() }
        let until = Date(timeIntervalSinceNow: patience)
        while Date() < until {
            if isWatched(folder) { return }
            Thread.sleep(forTimeInterval: 0.5)
        }
        guard let lock = watchLock(in: folder) else { return }
        defer { close(lock) }
        guard var parked = Files.read(Self.self, file), parked.id == tx.id, !parked.phase.terminal else { return }
        parked.phase = parked.hasCrossedWriteBoundary ? .repairNeeded : .manual
        parked.since = Files.now
        do { try Files.saveDurably(parked, file) } catch { HelperRead.log(error) }
        if parked.hasCrossedWriteBoundary { Files.remove(folder.appending(path: "Previous")) }
        parked.removeJob()
    }
}
