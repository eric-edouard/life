import Foundation
import Security

public enum RecoveryError: Error { case unsafe }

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
            st.st_size > 0, st.st_size <= 16384, let bytes = try? handle.read(upToCount: 16385),
            bytes.count == st.st_size
        else { return nil }
        return try? JSONDecoder().decode(type, from: bytes)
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
        return (try? String(contentsOf: file, encoding: .utf8))?.trimmingCharacters(in: .whitespacesAndNewlines)
    }
}

public struct Health: Codable, Equatable, Sendable {
    public let attempt: UUID
    public let version: String
    public let pid: Int32
    public let gateway: Int32
    public let workers: [Int32]
    public let started: Int64
    public var at: Int64
    public init(attempt: UUID, version: String, gateway: Int32, workers: [Int32], started: Int64) {
        self.attempt = attempt; self.version = version; self.gateway = gateway; self.workers = workers.sorted()
        self.started = started; at = Files.now; pid = getpid()
    }
}

public struct Serving: Codable, Sendable {
    public let pid: Int32
    public let at: Int64
}

public struct Transaction: Codable, Sendable {
    public enum Phase: String, Codable, Sendable {
        case prepared, installing, validating, restoring, restored, restarting, failed, updated, rolledBack, manual
        public var terminal: Bool { [.failed, .updated, .rolledBack, .manual].contains(self) }
    }
    public let id: UUID
    public let old: String
    public let target: String
    public let shape: String
    public let started: Int64
    public var phase: Phase = .prepared
    public var since: Int64
    public var folder: URL { Files.root.appending(path: id.uuidString) }
    public var backup: URL { folder.appending(path: "Previous.app") }
    public var executable: URL { folder.appending(path: "LifeRecovery") }
    public var label: String { "app.life.mac.recovery." + id.uuidString }
    public var plist: URL {
        FileManager.default.homeDirectoryForCurrentUser.appending(path: "Library/LaunchAgents/\(label).plist")
    }
    public static let file = Files.root.appending(path: "transaction.json")
    public static var active: Self? { Files.read(Self.self, file) }

    public init(old: String, target: String, shape: String) {
        id = UUID(); self.old = old; self.target = target; self.shape = shape
        started = Files.now; since = started
    }

    // Only pairs proven by a signed, stapled /Applications rehearsal may be added here.
    public var rehearsed: Bool {
        let pairs: Set<String> = []
        return pairs.contains("\(old):\(target):\(shape)")
    }

    public func eligible(size: UInt64) -> Bool {
        var st = stat()
        guard rehearsed, size > 0, size < 1 << 34, old != target,
            shape.wholeMatch(of: /[0-9a-f]{64}/) != nil, Files.shape(Files.app) == shape,
            Files.app.resolvingSymlinksInPath().path == Files.app.path,
            lstat(Files.app.path, &st) == 0, st.st_uid == getuid(), access(Files.app.path, W_OK) == 0,
            access("/Applications", W_OK) == 0,
            let space = try? Files.app.resourceValues(forKeys: [.volumeAvailableCapacityKey]).volumeAvailableCapacity,
            UInt64(space) > 4 * size + (2 << 30)
        else { return false }
        if FileManager.default.fileExists(atPath: Self.file.path) {
            guard let prior = Self.active, prior.phase.terminal, prior.phase != .manual, prior.target != target else {
                return false
            }
        }
        return true
    }

    public func canRelaunch() -> Bool {
        guard rehearsed, Files.shape(Files.app) == shape, Files.shape(backup) == shape,
            (try? Files.version(Files.app)) == old, (try? Files.version(backup)) == old,
            let team = try? Files.team(Files.app, app: true),
            (try? Files.team(backup, app: true)) == team, (try? Files.team(executable, app: false)) == team,
            let watcher = Files.read(Int32.self, folder.appending(path: "watcher")), watcher > 1, kill(watcher, 0) == 0
        else { return false }
        return true
    }

    public func arm(size: UInt64) throws {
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
        let process = Process()
        process.executableURL = URL(filePath: "/bin/launchctl")
        process.arguments = ["bootstrap", "gui/\(getuid())", plist.path]
        try process.run()
        for _ in 0..<150 {
            if !process.isRunning && process.terminationStatus != 0 { break }
            if Files.read(UUID.self, folder.appending(path: "ready")) == id { return }
            Thread.sleep(forTimeInterval: 0.2)
        }
        if process.isRunning { process.terminate() }
        throw RecoveryError.unsafe
    }
}
