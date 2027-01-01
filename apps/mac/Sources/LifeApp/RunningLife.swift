import AppKit
import LifeAppCore
import LifeAppWire
import MacRecovery

/// How a second launch and the Life that runs talk (`OneLife` decides): the later one asks, the running one comes forward
/// and answers. Both messages stay on this Mac, and an ask can do no more than a `life-setup://` link.
@MainActor internal enum RunningLife {
    /// Both follow Life's folder when it is encrypted, or put back, while this Life runs.
    private static var lockFile: URL { LifeStorage.live.lock }
    private static var mustTake: Bool { LifeStorage.live.isEncrypted }
    private static let asked: Notification.Name = .init("app.life.mac.second-launch")
    private static let answered: Notification.Name = .init("app.life.mac.second-launch-answered")
    private static let center: DistributedNotificationCenter = .default()
    private static let program: String = Bundle.main.executablePath ?? ""
    /// Read as Life starts (`takeLock`), before anything can replace it.
    private static let launchedFrom: OneLife.FileIdentity? = .init(at: program)
    private static var observers: [any NSObjectProtocol] = []
    private static var lastShown: SecondLaunchAsk?
    private static var isAnswered: Bool = false
    /// True while this instance is intentionally relaunching itself so the new instance waits for `app.lock` instead of
    /// being told to quit.
    private static var isRelaunching: Bool = false

    private static var replacement: NSRunningApplication?
    private static var receivedReplacementAsk = false

    /// A successful Launch Services callback alone does not mean the child reached the lock.
    /// Give each launch half the handoff budget, even if the first callback or child stalls.
    /// A late child still has to win OneLife's lock before it can start helpers.
    /// Release the lock responder well before OneLife would end an unresponsive holder.
    internal static func requestRelaunch(
        timeout: Duration = .seconds(6), operation: @escaping @MainActor () async -> Bool
    ) async -> Bool? {
        guard beginRelaunch() else { return nil }
        var ready = false
        defer { if !ready { cancelRelaunch() } }
        for _ in 0..<2 {
            guard !Task.isCancelled else { return false }
            replacement = nil
            receivedReplacementAsk = false
            if await launchOnce(timeout: timeout, operation: operation) {
                ready = true
                return true
            }
        }
        return false
    }

    private static func launchOnce(
        timeout: Duration, operation: @escaping @MainActor () async -> Bool
    ) async -> Bool {
        let (results, continuation) = AsyncStream<Bool>.makeStream()
        let launch = Task { _ = continuation.yield(await operation()) }
        let deadline = Task {
            try await Task.sleep(for: timeout)
            continuation.finish()
        }
        defer {
            launch.cancel()
            deadline.cancel()
            continuation.finish()
        }
        for await success in results { return success }
        return false
    }

    private static func beginRelaunch() -> Bool {
        guard !isRelaunching else { return false }
        isRelaunching = true
        return true
    }

    /// NSApplication.terminate returns here only if this process survived the request.
    static func terminateForReplacement() {
        MacUpdates.letDialogsQuit(NSApp.windows)
        NSApp.terminate(nil)
        cancelRelaunch()
    }

    static func cancelRelaunch() {
        isRelaunching = false
        replacement = nil
        receivedReplacementAsk = false
    }

    internal static func waitForReplacement(_ app: NSRunningApplication) async -> Bool {
        guard app.processIdentifier != getpid(), app.bundleURL == Bundle.main.bundleURL else { return false }
        replacement = app
        while !Task.isCancelled {
            guard isRelaunching, !app.isTerminated else { return false }
            if receivedReplacementAsk { return true }
            do { try await Task.sleep(for: OneLife.pause) } catch { return false }
        }
        return false
    }

    /// The app that holds the lock; nil for a number macOS gave to something else since.
    private static var holder: NSRunningApplication? {
        guard let pid = OneLife.holder(of: lockFile), pid != getpid(),
            let app = NSRunningApplication(processIdentifier: pid),
            app.bundleIdentifier == Bundle.main.bundleIdentifier
        else { return nil }
        return app
    }

    internal static func takeLock() -> OneLife.Lock {
        _ = launchedFrom
        return OneLife.takeLock(at: lockFile)
    }

    /// After a conversion Life's lock is another file. False when another Life has that one.
    internal static func keepsLock() -> Bool { OneLife.holds(lockFile) || takeLock() == .unusable && !mustTake }

    /// Whether this launch may run at once with what `takeLock` gave it.
    internal static func mayRun(with lock: OneLife.Lock) -> Bool {
        OneLife.step(lock: lock, isAnswered: false, look: 0, mustTake: mustTake) == .run
    }

    /// Another Life holds the lock: true once this one may run, false when it quits and leaves the other.
    internal static func settle(showsLife: Bool, links: () -> [URL]) async -> Bool {
        let asker: String = "\(getpid())"
        let observer: any NSObjectProtocol = center.addObserver(forName: answered, object: asker, queue: .main) { _ in
            MainActor.assumeIsolated { isAnswered = true }
        }
        defer { center.removeObserver(observer) }
        let lock: OneLife.Lock? = await OneLife.settle(
            mustTake: mustTake, takeLock: takeLock, isAnswered: { isAnswered },
            ask: { ask(showsLife: showsLife && links().isEmpty) },
            endRunning: { if let holder { LifeProcesses.end(holder.processIdentifier) } },
            rest: { do { try await Task.sleep(for: OneLife.pause) } catch { HelperRead.log(error) } })
        // Never broadcast URLs. Deliver once to the running copy after it acknowledges the lock.
        let urls = links().filter { ["life", "life-setup"].contains($0.scheme?.lowercased() ?? "") }
        if lock == nil, !urls.isEmpty {
            await forward(urls, to: holder?.bundleURL, from: Bundle.main.bundleURL) { app, links in
                _ = try await NSWorkspace.shared.open(links, withApplicationAt: app, configuration: .init())
            } foreground: {
                ask(showsLife: true)
            }
        }
        return lock != nil
    }

    static func forward(
        _ urls: [URL], to holder: URL?, from source: URL,
        deliver: @MainActor (URL, [URL]) async throws -> Void, foreground: () -> Void
    ) async {
        guard let holder, holder.standardizedFileURL == source.standardizedFileURL else {
            foreground()
            return
        }
        do { try await deliver(holder, urls) } catch { foreground() }
    }

    private static func ask(showsLife: Bool) {
        // macOS lets the running Life come to the front only if the active app gives way to it.
        if showsLife, let holder { NSApp.yieldActivation(to: holder) }
        do {
            let json: String = try HelperRead.json(
                SecondLaunchAsk(pid: getpid(), showsLife: showsLife))
            center.postNotificationName(asked, object: json, userInfo: nil, deliverImmediately: true)
        } catch { HelperRead.log(error) }
    }

    /// This Life runs: it answers later launches, and `show` brings it forward, once for the same ask.
    internal static func listen(
        isQuitting: @escaping @MainActor () -> Bool, show: @escaping @MainActor (SecondLaunchAsk) -> Void
    ) {
        observers.append(
            center.addObserver(forName: asked, object: nil, queue: .main) { notification in
                let json: String? = notification.object as? String
                MainActor.assumeIsolated { hear(json, isQuitting: isQuitting(), show: show) }
            })
    }

    static func answersLaunch(isQuitting: Bool) -> Bool {
        OneLife.answers(
            isQuitting: isQuitting || isRelaunching, launchedFrom: launchedFrom, now: .init(at: program))
    }

    private static func hear(_ json: String?, isQuitting: Bool, show: (SecondLaunchAsk) -> Void) {
        guard let json else { return }
        do {
            let ask: SecondLaunchAsk = try HelperRead.decode(SecondLaunchAsk.self, from: Data(json.utf8))
            if isRelaunching, let replacement, ask.pid == replacement.processIdentifier, !replacement.isTerminated {
                receivedReplacementAsk = true
                return
            }
            guard answersLaunch(isQuitting: isQuitting) else { return }
            if lastShown != ask { show(ask) }
            lastShown = ask
            center.postNotificationName(answered, object: "\(ask.pid)", userInfo: nil, deliverImmediately: true)
        } catch { HelperRead.log(error) }
    }
}
