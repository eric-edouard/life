import Foundation
import Testing

@testable import LifeAppCore

@MainActor
@Suite internal struct OneLifeTests {
    /// A made-up Mac: another Life holds the lock until `freesAt`, answers from `answersAt`, or dies when ended.
    @MainActor private final class Mac {
        var looks: Int = 0
        var asks: Int = 0
        var ended: Int = 0
        let freesAt: Int?
        let answersAt: Int?
        let diesWhenEnded: Bool
        private var isFree: Bool { freesAt.map { looks >= $0 } == true || (ended > 0 && diesWhenEnded) }

        init(freesAt: Int? = nil, answersAt: Int? = nil, diesWhenEnded: Bool = true) {
            self.freesAt = freesAt
            self.answersAt = answersAt
            self.diesWhenEnded = diesWhenEnded
        }

        /// Whether the new launch runs.
        func launch() async -> Bool {
            await OneLife.settle(
                takeLock: { self.isFree ? .taken(9) : .held },
                isAnswered: { self.asks > 0 && self.answersAt.map { self.looks >= $0 } == true },
                ask: { self.asks += 1 }, endRunning: { self.ended += 1 }, rest: { self.looks += 1 }) != nil
        }
    }

    private static func ask(_ path: String, _ version: String) -> OneLife.Ask {
        .init(pid: 7, path: path, version: version, showsLife: true, links: [])
    }

    private static func isAnswered(
        _ ask: OneLife.Ask, isQuitting: Bool = false, path: String = "/Applications/Life.app"
    ) -> Bool {
        OneLife.answers(ask, isQuitting: isQuitting, path: path, version: "0.18.0")
    }

    private func temporaryLock() -> URL {
        FileManager.default.temporaryDirectory.appending(path: "one-life-\(UUID().uuidString)/app.lock")
    }

    @Test("one-life-first: no other Life, or no lock to be had, runs at once")
    internal func nothingElseRuns() {
        #expect(OneLife.step(lock: .taken(3), isAnswered: false, look: 0) == .run)
        #expect(OneLife.step(lock: .unusable, isAnswered: false, look: 0) == .run)
    }

    @Test(
        "one-life-second-copy: a copy in Downloads, a dist/ build or the disk image opened again leaves the running Life",
        arguments: ["/Users/ana/Downloads/Life.app", "/Users/ana/code/life/dist/Life.app", "/Applications/Life.app"])
    internal func aSecondCopyLeaves(path: String) async {
        #expect(Self.isAnswered(Self.ask(path, "0.18.0")))
        let mac: Mac = .init(answersAt: 2)
        #expect(await !mac.launch())
        #expect(mac.ended == 0)
    }

    @Test("one-life-other-version: a newer copy elsewhere leaves the running Life too")
    internal func aNewerCopyElsewhereLeaves() {
        #expect(Self.isAnswered(Self.ask("/Users/ana/Downloads/Life.app", "0.19.0")))
    }

    @Test("one-life-quitting: an update, a swap, a move or Quit & Reopen waits for the old Life to go, then runs")
    internal func waitsForTheOldLife() async {
        #expect(!Self.isAnswered(Self.ask("/Applications/Life.app", "0.18.0"), isQuitting: true))
        for freesAt in [1, 10, 39] {
            let mac: Mac = .init(freesAt: freesAt)
            #expect(await mac.launch())
            #expect(mac.looks == freesAt)
            #expect(mac.ended == 0)
        }
    }

    @Test("one-life-replaced: an old Life that did not quit for its update gives no answer, and the new one takes over")
    internal func theReplacedLifeIsTakenOver() async {
        #expect(!Self.isAnswered(Self.ask("/Applications/Life.app", "0.19.0")))
        let mac: Mac = .init()
        #expect(await mac.launch())
        #expect(mac.ended == 1)
    }

    @Test("one-life-hung: a Life that never answers is ended once, after 20 s; one that can't be ended stops nothing")
    internal func aHungLifeKeepsNothingFromStarting() async {
        let hung: Mac = .init()
        #expect(await hung.launch())
        #expect(hung.asks == OneLife.looksBeforeEnding)
        #expect(hung.ended == 1)
        let stuck: Mac = .init(diesWhenEnded: false)
        #expect(await stuck.launch())
        #expect(stuck.ended == 1)
        #expect(stuck.looks == OneLife.looksInAll + 1)
    }

    @Test("one-life-same-instant: of two launches at once one runs, and the other waits for its answer")
    internal func twoAtOnceEndWithOne() async {
        let file: URL = temporaryLock()
        defer { remove(file) }
        let first: OneLife.Lock = OneLife.takeLock(at: file)
        guard case .taken(let descriptor) = first else {
            Issue.record("The first launch got no lock")
            return
        }
        defer { close(descriptor) }
        #expect(OneLife.takeLock(at: file) == .held)
        #expect(OneLife.holder(of: file) == getpid())
        // The first is still starting and hears nothing yet: the second asks until it does.
        let second: Mac = .init(answersAt: 12)
        #expect(await !second.launch())
        #expect(second.asks == 11)
        // No helper inherits the lock, or one left by a crash would hold it.
        #expect(fcntl(descriptor, F_GETFD) & FD_CLOEXEC != 0)
    }

    @Test("one-life-no-lock-file: a place that takes no lock never stops Life")
    internal func anUnusablePlace() {
        #expect(OneLife.takeLock(at: URL(filePath: "/dev/null/app.lock")) == .unusable)
        #expect(OneLife.holder(of: URL(filePath: "/dev/null/app.lock")) == nil)
    }

    /// A real process that holds the lock, then `ending`.
    private func otherProcess(_ file: URL, ending: String) async throws -> Process {
        try FileManager.default.createDirectory(
            at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        let process: Process = .init()
        process.executableURL = URL(filePath: "/usr/bin/perl")
        process.arguments = ["-e", "open(F, '>>', $ARGV[0]); flock(F, 2); \(ending)", file.path]
        try process.run()
        for _ in 0..<500 where OneLife.takeLockAndLetGo(at: file) != .held {
            try await Task.sleep(for: .milliseconds(20))
        }
        #expect(OneLife.takeLockAndLetGo(at: file) == .held)
        return process
    }

    @Test("one-life-crash: a killed Life's lock is free at once, its file still there")
    internal func aCrashFreesTheLock() async throws {
        let file: URL = temporaryLock()
        defer { remove(file) }
        let life: Process = try await otherProcess(file, ending: "sleep 60")
        kill(life.processIdentifier, SIGKILL)
        life.waitUntilExit()
        #expect(FileManager.default.fileExists(atPath: file.path))
        #expect(OneLife.takeLockAndLetGo(at: file) != .held)
    }

    @Test("one-life-update-relaunch: a new Life waits while a real old process still quits, then holds the lock")
    internal func waitsForARealProcess() async throws {
        let file: URL = temporaryLock()
        defer { remove(file) }
        let old: Process = try await otherProcess(file, ending: "sleep 2")
        let lock: OneLife.Lock? = await OneLife.settle(
            takeLock: { OneLife.takeLock(at: file) }, isAnswered: { false },
            ask: { #expect(old.isRunning) }, endRunning: { Issue.record("Ended a Life that was quitting") },
            rest: { do { try await Task.sleep(for: OneLife.pause) } catch { Issue.record(error) } })
        guard case .taken(let descriptor) = lock else {
            Issue.record("The new Life did not run")
            return
        }
        #expect(OneLife.holder(of: file) == getpid())
        close(descriptor)
    }

    private func remove(_ file: URL) {
        do { try FileManager.default.removeItem(at: file.deletingLastPathComponent()) } catch { Issue.record(error) }
    }
}

extension OneLife {
    /// A look that keeps nothing.
    internal static func takeLockAndLetGo(at file: URL) -> Lock {
        let lock: Lock = takeLock(at: file)
        if case .taken(let descriptor) = lock { close(descriptor) }
        return lock
    }
}
