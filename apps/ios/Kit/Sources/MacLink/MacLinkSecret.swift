import Darwin
import Foundation
import Synchronization

/// The one secret this app's processes derive their Mac link keys from (`MacLinkDialer.configure`): 32 bytes, base64 in
/// the app's Keychain group, made once. The write is add-only, so a first-launch race leaves one secret: every process
/// reads back the one that landed, and the app and the notifications keep their keys across launches.
public enum MacLinkSecret {
    /// Never renamed: a phone's secret is stored under it.
    internal static let account: String = "mac-link-secret"

    private static let secretByteCount: Int = 32
    private static let lockFileMode: mode_t = 0o600

    /// The secret once read or made: a read that found none is tried again, as the Keychain is locked before the first
    /// unlock.
    private static let cached: Mutex<Data?> = .init(nil)

    /// The stored secret, made on its first read; nil while none can be read (a Keychain locked before the first
    /// unlock), so a dial waits for one instead of dialing as another phone.
    public static func read() -> Data? {
        cached.withLock { cached in
            if let cached { return cached }
            let kept: Data? = read(
                readRaw: { Keychain.app.read($0) },
                add: { Keychain.app.add($0, account: $1) },
                save: { Keychain.app.save($0, account: $1) },
                acquireRecoveryLock: acquireCrossProcessRecoveryLock
            )
            cached = kept
            return kept
        }
    }

    /// The desktop has no extensions. Revocation retires its transport identity as well as OAuth.
    package static func forgetDesktopIdentity(delete: (String) -> Void) {
        cached.withLock { cached in
            delete(account)
            cached = nil
        }
        MacLinkDialer.forgetIdentity()
    }

    /// Storage seam for unit tests: recovers atomically via `save` inside a cross-process lock (re-reading before
    /// replacing so app and extension converge on one replacement) when unlocked Keychain holds a corrupted
    /// non-32-byte value, while keeping add-only race safety and returning nil when Keychain is locked.
    internal static func read(
        readRaw: (String) -> String?,
        add: (String, String) -> Bool,
        save: (String, String) -> Bool,
        acquireRecoveryLock: () -> (() -> Void)?
    ) -> Data? {
        if let text: String = readRaw(account) {
            if let valid: Data = decodeValid(text) { return valid }
            guard let release: () -> Void = acquireRecoveryLock() else { return nil }
            defer { release() }
            guard let current: String = readRaw(account) else { return nil }
            if let valid: Data = decodeValid(current) { return valid }
            let replacement: Data = randomSecret()
            return save(replacement.base64EncodedString(), account) ? replacement : nil
        }
        let made: Data = randomSecret()
        // Add-only: a lost race to write keeps the winner's secret, which is the one every process reads.
        return add(made.base64EncodedString(), account) ? made : readRaw(account).flatMap(decodeValid)
    }

    /// Resolves the shared lock directory: a configured App Group must resolve (never falling back to a process-local
    /// temp directory, which would let app and extension take separate locks); unbundled test runs without `LifeAppGroup`
    /// use `temporaryDirectory`.
    internal static func recoveryLockDirectory(
        appGroup: String?,
        containerURL: (String) -> URL?,
        temporaryDirectory: URL
    ) -> URL? {
        if let appGroup, !appGroup.isEmpty {
            return containerURL(appGroup)
        }
        return temporaryDirectory
    }

    private static func acquireCrossProcessRecoveryLock() -> (() -> Void)? {
        let files: FileManager = .init()
        // The Mac app is one process with no app group, though macOS answers a path for one: its own folder does.
        let appGroup: String? =
            ProcessInfo.processInfo.isMacCatalystApp
            ? nil : Bundle.main.object(forInfoDictionaryKey: "LifeAppGroup") as? String
        guard
            let dir: URL = recoveryLockDirectory(
                appGroup: appGroup,
                containerURL: { files.containerURL(forSecurityApplicationGroupIdentifier: $0) },
                temporaryDirectory: files.temporaryDirectory
            )
        else { return nil }
        let path: String = dir.appendingPathComponent("mac-link-secret.lock").path
        let descriptor: Int32 = open(path, O_CREAT | O_RDWR, lockFileMode)
        guard descriptor >= 0 else { return nil }
        guard flock(descriptor, LOCK_EX) == 0 else {
            close(descriptor)
            return nil
        }
        return {
            flock(descriptor, LOCK_UN)
            close(descriptor)
        }
    }

    private static func randomSecret() -> Data {
        Data((0..<secretByteCount).map { _ in UInt8.random(in: .min ... .max) })
    }

    private static func decodeValid(_ text: String) -> Data? {
        guard let bytes = Data(base64Encoded: text), bytes.count == secretByteCount else { return nil }
        return bytes
    }
}
