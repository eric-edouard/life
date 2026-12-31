import AppKit
import LifeAppCore
import LifeAppWire
import MacRecovery
import os

/// The conversion of Life's folder on this very Mac (`StorageConversion`): its Keychain, its administrator and its lock.
internal enum StorageConverting {
    private static let dialog = OSAllocatedUnfairLock<Process?>(initialState: nil)
    static func endApproval() {
        dialog.withLock { if $0?.isRunning == true { $0?.terminate() } }
    }

    private static let approvalTime: Duration = .seconds(30 * 60)

    internal static let live: StorageConversion = .init(
        .live,
        .init(
            disks: LifeStorage.diskutil, key: Keychain.storageKey, saveKey: Keychain.saveStorageKey,
            forgetKey: Keychain.forgetStorageKey, approve: approve, loadedJobs: LifeProcesses.loadedJobs,
            pause: LifeProcesses.pause, resume: LifeProcesses.resume, isUpdating: LifeProcesses.isUpdating,
            isInUse: LifeProcesses.isInUse, takeLock: takeLock))

    internal static var isDue: Bool { live.isUnfinished }

    typealias Request = StorageConversionRequest

    private static let active = OSAllocatedUnfairLock<Request?>(initialState: nil)

    static func pending(at url: URL, since launch: Int64, now: Int64) -> Request? {
        guard FileManager.default.fileExists(atPath: url.path) else { return nil }
        guard let tap = Files.read(Request.self, url), UUID(uuidString: tap.id) != nil,
            (tap.swappedAt == nil) == (tap.hasVoice == nil),
            tap.at >= launch, tap.at >= now - 60_000, tap.at <= now + 5_000
        else {
            Files.remove(url)
            return nil
        }
        return tap
    }

    private static let file = LifeStorage.live.control.appending(path: "request.json")
    private static var request: Request? { Files.read(Request.self, file) }

    @MainActor static func listen(_ updates: MacUpdates?) async {
        // No tap from a previous launch survives, even if the wall clock moved back.
        if FileManager.default.fileExists(atPath: file.path) { Files.remove(file) }
        let launch = Files.now - 5_000
        while !Task.isCancelled {
            if let tap = pending(at: file, since: launch, now: Files.now) {
                defer {
                    if request?.id == tap.id { Files.remove(file) }
                    StorageState.shared.isPreparing = false
                }
                let busy = updates?.storageBusy == true || MacRole.at(Helper.support) != .host
                StorageState.shared.isPreparing = true
                let ready = await handle(tap, busy: busy)
                if ready && Task.isCancelled { await cancel(tap.id); return }
                if ready {
                    let started = await RunningLife.requestRelaunch {
                        let config = NSWorkspace.OpenConfiguration()
                        config.createsNewApplicationInstance = true
                        do {
                            let child = try await NSWorkspace.shared.openApplication(
                                at: Bundle.main.bundleURL, configuration: config)
                            return await RunningLife.waitForReplacement(child)
                        } catch { return false }
                    }
                    if started == true {
                        if request?.id == tap.id { Files.remove(file) }
                        RunningLife.terminateForReplacement()
                    }
                    await cancel(tap.id)
                }
            }
            do { try await Task.sleep(for: .seconds(1)) } catch { return }
        }
    }

    @concurrent nonisolated private static func cancel(_ id: String) async { live.cancelReady(id) }

    @concurrent nonisolated private static func handle(_ tap: Request, busy: Bool) async -> Bool {
        guard request?.id == tap.id, !Task.isCancelled else { return false }
        guard !busy else {
            live.refuse(tap.id, .busy)
            return false
        }
        if let swap = tap.swappedAt {
            guard let voice = tap.hasVoice, let bytes = live.deleteOriginal(swappedAt: swap, hasVoice: voice) else {
                live.refuse(tap.id, .changed)
                return false
            }
            do {
                try Files.saveDurably(
                    StorageDeletion(id: tap.id, freedBytes: bytes),
                    LifeStorage.live.control.appending(path: "deleted.json"))
            } catch { HelperRead.log(error) }
            return false
        }
        guard let key = live.provenRecoveryKey() else {
            live.refuse(tap.id, .key)
            return false
        }
        active.withLock { $0 = tap }
        defer { active.withLock { $0 = nil } }
        guard case .success = live.prepare(recoveryKey: key, id: tap.id) else { return false }
        return true
    }

    /// Converts when asked, and ends what an earlier launch began. False only when he quits instead: with a conversion
    /// neither done nor undone, nothing of Life may start.
    @MainActor internal static func finish() async -> Bool {
        guard isDue else { return true }
        StorageState.shared.isConverting = true
        defer { StorageState.shared.isConverting = false }
        var failures = 0
        while !(await finishOnce()) {
            // Life's own folder is the volume by now, and only its key is missing.
            if live.journal?.step == .inPlace, !LifeStorage.live.isReady {
                guard await StorageOpening.open() else { return false }
                continue
            }
            failures += 1
            if failures > 2 {
                guard StorageOpening.keepTrying(until: finishOnce) else { return false }
            } else {
                do { try await Task.sleep(for: .seconds(30)) } catch { return false }
            }
        }
        return true
    }

    /// One at a time: a try behind an alert may still run when a button asks for the next.
    @concurrent nonisolated private static func finishOnce() async -> Bool { turn.withLock { live.finish() } }
    private static let turn: NSLock = .init()

    /// Cheap when nothing changed: two small reads.
    @concurrent nonisolated internal static func reseal() async { live.reseal() }

    private static func takeLock() -> Bool { OneLife.holds(LifeStorage.live.controlLock) }

    private static func isApproved(_ line: String) -> Bool {
        guard let bytes = FileManager.default.contents(atPath: "/etc/fstab") else { return false }
        return String(data: bytes, encoding: .utf8)?.split(separator: "\n").contains(Substring(line)) == true
    }

    /// macOS's own administrator dialog adds the line. An approval that arrives another way, such as an administrator
    /// command approved on the phone, ends the dialog.
    private static func approve(_ line: String) -> Bool {
        guard let tap = active.withLock({ $0 }), live.journal?.id == tap.id, !Task.isCancelled else { return false }
        if tap.approval == .phone {
            let until = ContinuousClock.now + .seconds(120)
            while !Task.isCancelled, ContinuousClock.now < until {
                if isApproved(line) { return true }
                if request?.id != tap.id { return isApproved(line) }
                Thread.sleep(forTimeInterval: 0.25)
            }
            return false
        }
        if isApproved(line) { return true }
        // The line is made of a volume's UUID and fixed words, so it needs no escaping.
        let add =
            "[ -s /etc/fstab ] && [ -n \\\"$(tail -c1 /etc/fstab)\\\" ] && echo >> /etc/fstab; "
            + "echo '\(line)' >> /etc/fstab"
        let ask = Helper.silentProcess(
            executable: URL(filePath: "/usr/bin/osascript"),
            arguments: [
                "-e",
                "do shell script \"\(add)\" with administrator privileges with prompt \"Allow Life to encrypt its files on this Mac. macOS asks once.\"",
            ])
        defer { dialog.withLock { $0 = nil } }
        do {
            try dialog.withLock {
                try Task.checkCancellation()
                try ask.run()
                $0 = ask
            }
        } catch {
            HelperRead.log(error)
            return false
        }
        let until = ContinuousClock.now + approvalTime
        while !Task.isCancelled, ask.isRunning, !isApproved(line), ContinuousClock.now < until {
            Thread.sleep(forTimeInterval: 0.5)
        }
        if ask.isRunning { ask.terminate() }
        return !Task.isCancelled && isApproved(line)
    }
}
