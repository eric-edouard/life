import CryptoKit
import Foundation
import LifeAppWire
import Security

public enum RecoveryError: Error { case unsafe }

/// Signed release metadata independently authenticating Mac upgrade metadata (never trusting unsigned XML tags alone).
public struct SignedReleaseMetadata: Codable, Equatable, Sendable {
    public let platform: String
    public let recoveryProtocol: Int
    public let rollbackShape: String
    public let sha256: String
    public let size: UInt64
    public let targetPhoneProtocolRange: String?
    public let targetProtocolRange: String?
    public let version: String

    public init(
        platform: String = "mac",
        recoveryProtocol: Int,
        rollbackShape: String,
        sha256: String,
        size: UInt64,
        targetPhoneProtocolRange: String? = nil,
        targetProtocolRange: String? = nil,
        version: String
    ) {
        self.platform = platform
        self.recoveryProtocol = recoveryProtocol
        self.rollbackShape = rollbackShape
        self.sha256 = sha256
        self.size = size
        self.targetPhoneProtocolRange = targetPhoneProtocolRange
        self.targetProtocolRange = targetProtocolRange
        self.version = version
    }

    /// Verifies an Ed25519 signature over canonical sorted-key JSON bytes against a raw 32-byte base64 public key.
    public func verify(signatureBase64: String, publicKeyBase64: String) -> Bool {
        guard platform == "mac", recoveryProtocol >= 1, size > 0,
            rollbackShape.lowercased().wholeMatch(of: /[0-9a-f]{64}/) != nil,
            sha256.lowercased().wholeMatch(of: /[0-9a-f]{64}/) != nil,
            let sig = Data(base64Encoded: signatureBase64),
            let keyBytes = Data(base64Encoded: publicKeyBase64),
            let key = try? Curve25519.Signing.PublicKey(rawRepresentation: keyBytes)
        else { return false }
        let normalized = Self(
            platform: platform,
            recoveryProtocol: recoveryProtocol,
            rollbackShape: rollbackShape.lowercased(),
            sha256: sha256.lowercased(),
            size: size,
            targetPhoneProtocolRange: targetPhoneProtocolRange,
            targetProtocolRange: targetProtocolRange,
            version: version
        )
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
        guard let payload = try? encoder.encode(normalized) else { return false }
        return key.isValidSignature(sig, for: payload)
    }
}

public enum Files {
    public static let root = FileManager.default.homeDirectoryForCurrentUser
        .appending(path: "Library/Application Support/Life/state/host-update", directoryHint: .isDirectory)
    public static let app = URL(filePath: "/Applications/Life.app", directoryHint: .isDirectory)
    public static var now: Int64 { Int64(Date().timeIntervalSince1970 * 1000) }

    public static func prepare(_ directory: URL) throws {
        try FileManager.default.createDirectory(
            at: directory, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        var st = stat()
        guard directory.resolvingSymlinksInPath().path == directory.path,
            lstat(directory.path, &st) == 0, st.st_uid == getuid(), st.st_mode & S_IFMT == S_IFDIR,
            chmod(directory.path, 0o700) == 0
        else { throw RecoveryError.unsafe }
    }

    public static func read<T: Decodable>(_ type: T.Type, _ file: URL) -> T? {
        let fd = open(file.path, O_RDONLY | O_NOFOLLOW | O_NONBLOCK)
        guard fd >= 0 else { return nil }
        let handle = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
        var st = stat()
        guard fstat(fd, &st) == 0, st.st_mode & S_IFMT == S_IFREG, st.st_uid == getuid(),
            st.st_size > 0, st.st_size <= 16384
        else { return nil }
        do {
            guard let bytes = try handle.read(upToCount: 16385), bytes.count == st.st_size else { return nil }
            return try HelperRead.decode(type, from: bytes)
        } catch {
            HelperRead.log(error)
            return nil
        }
    }

    public static func save(_ value: some Encodable, _ file: URL) throws {
        try JSONEncoder().encode(value).write(to: file, options: .atomic)
    }

    public static func team(_ url: URL, app: Bool) throws -> String {
        var code: SecStaticCode?
        var info: CFDictionary?
        var requirement: SecRequirement?
        let rule =
            "anchor apple generic and certificate leaf[field.1.2.840.113635.100.6.1.13] exists"
            + (app ? " and identifier \"app.life.mac\"" : "")
        guard SecStaticCodeCreateWithPath(url as CFURL, [], &code) == errSecSuccess, let code,
            SecRequirementCreateWithString(rule as CFString, [], &requirement) == errSecSuccess, let requirement,
            SecStaticCodeCheckValidity(
                code, SecCSFlags(rawValue: kSecCSCheckAllArchitectures | kSecCSStrictValidate | kSecCSCheckNestedCode),
                requirement) == errSecSuccess,
            SecCodeCopySigningInformation(code, SecCSFlags(rawValue: kSecCSSigningInformation), &info) == errSecSuccess,
            let team = (info as? [String: Any])?[kSecCodeInfoTeamIdentifier as String] as? String, !team.isEmpty
        else { throw RecoveryError.unsafe }
        return team
    }

    public static func version(_ url: URL) throws -> String {
        let bytes = try Data(contentsOf: url.appending(path: "Contents/Info.plist"))
        guard let dict = try PropertyListSerialization.propertyList(from: bytes, format: nil) as? [String: Any],
            let version = dict["CFBundleShortVersionString"] as? String, dict["CFBundleVersion"] as? String == version,
            dict["CFBundleExecutable"] as? String == "Life"
        else { throw RecoveryError.unsafe }
        return version
    }

    public static func shape(_ url: URL) -> String? {
        let file = url.appending(path: "Contents/Resources/rollback-shape.txt")
        do {
            return try String(contentsOf: file, encoding: .utf8).trimmingCharacters(in: .whitespacesAndNewlines)
        } catch {
            HelperRead.log(error)
            return nil
        }
    }
}

extension Health {
    public init(attempt: UUID, version: String, gateway: Int32, workers: [Int32], started: Int64) {
        self.init(
            attempt: attempt, version: version, pid: getpid(), gateway: gateway, workers: workers.sorted(),
            started: started, at: Files.now)
    }
}

extension Transaction {
    public static let file = Files.root.appending(path: "transaction.json")
    public static var active: Self? { Files.read(Self.self, file) }

    public var folder: URL { Files.root.appending(path: id.uuidString) }
    public var backup: URL { folder.appending(path: "Previous.app") }
    public var executable: URL { folder.appending(path: "LifeRecovery") }
    public var label: String { "app.life.mac.recovery." + id.uuidString }
    public var plist: URL {
        FileManager.default.homeDirectoryForCurrentUser.appending(path: "Library/LaunchAgents/\(label).plist")
    }

    public init(
        old: String, target: String, shape: String, targetShape: String? = nil, recoveryProtocol: Int? = nil
    ) {
        let now = Files.now
        self.init(
            id: UUID(), old: old, target: target, shape: shape, targetShape: targetShape,
            recoveryProtocol: recoveryProtocol, started: now, since: now)
    }

    public var migrationFile: URL { folder.appending(path: "migration.json") }
    public var writeBoundaryAckFile: URL { folder.appending(path: "write-boundary.ack") }

    // Only pairs proven by a signed, stapled /Applications rehearsal may be added here until Phase 5 unlocks
    // authenticated release metadata + write-boundary recovery rehearsals.
    public var rehearsed: Bool {
        let pairs: Set<String> = []
        return pairs.contains("\(old):\(target):\(shape)")
    }

    public func eligible(size: UInt64) -> Bool {
        var st = stat()
        guard rehearsed, size > 0, size < 1 << 34, old != target,
            shape.wholeMatch(of: /[0-9a-f]{64}/) != nil,
            effectiveTargetShape.wholeMatch(of: /[0-9a-f]{64}/) != nil,
            Files.shape(Files.app) == shape,
            Files.app.resolvingSymlinksInPath().path == Files.app.path,
            lstat(Files.app.path, &st) == 0, st.st_uid == getuid(), access(Files.app.path, W_OK) == 0,
            access("/Applications", W_OK) == 0
        else { return false }
        let space: Int
        do {
            guard
                let available = try Files.app.resourceValues(forKeys: [.volumeAvailableCapacityKey])
                    .volumeAvailableCapacity
            else { return false }
            space = available
        } catch {
            HelperRead.log(error)
            return false
        }
        guard UInt64(space) > 4 * size + (2 << 30) else { return false }
        if FileManager.default.fileExists(atPath: Self.file.path) {
            guard let prior = Self.active, prior.phase.terminal, prior.phase != .manual, prior.target != target else {
                return false
            }
        }
        return true
    }

    public func canRelaunch() -> Bool {
        guard rehearsed, Files.shape(Files.app) == shape, Files.shape(backup) == shape,
            let watcher = Files.read(Int32.self, folder.appending(path: "watcher")), watcher > 1, kill(watcher, 0) == 0
        else { return false }
        do {
            guard try Files.version(Files.app) == old, try Files.version(backup) == old else { return false }
            let team = try Files.team(Files.app, app: true)
            return try Files.team(backup, app: true) == team && Files.team(executable, app: false) == team
        } catch {
            HelperRead.log(error)
            return false
        }
    }

    public func arm(size: UInt64, launch: (URL, () -> Bool) throws -> Void) throws {
        guard eligible(size: size), Bundle.main.bundleURL.path == Files.app.path else { throw RecoveryError.unsafe }
        let lock = open(Files.root.appending(path: "prepare.lock").path, O_CREAT | O_RDWR | O_NOFOLLOW, 0o600)
        guard lock >= 0 else { throw RecoveryError.unsafe }
        defer { close(lock) }
        guard flock(lock, LOCK_EX | LOCK_NB) == 0, eligible(size: size) else { throw RecoveryError.unsafe }
        let team = try Files.team(Files.app, app: true)
        guard try Files.version(Files.app) == old else { throw RecoveryError.unsafe }
        try Files.prepare(folder)
        let fm = FileManager.default
        try fm.copyItem(at: Files.app, to: backup)
        try fm.copyItem(at: backup.appending(path: "Contents/Helpers/LifeRecovery"), to: executable)
        guard try Files.team(backup, app: true) == team, try Files.team(executable, app: false) == team,
            try Files.version(backup) == old, Files.shape(backup) == shape
        else { throw RecoveryError.unsafe }
        let job: [String: Any] = [
            "Label": label, "ProgramArguments": [executable.path], "RunAtLoad": true,
            "KeepAlive": ["SuccessfulExit": false], "ThrottleInterval": 10,
        ]
        try fm.createDirectory(at: plist.deletingLastPathComponent(), withIntermediateDirectories: true)
        try PropertyListSerialization.data(fromPropertyList: job, format: .xml, options: 0).write(
            to: plist, options: .withoutOverwriting)
        try Files.save(self, Self.file)
        let readyFile = folder.appending(path: "ready")
        try launch(plist) { Files.read(UUID.self, readyFile) == id }
    }
}
