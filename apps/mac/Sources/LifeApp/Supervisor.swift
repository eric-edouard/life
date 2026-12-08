import AppKit
import LifeAppWire
import Observation

/// What launchd did for the owner's checkout, for the app: the helper commands the helper says a host keeps running
/// (started again after the delay it gives), and the nightly tick at the interval it gives (its own schedule decides what
/// is due).
@MainActor @Observable
final class Supervisor {
  /// The helper's last `app` answer: whether Life is set up, whether a phone is paired, and its status reads.
  private(set) var info: Info?
  /// The integrations as the gateway last read them: the menu's rows and, next, the setup window's steps.
  private(set) var integrations: [Integration] = []
  /// True once `refreshIntegrations()` has completed at least one read (even if empty or the gateway failed).
  private(set) var integrationsLoaded = false
  private var services: [String: Process] = [:]
  private var nightly: Process?
  private var timer: Timer?
  private var looks: Timer?

  init() {
    // However the app ends (Quit, an update's relaunch), Life's processes end with it: never two watchers.
    NotificationCenter.default.addObserver(
      forName: NSApplication.willTerminateNotification, object: nil, queue: .main
    ) { [weak self] _ in MainActor.assumeIsolated { self?.stop() } }
  }

  func refresh() async {
    info = await Helper.info() ?? info
    await refreshIntegrations()
  }

  /// The integrations again, from the gateway: the menu when it opens, and every minute while the app runs.
  func refreshIntegrations() async {
    if let loaded = await info?.status.integrations() {
      integrations = loaded
    }
    if info?.started == true {
      integrationsLoaded = true
    }
  }

  func start() async {
    await refresh()
    guard let info, info.started else { return }
    if services.isEmpty {
      for args in info.supervised { keep(args, restartAfter: info.restartAfterSeconds) }
      // Voice's launchd jobs, when written, as the settings now say (`life voice start --refresh`): at launch and after
      // every change; the first start is setup's (or the cut-over's). They outlive the app; a job whose launch is
      // unchanged is left running. Not awaited: nothing above may wait (two starts at once would keep two watchers).
      Task { _ = await Helper.run(["voice", "start", "--refresh"]) }
    }
    if timer == nil {
      tick()
      timer = Timer.scheduledTimer(withTimeInterval: Double(info.nightlyEveryMinutes) * 60, repeats: true) { _ in
        Task { @MainActor in self.tick() }
      }
      // The menu's rows are as of the last minute (and read again when it opens).
      looks = Timer.scheduledTimer(withTimeInterval: 60, repeats: true) { _ in
        Task { @MainActor in await self.refreshIntegrations() }
      }
    }
  }

  /// The app ends: every process of Life's with it.
  func stop() {
    timer?.invalidate()
    timer = nil
    looks?.invalidate()
    looks = nil
    endServices()
    nightly?.terminate()
    nightly = nil
  }

  /// Settings changed: the helper reads them once per process, so each service starts again (a nightly running
  /// finishes on the settings it started with).
  func restart() async {
    endServices()
    await start()
  }

  private func endServices() {
    for p in services.values { p.terminate() }
    services = [:]
  }

  private func keep(_ args: [String], restartAfter: Int) {
    let name = args.joined(separator: " ")
    let p = Helper.process(args)
    p.standardOutput = log(name)
    p.standardError = p.standardOutput
    p.terminationHandler = { [weak self] _ in
      Task { @MainActor in
        guard let self, self.services[name] === p else { return }
        try? await Task.sleep(for: .seconds(restartAfter))
        if self.services[name] === p { self.keep(args, restartAfter: restartAfter) }
      }
    }
    do {
      try p.run()
      services[name] = p
    } catch {
    }
  }

  /// A nightly still running is left to finish (its own lock would refuse a second).
  private func tick() {
    if nightly?.isRunning == true { return }
    let p = Helper.process(["memory", "nightly"])
    p.standardOutput = log("memory-nightly")
    p.standardError = p.standardOutput
    try? p.run()
    nightly = p
  }

  /// The helper's output: ~/Library/Logs/life-<name>.log, opened to append (`O_APPEND`), so the server's one
  /// rotation rule (`rotateProcessLogs`, core/service.ts) can empty it while the helper writes.
  private func log(_ name: String) -> FileHandle? {
    let path = FileManager.default.homeDirectoryForCurrentUser
      .appending(path: "Library/Logs/life-\(name.replacingOccurrences(of: " ", with: "-")).log").path
    let fd = open(path, O_WRONLY | O_APPEND | O_CREAT, 0o644)
    return fd < 0 ? nil : FileHandle(fileDescriptor: fd, closeOnDealloc: true)
  }
}
