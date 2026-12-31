import AppKit
import LifeAppCore
import LifeAppWire
import MacRecovery

/// The conversion of Life's folder on this very Mac (`StorageConversion`): its Keychain, its administrator and its lock.
internal enum StorageConverting {
    private static let approvalTime: TimeInterval = 30 * 60

    internal static let live: StorageConversion = .init(
        .live,
        .init(
            disks: LifeStorage.diskutil, key: Keychain.storageKey, saveKey: Keychain.saveStorageKey,
            forgetKey: Keychain.forgetStorageKey, approve: approve, loadedJobs: LifeProcesses.loadedJobs,
            pause: LifeProcesses.pause, resume: LifeProcesses.resume, isUpdating: LifeProcesses.isUpdating,
            isInUse: LifeProcesses.isInUse, takeLock: takeLock))

    /// Set once by who asks for the conversion; the next launch does it, before anything of Life runs.
    private static let asked: String = "EncryptLife"

    internal static var isDue: Bool {
        live.isUnfinished || (UserDefaults.standard.bool(forKey: asked) && !LifeStorage.live.isEncrypted)
    }

    /// Converts when asked, and ends what an earlier launch began. False only when he quits instead: with a conversion
    /// neither done nor undone, nothing of Life may start.
    @MainActor internal static func finish() async -> Bool {
        guard isDue else { return true }
        StorageState.shared.isConverting = true
        defer { StorageState.shared.isConverting = false }
        if !live.isUnfinished {
            // Once: a refusal must not ask again at every start.
            UserDefaults.standard.removeObject(forKey: asked)
            guard MacRole.at(Helper.support) == .host, let recoveryKey = live.provenRecoveryKey(),
                await prepare(recoveryKey)
            else { return true }
        }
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

    @concurrent nonisolated private static func prepare(_ recoveryKey: String) async -> Bool {
        guard case .success = live.prepare(recoveryKey: recoveryKey) else { return false }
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
        if isApproved(line) { return true }
        // The line is made of a volume's UUID and fixed words, so it needs no escaping.
        let add =
            "[ -s /etc/fstab ] && [ -n \\\"$(tail -c1 /etc/fstab)\\\" ] && echo >> /etc/fstab; "
            + "echo '\(line)' >> /etc/fstab"
        let ask = Process()
        ask.executableURL = URL(filePath: "/usr/bin/osascript")
        ask.arguments = [
            "-e",
            "do shell script \"\(add)\" with administrator privileges with prompt \"Allow Life to encrypt its files on this Mac. macOS asks once.\"",
        ]
        ask.standardOutput = FileHandle.nullDevice
        ask.standardError = FileHandle.nullDevice
        do { try ask.run() } catch {
            HelperRead.log(error)
            return false
        }
        let until = Date(timeIntervalSinceNow: approvalTime)
        while ask.isRunning, !isApproved(line), Date() < until { Thread.sleep(forTimeInterval: 0.5) }
        if ask.isRunning { ask.terminate() }
        return isApproved(line)
    }
}
