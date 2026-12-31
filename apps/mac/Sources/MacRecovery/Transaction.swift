import Foundation
import LifeAppWire
import Security

public enum RecoveryError: Error { case unsafe, watcher }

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

    /// On the disk before it returns, and whole or not at all: a power cut must not lose where an update stands.
    public static func saveDurably(_ value: some Encodable, _ file: URL) throws {
        let next = file.appendingPathExtension("next")
        try JSONEncoder().encode(value).write(to: next)
        let handle = try FileHandle(forWritingTo: next)
        defer { do { try handle.close() } catch { HelperRead.log(error) } }
        guard fcntl(handle.fileDescriptor, F_FULLFSYNC) == 0, rename(next.path, file.path) == 0
        else { throw RecoveryError.unsafe }
    }

    /// Deletes a file or folder if it is there.
    public static func remove(_ url: URL) {
        guard FileManager.default.fileExists(atPath: url.path) else { return }
        do { try FileManager.default.removeItem(at: url) } catch { HelperRead.log(error) }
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

extension RefusedRelease {
    public static let file = Files.root.appending(path: "refused.json")

    /// The release `current` may not be updated to from the phone.
    public static func target(for current: String, root: URL = Files.root) -> String? {
        guard let refused = Files.read(Self.self, root.appending(path: "refused.json")), refused.old == current
        else { return nil }
        return refused.target
    }
}

extension Transaction {
    public static let file = Files.root.appending(path: "transaction.json")
    public static var active: Self? { Files.read(Self.self, file) }

    public var folder: URL { Files.root.appending(path: id.uuidString) }
    /// Neither copy is named `.app`: nobody can open an older Life over newer data.
    public var backup: URL { folder.appending(path: "Previous") }
    /// What takes Life.app's place in a restore, and then the app it replaced.
    public var swap: URL { folder.appending(path: "Restore") }
    public var executable: URL { folder.appending(path: "LifeRecovery") }
    public var label: String { "app.life.mac.recovery." + id.uuidString }
    public var plist: URL {
        FileManager.default.homeDirectoryForCurrentUser.appending(path: "Library/LaunchAgents/\(label).plist")
    }

    /// What the feed offers. A feed that doesn't say how the release stores data gives no shape, never the installed one.
    public init(old: String, target: String, shape: String?, feedShape: String?) {
        self.init(old: old, target: target, shape: shape ?? "", targetShape: feedShape ?? "", recoveryProtocol: 2)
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
    /// When Life handed over to the installer.
    public var installFile: URL { folder.appending(path: "install") }
    /// Throttled download progress heartbeat written while Sparkle receives bytes.
    public var downloadBeatFile: URL { folder.appending(path: "download-beat") }
    public var writeBoundaryAckFile: URL { folder.appending(path: "write-boundary.ack") }

    public func eligible(size: UInt64) -> Bool {
        var st = stat()
        guard size > 0, size < 1 << 34, old != target,
            hasShapes,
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
        // A small download still becomes a whole app, and Sparkle can fall back to the whole package.
        guard UInt64(space) > 4 * max(size, 640 << 20) + (2 << 30) else { return false }
        if FileManager.default.fileExists(atPath: Self.file.path) {
            guard let prior = Self.active, prior.phase.terminal, prior.phase != .manual,
                prior.target != target || prior.phase == .failed
            else { return false }
        }
        return true
    }

    /// Why Life may not hand over to the installer, or nil: nothing watches (`watcher`), or the installed app or its
    /// copy isn't the one it was (`check_failed`).
    public func relaunchRefusal() -> String? {
        guard let watcher = Files.read(Int32.self, folder.appending(path: "watcher")), watcher > 1,
            kill(watcher, 0) == 0
        else { return "watcher" }
        do {
            guard Files.shape(Files.app) == shape, Files.shape(backup) == shape,
                try Files.version(Files.app) == old, try Files.version(backup) == old
            else { return "check_failed" }
            let team = try Files.team(Files.app, app: true)
            let isSame = try Files.team(backup, app: true) == team && Files.team(executable, app: false) == team
            return isSame ? nil : "check_failed"
        } catch {
            HelperRead.log(error)
            return "check_failed"
        }
    }

    public func arm(
        size: UInt64, launch: (URL, () -> Bool) throws -> Void, now: () -> Int64 = { Files.now }
    ) throws {
        guard eligible(size: size), Bundle.main.bundleURL.path == Files.app.path else { throw RecoveryError.unsafe }
        let lock = open(Files.root.appending(path: "prepare.lock").path, O_CREAT | O_RDWR | O_NOFOLLOW, 0o600)
        guard lock >= 0 else { throw RecoveryError.unsafe }
        defer { close(lock) }
        guard flock(lock, LOCK_EX | LOCK_NB) == 0, eligible(size: size) else { throw RecoveryError.unsafe }
        let team = try Files.team(Files.app, app: true)
        guard try Files.version(Files.app) == old else { throw RecoveryError.unsafe }
        try Files.prepare(folder)
        clearEarlierAttempts()
        let fm = FileManager.default
        try fm.copyItem(at: Files.app, to: backup)
        try fm.copyItem(at: backup.appending(path: "Contents/Helpers/LifeRecovery"), to: executable)
        guard try Files.team(backup, app: true) == team, try Files.team(executable, app: false) == team,
            try Files.version(backup) == old, Files.shape(backup) == shape
        else { throw RecoveryError.unsafe }
        let readyFile = folder.appending(path: "ready")
        _ = try finalizeArm(
            file: Self.file,
            cancelFile: folder.appending(path: "cancel"),
            writeJob: { try self.writeJob() },
            launch: { try launch(self.plist) { Files.read(UUID.self, readyFile) == self.id } },
            removeJob: { self.removeJob() },
            now: now)
    }

    /// Commits an armed `.prepared` transaction with a fresh `since` timestamp (preserving `started`),
    /// and rolls back cleanly to `.failed` if launching `LifeRecovery` fails.
    public func finalizeArm(
        file: URL = Self.file,
        cancelFile: URL? = nil,
        writeJob: () throws -> Void,
        launch: () throws -> Void,
        removeJob: () -> Void,
        now: () -> Int64 = { Files.now }
    ) throws -> Transaction {
        var armed = self
        armed.since = now()
        try writeJob()
        do {
            try Files.saveDurably(armed, file)
            try launch()
            return armed
        } catch {
            do { try Files.save(id, cancelFile ?? folder.appending(path: "cancel")) } catch { HelperRead.log(error) }
            removeJob()
            armed.phase = .failed
            armed.since = now()
            do { try Files.saveDurably(armed, file) } catch { HelperRead.log(error) }
            throw error
        }
    }

    func writeJob() throws {
        let job: [String: Any] = [
            "Label": label, "ProgramArguments": [executable.path], "RunAtLoad": true,
            "KeepAlive": ["SuccessfulExit": false], "ThrottleInterval": 10,
        ]
        try FileManager.default.createDirectory(
            at: plist.deletingLastPathComponent(), withIntermediateDirectories: true)
        try PropertyListSerialization.data(fromPropertyList: job, format: .xml, options: 0).write(
            to: plist, options: .withoutOverwriting)
    }

    /// For an attempt no watcher runs anymore: unloading would end one.
    public func removeJob() {
        Files.remove(plist)
        _ = LifeProcesses.launchctl("bootout", "gui/\(getuid())/\(label)")
    }

    /// Every earlier attempt is over: its records stay, its app copies and any job left behind go.
    private func clearEarlierAttempts() {
        Files.remove(RefusedRelease.file)
        for file in LifeProcesses.launchAgents(prefix: "app.life.mac.recovery.") {
            Files.remove(file)
            _ = LifeProcesses.launchctl(
                "bootout", "gui/\(getuid())/\(file.deletingPathExtension().lastPathComponent)")
        }
        do {
            for folder in try FileManager.default.contentsOfDirectory(
                at: Files.root, includingPropertiesForKeys: nil)
            where UUID(uuidString: folder.lastPathComponent) != nil && folder.lastPathComponent != id.uuidString {
                for copy in ["Previous", "Restore"] { Files.remove(folder.appending(path: copy)) }
            }
        } catch { HelperRead.log(error) }
    }
}
