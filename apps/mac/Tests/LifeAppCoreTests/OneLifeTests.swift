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
        let isReplacedByAnother: Bool
        private var isFree: Bool {
            freesAt.map { looks >= $0 } == true || (ended > 0 && diesWhenEnded && !isReplacedByAnother)
        }

        init(
            freesAt: Int? = nil, answersAt: Int? = nil, diesWhenEnded: Bool = true, isReplacedByAnother: Bool = false
        ) {
            self.isReplacedByAnother = isReplacedByAnother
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

    private func temporaryLock() -> URL {
        FileManager.default.temporaryDirectory.appending(path: "one-life-\(UUID().uuidString)/app.lock")
    }

    @Test("one-life-first: no other Life, or no lock to be had, runs at once")
    internal func nothingElseRuns() {
        #expect(OneLife.step(lock: .taken(3), isAnswered: false, look: 0) == .run)
        #expect(OneLife.step(lock: .unusable, isAnswered: false, look: 0) == .run)
    }

    @Test(
        "one-life-second-copy: a second launch, from anywhere, leaves the Life that runs from the program it started from"
    )
    internal func aSecondCopyLeaves() async throws {
        let program: OneLife.FileIdentity = try #require(.init(at: "/bin/sh"))
        #expect(OneLife.answers(isQuitting: false, launchedFrom: program, now: .init(at: "/bin/sh")))
        let mac: Mac = .init(answersAt: 2)
        #expect(await !mac.launch())
        #expect(mac.ended == 0)
    }

    @Test("one-life-quitting: an update, a swap, a move or Quit & Reopen waits for the old Life to go, then runs")
    internal func waitsForTheOldLife() async {
        let program: OneLife.FileIdentity? = .init(at: "/bin/sh")
        #expect(!OneLife.answers(isQuitting: true, launchedFrom: program, now: program))
        for freesAt in [1, 10, 39] {
            let mac: Mac = .init(freesAt: freesAt)
            #expect(await mac.launch())
            #expect(mac.looks == freesAt)
            #expect(mac.ended == 0)
        }
    }

    @Test("one-life-replaced: an old Life that did not quit for its update gives no answer, and the new one takes over")
    internal func theReplacedLifeIsTakenOver() async throws {
        let app: URL = temporaryLock().deletingLastPathComponent()
        let previous: URL = app.appendingPathExtension("previous")
        let program: String = app.appending(path: "Life").path
        try makeApp(app)
        let launchedFrom: OneLife.FileIdentity = try #require(.init(at: program))
        // As `swap-life.sh` does: the old app moved aside, a build with the same version and bytes in its place.
        try FileManager.default.moveItem(at: app, to: previous)
        #expect(!OneLife.answers(isQuitting: false, launchedFrom: launchedFrom, now: .init(at: program)))
        try makeApp(app)
        #expect(!OneLife.answers(isQuitting: false, launchedFrom: launchedFrom, now: .init(at: program)))
        // A rollback puts the running one's own program back.
        try FileManager.default.removeItem(at: app)
        try FileManager.default.moveItem(at: previous, to: app)
        #expect(OneLife.answers(isQuitting: false, launchedFrom: launchedFrom, now: .init(at: program)))
        try FileManager.default.removeItem(at: app)
        let mac: Mac = .init()
        #expect(await mac.launch())
        #expect(mac.ended == 1)
    }

    private func makeApp(_ app: URL) throws {
        try FileManager.default.createDirectory(at: app, withIntermediateDirectories: true)
        try Data("0.1.0".utf8).write(to: app.appending(path: "Life"))
    }

    @Test("one-life-taken-over: a third launch that took the ended Life's place answers, and this one leaves")
    internal func anotherTookTheLockFirst() async {
        let mac: Mac = .init(answersAt: OneLife.looksBeforeEnding + 5, isReplacedByAnother: true)
        #expect(await !mac.launch())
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
        #expect(stuck.asks == OneLife.looksInAll - 1)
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

    @Test("one-life-encrypted: with Life's folder encrypted, no launch runs without the lock")
    internal func onlyTheHolderOpensAnEncryptedFolder() {
        #expect(OneLife.step(lock: .taken(3), isAnswered: false, look: 0, mustTake: true) == .run)
        for lock: OneLife.Lock in [.held, .unusable] {
            for look in 0...(OneLife.looksInAll + 5) {
                #expect(OneLife.step(lock: lock, isAnswered: false, look: look, mustTake: true) != .run)
            }
            #expect(OneLife.step(lock: lock, isAnswered: false, look: OneLife.looksInAll, mustTake: true) == .leave)
        }
        // A Life that hangs is still ended, so the next one gets the lock.
        #expect(
            OneLife.step(lock: .held, isAnswered: false, look: OneLife.looksBeforeEnding, mustTake: true) == .endRunning
        )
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
