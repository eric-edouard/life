import CryptoKit
import Darwin
import Foundation
import LifeAppWire

/// Life's folder on this Mac. Once encrypted it is a volume of its own mounted there, which only Life.app opens. What
/// must be read while it is locked is in the control folder beside it, and none of that is personal.
public struct LifeStorage: Sendable {
    public struct Volume: Codable, Equatable, Sendable {
        public let uuid: String
        public init(uuid: String) { self.uuid = uuid }
    }

    public enum Problem: Error, Equatable, Sendable {
        /// `volume.json` is there and says nothing: encrypted, but which volume is unknown.
        case unreadable
        case noKey
        /// macOS did not open or mount it: a wrong key, a missing volume, or a disk that isn't ready.
        case notOpened
    }

    /// `diskutil` with these arguments, the key on its input, never in an argument.
    public typealias Disks = @Sendable (_ arguments: [String], _ input: String?) -> (code: Int32, out: Data)

    public static let live = Self(
        folder: FileManager.default.homeDirectoryForCurrentUser
            .appending(path: "Library/Application Support/Life", directoryHint: .isDirectory))

    public let folder: URL
    public let control: URL

    public init(folder: URL) {
        self.folder = folder
        control = folder.deletingLastPathComponent()
            .appending(path: folder.lastPathComponent + " Storage", directoryHint: .isDirectory)
    }

    private var volumeFile: URL { control.appending(path: "volume.json") }
    private var sealedKey: URL { control.appending(path: "key.sealed") }

    /// Encrypted unless the file is known to be absent: one that can't be looked at must never pass for a fresh install.
    public var isEncrypted: Bool {
        var found = stat()
        return lstat(volumeFile.path, &found) == 0 || errno != ENOENT
    }

    public var volume: Volume? {
        Files.read(Volume.self, volumeFile).flatMap { UUID(uuidString: $0.uuid) }.map { Volume(uuid: $0.uuidString) }
    }

    /// Where the app, the recovery watcher and the server (`hostUpdateDirOf`) meet for an update.
    public var updates: URL {
        (isEncrypted ? control : folder.appending(path: "state"))
            .appending(path: "host-update", directoryHint: .isDirectory)
    }

    /// Taken before the volume is opened, so two launches can't race for it.
    public var lock: URL { (isEncrypted ? control : folder).appending(path: "app.lock") }

    /// The volume mounted exactly at Life's folder; nil for an ordinary folder or a locked one.
    public var mounted: String? {
        var found = statfs()
        guard statfs(folder.path, &found) == 0 else { return nil }
        let point = withUnsafeBytes(of: &found.f_mntonname) { String(bytes: $0.prefix { $0 != 0 }, encoding: .utf8) }
        guard point == folder.path else { return nil }
        do {
            return try URL(filePath: folder.path).resourceValues(forKeys: [.volumeUUIDStringKey]).volumeUUIDString
        } catch {
            HelperRead.log(error)
            return nil
        }
    }

    /// Whether Life's folder may be used: an ordinary one, or its volume mounted there.
    public var isReady: Bool { !isEncrypted || (mounted != nil && mounted == volume?.uuid) }

    /// Opens the volume at Life's folder. Nothing may read or write there before this returns.
    public func open(
        key: () -> String?, disks: Disks = Self.diskutil, mounted: (() -> String?)? = nil, tries: Int = 1
    ) -> Result<Void, Problem> {
        guard isEncrypted else { return .success(()) }
        guard let uuid = volume?.uuid else { return .failure(.unreadable) }
        let isOpen = { (mounted?() ?? self.mounted) == uuid }
        if isOpen() { return .success(()) }
        guard let key = key() else { return .failure(.noKey) }
        for _ in 0..<tries {
            // macOS or another tool may have mounted it elsewhere: one place only.
            if let place = Self.mountPoint(uuid, disks), place != folder.path { _ = disks(["unmount", uuid], nil) }
            let unlock = ["apfs", "unlockVolume", uuid, "-stdinpassphrase", "-mountpoint", folder.path]
            // Refused for a volume that is already unlocked, which only needs mounting.
            if disks(unlock, key).code != 0 { _ = disks(["mount", "-mountPoint", folder.path, uuid], nil) }
            if isOpen() { return .success(()) }
        }
        return .failure(.notOpened)
    }

    static func mountPoint(_ uuid: String, _ disks: Disks) -> String? {
        let found = disks(["info", "-plist", uuid], nil)
        guard found.code == 0 else { return nil }
        do {
            let info = try PropertyListSerialization.propertyList(from: found.out, format: nil) as? [String: Any]
            let point = info?["MountPoint"] as? String
            return point?.isEmpty == false ? point : nil
        } catch {
            HelperRead.log(error)
            return nil
        }
    }

    /// Ended after 30 seconds, where an open takes about two: a disk that never answers must not hold Life's start.
    public static let diskutil: Disks = { arguments, input in
        let process = Process()
        process.executableURL = URL(filePath: "/usr/sbin/diskutil")
        process.arguments = arguments
        let out = Pipe()
        let stdin = Pipe()
        process.standardOutput = out
        process.standardError = FileHandle.nullDevice
        process.standardInput = stdin
        do { try process.run() } catch {
            HelperRead.log(error)
            return (-1, Data())
        }
        let limit = DispatchWorkItem { kill(process.processIdentifier, SIGKILL) }
        DispatchQueue.global().asyncAfter(deadline: .now() + 30, execute: limit)
        defer { limit.cancel() }
        _ = fcntl(stdin.fileHandleForWriting.fileDescriptor, F_SETNOSIGPIPE, 1)
        do {
            if let input { try stdin.fileHandleForWriting.write(contentsOf: Data(input.utf8)) }
            try stdin.fileHandleForWriting.close()
        } catch { HelperRead.log(error) }
        let bytes = out.fileHandleForReading.readDataToEndOfFile()
        process.waitUntilExit()
        return (process.terminationStatus, bytes)
    }
}

/// The volume's key, sealed with the key the owner already keeps for the backup, so a lost Keychain loses nothing.
extension LifeStorage {
    private static func sealing(_ recoveryKey: String) -> SymmetricKey {
        // 32 random bytes as text (`backup start`), so no slow password hash is needed.
        HKDF<SHA256>.deriveKey(
            inputKeyMaterial: SymmetricKey(data: Data(recoveryKey.utf8)), info: Data("life.volume-key".utf8),
            outputByteCount: 32)
    }

    /// Replaces the sealed copy only by one that was read back and opens.
    public func seal(key: String, with recoveryKey: String) throws {
        guard !recoveryKey.isEmpty,
            let sealed = try AES.GCM.seal(Data(key.utf8), using: Self.sealing(recoveryKey)).combined
        else { throw RecoveryError.unsafe }
        try Files.prepare(control)
        let next = sealedKey.appendingPathExtension("new")
        try Files.saveDurably(sealed, next)
        guard Self.unseal(next, with: recoveryKey) == key, rename(next.path, sealedKey.path) == 0
        else { throw RecoveryError.unsafe }
    }

    public var hasSealedKey: Bool { access(sealedKey.path, F_OK) == 0 }

    /// The volume's key, or nil when this isn't the recovery key it was sealed with.
    public func key(recoveredWith recoveryKey: String) -> String? { Self.unseal(sealedKey, with: recoveryKey) }

    private static func unseal(_ file: URL, with recoveryKey: String) -> String? {
        guard let sealed = Files.read(Data.self, file) else { return nil }
        do {
            let opened = try AES.GCM.open(AES.GCM.SealedBox(combined: sealed), using: sealing(recoveryKey))
            return String(data: opened, encoding: .utf8)
        } catch {
            return nil
        }
    }
}
