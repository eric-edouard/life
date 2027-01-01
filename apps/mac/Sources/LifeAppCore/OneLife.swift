import Darwin
import Foundation

/// At most one Life starts helpers on this user's data. The one that runs holds a kernel lock, freed however it ends, so
/// no crash leaves one behind. A later launch asks it to come forward and quits, or takes its place when it is gone.
public enum OneLife {
    public enum Lock: Equatable, Sendable {
        /// Another Life has it.
        case held
        /// Held by this process until it ends: never closed, and no helper inherits it.
        case taken(Int32)
        /// No lock can be had here (a full or odd disk): Life starts anyway, unless its folder is encrypted.
        case unusable
    }

    public enum Step: Equatable, Sendable {
        case ask, endRunning, leave, run, wait
    }

    /// Between two looks at the lock. Looks are counted, not timed: a Mac that slept meanwhile ends no healthy Life.
    public static let pause: Duration = .milliseconds(500)
    /// 20 s without an answer: the running Life hangs, or its app was replaced under it.
    internal static let looksBeforeEnding: Int = 40
    /// 5 s more for the kernel to free the lock of a Life that was ended.
    internal static let looksInAll: Int = 50

    /// What a launch does at its `look`th look at the lock, the first being 0. `mustTake`: Life's folder is encrypted,
    /// and only the one with the lock may open it.
    public static func step(lock: Lock, isAnswered: Bool, look: Int, mustTake: Bool = false) -> Step {
        if case .taken = lock { return .run }
        if mustTake {
            if isAnswered || look >= looksInAll { return .leave }
            if lock == .unusable { return .wait }
        }
        guard lock == .held else { return .run }
        if isAnswered { return .leave }
        if look == looksBeforeEnding { return .endRunning }
        // Asked again once that one was ended: another launch may have taken its place, and answers.
        return look < looksInAll ? .ask : .run
    }

    /// A file on the disk, whatever its name: a build put at the same path is another one, even with the same version.
    public struct FileIdentity: Equatable, Sendable {
        private let device: Int32
        private let inode: UInt64

        /// The file at `path` now, nil when there is none.
        public init?(at path: String) {
            var found: stat = .init()
            guard stat(path, &found) == 0 else { return nil }
            device = found.st_dev
            inode = found.st_ino
        }
    }

    /// Whether the running Life answers, which sends the asking one away. Not while it quits, nor once its own program is
    /// no longer the one it started from (an update or a swap it did not quit for): the new one waits, then takes over.
    public static func answers(isQuitting: Bool, launchedFrom: FileIdentity?, now: FileIdentity?) -> Bool {
        !isQuitting && launchedFrom == now
    }

    /// A launch that found the lock held: the lock to run with, nil to quit.
    @MainActor
    public static func settle(
        mustTake: Bool = false, takeLock: () -> Lock, isAnswered: () -> Bool, ask: () -> Void, endRunning: () -> Void,
        rest: () async -> Void
    ) async -> Lock? {
        var look: Int = 0
        while true {
            // First: a link this launch was opened with has arrived by the time it asks.
            await rest()
            let lock: Lock = takeLock()
            switch step(lock: lock, isAnswered: isAnswered(), look: look, mustTake: mustTake) {
            case .run: return lock
            case .leave: return nil
            case .ask: ask()
            case .endRunning: endRunning()
            case .wait: break
            }
            look += 1
        }
    }

    /// Tries for the lock once, and writes who holds it.
    public static func takeLock(at file: URL) -> Lock {
        // The folder may not exist yet; if it can't be made, `open` says so.
        _ = mkdir(file.deletingLastPathComponent().path, 0o755)
        let lock: Int32 = open(file.path, O_CREAT | O_RDWR | O_NOFOLLOW | O_CLOEXEC, 0o600)
        guard lock >= 0 else { return .unusable }
        guard flock(lock, LOCK_EX | LOCK_NB) == 0 else {
            let isHeld: Bool = errno == EWOULDBLOCK
            close(lock)
            return isHeld ? .held : .unusable
        }
        let pid: String = "\(getpid())"
        ftruncate(lock, 0)
        pwrite(lock, pid, pid.utf8.count, 0)
        return .taken(lock)
    }

    /// Whether this process has the lock, from before or from now.
    public static func holds(_ file: URL) -> Bool {
        if case .taken = takeLock(at: file) { return true }
        return holder(of: file) == getpid()
    }

    /// The process that last took the lock.
    public static func holder(of file: URL) -> Int32? {
        guard let text = FileManager.default.contents(atPath: file.path) else { return nil }
        return String(data: text, encoding: .utf8).flatMap { Int32($0) }
    }
}
