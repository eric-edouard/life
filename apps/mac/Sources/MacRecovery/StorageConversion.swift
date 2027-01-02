import Darwin
import Foundation
import LifeAppWire

/// Puts Life's folder on an encrypted volume. The original stays whole and is only renamed aside. `prepare` runs while
/// Life does; `finish` runs at launch, before anything of Life, and picks up after a crash or a restart at any point.
public struct StorageConversion: Sendable {
    public typealias Journal = StorageConversionJournal
    public typealias Refusal = StorageConversionRefusal
    public typealias Failure = StorageConversionFailure

    /// What touches the Mac itself, given by Life.app and made up in tests.
    public struct Machine: Sendable {
        public var disks: LifeStorage.Disks
        public var key: @Sendable (_ uuid: String) -> String?
        public var saveKey: @Sendable (_ key: String, _ uuid: String) -> Bool
        public var forgetKey: @Sendable (_ uuid: String) -> Void
        /// Adds the line to `/etc/fstab` with an administrator's approval; true when it is there.
        public var approve: @Sendable (_ line: String) -> Bool
        public var loadedJobs: @Sendable () -> [String]
        /// Stops the jobs so that no restart starts them, and ends what still runs from Life.app.
        public var pause: @Sendable (_ jobs: [String]) -> Bool
        public var resume: @Sendable (_ jobs: [String]) -> Void
        /// Whether an update is under way: its recovery must never see its files move.
        public var isUpdating: @Sendable () -> Bool
        /// Whether another program has something under the folder open.
        public var isInUse: @Sendable (_ folder: URL) -> Bool
        /// The lock every Life takes once the folder is encrypted.
        public var takeLock: @Sendable () -> Bool
        public var free: @Sendable (_ folder: URL) -> Int64
        public var mounted: @Sendable (_ folder: URL) -> String?
        /// Between two tries at a disk or a Keychain that doesn't answer yet, as right after a sign-in.
        public var rest: @Sendable () -> Void

        package init(
            disks: @escaping LifeStorage.Disks, key: @escaping @Sendable (String) -> String?,
            saveKey: @escaping @Sendable (String, String) -> Bool, forgetKey: @escaping @Sendable (String) -> Void,
            approve: @escaping @Sendable (String) -> Bool, loadedJobs: @escaping @Sendable () -> [String],
            pause: @escaping @Sendable ([String]) -> Bool, resume: @escaping @Sendable ([String]) -> Void,
            isUpdating: @escaping @Sendable () -> Bool, isInUse: @escaping @Sendable (URL) -> Bool,
            takeLock: @escaping @Sendable () -> Bool,
            free: @escaping @Sendable (URL) -> Int64 = Self.free,
            mounted: @escaping @Sendable (URL) -> String? = { LifeStorage.volume(at: $0) },
            rest: @escaping @Sendable () -> Void = { Thread.sleep(forTimeInterval: 3) }
        ) {
            self.disks = disks
            self.key = key
            self.saveKey = saveKey
            self.forgetKey = forgetKey
            self.approve = approve
            self.loadedJobs = loadedJobs
            self.pause = pause
            self.resume = resume
            self.isUpdating = isUpdating
            self.isInUse = isInUse
            self.takeLock = takeLock
            self.free = free
            self.mounted = mounted
            self.rest = rest
        }

        public static func free(_ folder: URL) -> Int64 {
            var found = statfs()
            guard statfs(folder.path, &found) == 0 else { return 0 }
            return Int64(found.f_bavail) * Int64(found.f_bsize)
        }
    }

    /// Kept free beside the copy, so the Mac never fills up while both are there.
    static let margin: Int64 = 10 << 30

    public let storage: LifeStorage
    let machine: Machine

    public init(_ storage: LifeStorage = .live, _ machine: Machine) {
        self.storage = storage
        self.machine = machine
    }

    /// The readable original, until the owner lets it go.
    public var original: URL {
        storage.folder.deletingLastPathComponent().appending(
            path: storage.folder.lastPathComponent + " Before Encryption", directoryHint: .isDirectory)
    }
    var journalFile: URL { storage.control.appending(path: "conversion.json") }
    private var failureFile: URL { storage.control.appending(path: "conversion-failed.json") }
    /// Where the volume waits while the copy goes in.
    private var staging: URL { storage.control.appending(path: "New", directoryHint: .isDirectory) }

    /// Whether `finish` has something to do. One that can't be read counts: it must never pass for "never began".
    public var isUnfinished: Bool { access(journalFile.path, F_OK) == 0 || errno != ENOENT }
    public var journal: Journal? { Files.read(Journal.self, journalFile) }
    public var failure: Failure? { Files.read(Failure.self, failureFile) }

    public static func line(_ uuid: String) -> String { "UUID=\(uuid) none apfs rw,noauto,nobrowse" }

    // MARK: - While Life runs

    /// The recovery key once it is worth something: the owner said they saved it, and this Mac checked a backup with it
    /// in the last 48 hours. A lost disk or a lost Keychain then loses nothing.
    public func provenRecoveryKey(now: Date = .now) -> String? {
        let state = storage.folder.appending(path: "state")
        guard access(storage.folder.appending(path: "backup-key-unsaved").path, F_OK) != 0, errno == ENOENT,
            let backup = Files.read(StorageConversionBackup.self, state.appending(path: "backup.json")),
            backup.verifyError == nil,
            let checked = backup.verifiedAt.flatMap({ Self.date($0) }),
            (0..<(48 * 3600.0)).contains(now.timeIntervalSince(checked)),
            let host = Self.text(storage.folder.appending(path: "host-id")), host == backup.verifiedHostId
        else { return nil }
        return Self.text(state.appending(path: "backup.key"))
    }

    static func date(_ text: String) -> Date? {
        let format = ISO8601DateFormatter()
        format.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return format.date(from: text)
    }

    static func text(_ file: URL) -> String? {
        guard let bytes = FileManager.default.contents(atPath: file.path),
            let text = String(data: bytes, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines)
        else { return nil }
        return text.isEmpty ? nil : text
    }

    /// Seals the volume's key again when the recovery key changed (a move brings its own): the old one may be gone.
    public func reseal() {
        guard storage.isEncrypted, storage.isReady, let uuid = storage.volume?.uuid,
            let recoveryKey = Self.text(storage.folder.appending(path: "state/backup.key")),
            storage.key(recoveredWith: recoveryKey) == nil, let key = machine.key(uuid)
        else { return }
        do { try storage.seal(key: key, with: recoveryKey) } catch { HelperRead.log(error) }
    }

    /// Makes the volume and asks for the one approval. Life's own files are not touched.
    public func refuse(_ id: String?, _ why: Refusal, missing: Int64? = nil) {
        do {
            try Files.prepare(storage.control)
            var report = Failure(id: id, missingBytes: missing, why: why, at: Files.now)
            if let missing { report.requiredBytes = machine.free(storage.folder) + missing }
            try Files.saveDurably(report, failureFile)
        } catch { HelperRead.log(error) }
    }

    public func cancelReady(_ id: String) {
        guard let journal, journal.id == id, journal.step == .ready, journal.jobs.isEmpty else { return }
        undo(journal, .busy)
    }

    public func prepare(recoveryKey: String, id: String? = nil) -> Result<Void, Refusal> {
        var missing: Int64?
        let result = prepare(recoveryKey, id, &missing)
        if case .failure(let why) = result { refuse(id, why, missing: missing) }
        return result
    }

    private func prepare(_ recoveryKey: String, _ id: String?, _ missing: inout Int64?) -> Result<Void, Refusal> {
        guard !storage.isEncrypted, !isUnfinished else { return .failure(.volume) }
        guard !machine.isUpdating() else { return .failure(.busy) }
        do {
            try Files.prepare(storage.control)
            Files.remove(failureFile)
            var old = stat()
            guard lstat(original.path, &old) != 0, errno == ENOENT else { return .failure(.changed) }
            let deficit = try Self.size(storage.folder) + Self.margin + 1 - machine.free(storage.folder)
            guard deficit <= 0 else {
                missing = deficit
                return .failure(.space)
            }
            var journal = Journal(
                id: id, name: "Life-" + UUID().uuidString.prefix(8), uuid: "", step: .making, jobs: [])
            try Files.saveDurably(journal, journalFile)
            let made = make(&journal) { key, uuid in
                try storage.seal(key: key, with: recoveryKey)
                return machine.approve(Self.line(uuid)) ? .success(()) : .failure(.approval)
            }
            guard case .success = made else {
                if case .failure(let why) = made { refuse(id, why) }
                undo(journal, nil)
                return made
            }
            journal.step = .ready
            try Files.saveDurably(journal, journalFile)
            return .success(())
        } catch {
            HelperRead.log(error)
            if let journal { undo(journal, nil) }
            return .failure(.volume)
        }
    }

    /// The volume, unmounted and its key in the Keychain; then what `secure` asks.
    func make(
        _ journal: inout Journal, secure: (_ key: String, _ uuid: String) throws -> Result<Void, Refusal>
    ) -> Result<Void, Refusal> {
        do {
            try FileManager.default.createDirectory(at: staging, withIntermediateDirectories: true)
            guard let container = info(Self.disk(of: storage.folder))?["APFSContainerReference"] as? String,
                let key = Self.randomKey()
            else { return .failure(.volume) }
            // Only root may choose the place here, and unmounted it would belong to root: it opens in `/Volumes`.
            let add = ["apfs", "addVolume", container, "APFS", journal.name, "-stdinpassphrase"]
            guard machine.disks(add, key).code == 0, let uuid = info(journal.name)?["VolumeUUID"] as? String,
                UUID(uuidString: uuid) != nil
            else { return .failure(.volume) }
            journal.uuid = uuid
            try Files.saveDurably(journal, journalFile)
            _ = machine.disks(["unmount", uuid], nil)
            guard machine.saveKey(key, uuid) else { return .failure(.key) }
            return try secure(key, uuid)
        } catch {
            HelperRead.log(error)
            return .failure(.volume)
        }
    }

    private static func randomKey() -> String? {
        var bytes = [UInt8](repeating: 0, count: 32)
        return SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes) == errSecSuccess
            ? Data(bytes).base64EncodedString() : nil
    }

    private func info(_ volume: String) -> [String: Any]? {
        let found = machine.disks(["info", "-plist", volume], nil)
        guard found.code == 0 else { return nil }
        do {
            return try PropertyListSerialization.propertyList(from: found.out, format: nil) as? [String: Any]
        } catch {
            HelperRead.log(error)
            return nil
        }
    }

    /// The disk a folder is on: `diskutil` takes no plain folder.
    private static func disk(of folder: URL) -> String {
        var found = statfs()
        guard statfs(folder.path, &found) == 0 else { return "" }
        return withUnsafeBytes(of: &found.f_mntfromname) { String(bytes: $0.prefix { $0 != 0 }, encoding: .utf8) } ?? ""
    }

    private static func size(_ folder: URL) throws -> Int64 {
        try FolderCopy.look(folder).values.reduce(0) { $0 + $1.size }
    }

    // MARK: - At launch, before anything of Life

    /// Ends what a journal started: on the volume, or back on the original with nothing changed. False only when neither
    /// can be had now, and then nothing of Life may run.
    public func finish() -> Bool {
        guard isUnfinished else { return true }
        guard var journal else { return false }
        do {
            if journal.step == .making {
                undo(journal, nil)
                return mayStart
            }
            if journal.step == .ready {
                if let refusal = try copy(&journal) {
                    undo(journal, refusal)
                    return true
                }
            }
            if journal.step == .copied {
                if let refusal = try swap(&journal) {
                    guard putBack() else { return false }
                    undo(journal, refusal)
                    return true
                }
            }
            guard
                case .success = storage.open(
                    key: { machine.key(journal.uuid) }, disks: machine.disks,
                    mounted: { machine.mounted(storage.folder) })
            else { return false }
            machine.resume(journal.jobs)
            Files.remove(journalFile)
            return true
        } catch {
            HelperRead.log(error)
            // Before the swap the original is untouched; after it, the next launch goes on from the journal.
            guard journal.step == .ready else { return false }
            undo(journal, .copy)
            return true
        }
    }

    private func copy(_ journal: inout Journal) throws -> Refusal? {
        guard !machine.isUpdating() else { return .busy }
        // Recorded before they stop: a restart in between must still know them.
        if journal.jobs.isEmpty {
            journal.jobs = machine.loadedJobs()
            try Files.saveDurably(journal, journalFile)
        }
        guard machine.pause(journal.jobs), !machine.isInUse(storage.folder), machine.takeLock() else { return .busy }
        guard patiently({ mount(journal.uuid) }) else { return .mount }
        try FolderCopy.empty(staging)
        // Life's files were never in Spotlight, being in the Library.
        try Data().write(to: staging.appending(path: ".metadata_never_index"))
        let before = try FolderCopy.look(storage.folder)
        try FolderCopy.copy(storage.folder, into: staging)
        let written = try FolderCopy.read(staging)
        guard try FolderCopy.read(storage.folder) == written else { return .copy }
        try copyUpdates()
        guard flush(), !machine.isInUse(storage.folder), try FolderCopy.look(storage.folder) == before
        else { return .changed }
        journal.bytes = before.values.reduce(0) { $0 + $1.size }
        journal.seen = FolderCopy.digest(before)
        journal.step = .copied
        try Files.saveDurably(journal, journalFile)
        return nil
    }

    /// A minute: a conversion is never given up for a disk that is only slow to answer.
    private func patiently(_ isDone: () -> Bool) -> Bool {
        for _ in 0..<20 {
            if isDone() { return true }
            machine.rest()
        }
        return false
    }

    private func mount(_ uuid: String) -> Bool {
        if machine.mounted(staging) == uuid { return true }
        guard let key = machine.key(uuid) else { return false }
        if let place = LifeStorage.mountPoint(uuid, machine.disks) { _ = machine.disks(["unmount", place], nil) }
        let unlock = ["apfs", "unlockVolume", uuid, "-stdinpassphrase", "-mountpoint", staging.path]
        if machine.disks(unlock, key).code != 0 {
            _ = machine.disks(["mount", "-mountPoint", staging.path, uuid], nil)
        }
        return machine.mounted(staging) == uuid
    }

    /// An update's recovery reads these while the volume is locked.
    private func copyUpdates() throws {
        let from = storage.folder.appending(path: "state/host-update")
        let to = storage.control.appending(path: "host-update", directoryHint: .isDirectory)
        Files.remove(to)
        try FileManager.default.createDirectory(
            at: to, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        if access(from.path, F_OK) == 0 { try FolderCopy.copy(from, into: to) }
    }

    /// Everything written so far is on the disk itself.
    private func flush() -> Bool {
        sync()
        for folder in [staging, storage.control] {
            let fd = open(folder.path, O_RDONLY)
            guard fd >= 0 else { return false }
            defer { close(fd) }
            guard fcntl(fd, F_FULLFSYNC) == 0 else { return false }
        }
        return true
    }

    /// Each part looks at what is there, so a launch after a crash does only what is left.
    private func swap(_ journal: inout Journal) throws -> Refusal? {
        guard machine.takeLock() else { return .busy }
        let folder = storage.folder
        if machine.mounted(staging) != nil { _ = machine.disks(["unmount", journal.uuid], nil) }
        // First: from here a launch finds a locked Life, never a fresh one.
        try storage.save(LifeStorage.Volume(uuid: journal.uuid))
        if access(original.path, F_OK) != 0 {
            guard machine.pause(journal.jobs), !machine.isInUse(folder), rename(folder.path, original.path) == 0
            else { return .busy }
        }
        if access(folder.path, F_OK) != 0 {
            guard mkdir(folder.path, 0o700) == 0 else { return .mount }
        }
        // Nothing can make a second, empty Life there while the volume is locked.
        if machine.mounted(folder) == nil {
            guard chflags(folder.path, UInt32(UF_IMMUTABLE)) == 0 else { return .mount }
        }
        // Only now can nothing reach it by its name: what was written since the copy sends Life back to it.
        guard !machine.isInUse(original), try FolderCopy.digest(FolderCopy.look(original)) == journal.seen
        else { return .changed }
        let isOpen = patiently {
            guard
                case .success = storage.open(
                    key: { machine.key(journal.uuid) }, disks: machine.disks, mounted: { machine.mounted(folder) })
            else { return false }
            return true
        }
        guard isOpen else { return .mount }
        try recordOriginal(journal)
        journal.step = .inPlace
        try Files.saveDurably(journal, journalFile)
        return nil
    }

    // MARK: - Back

    /// The original in its place again. Only before Life wrote to the volume.
    private func putBack() -> Bool {
        let folder = storage.folder
        if access(original.path, F_OK) == 0 {
            if machine.mounted(folder) != nil { _ = machine.disks(["unmount", folder.path], nil) }
            guard machine.mounted(folder) == nil else { return false }
            if access(folder.path, F_OK) == 0 {
                // `rmdir` takes only an empty folder.
                guard chflags(folder.path, 0) == 0, rmdir(folder.path) == 0 else { return false }
            }
            guard rename(original.path, folder.path) == 0 else { return false }
        }
        return storage.forget()
    }

    func undo(_ journal: Journal, _ why: Refusal?) {
        if journal.isNewLife == true { clearPlace() }
        let uuid = journal.uuid.isEmpty ? info(journal.name)?["VolumeUUID"] as? String : journal.uuid
        let isGone = uuid.map(delete) ?? true
        // Again: only removing the volume may have freed the folder.
        if journal.isNewLife == true { clearPlace() }
        for name in ["key.sealed", "host-update"] { Files.remove(storage.control.appending(path: name)) }
        rmdir(staging.path)
        machine.resume(journal.jobs)
        if let why {
            refuse(journal.id, why)
        }
        guard isGone else {
            // The next launch tries again: left behind, macOS would ask for its password at every sign-in.
            var journal = journal
            journal.step = .making
            journal.isLeftover = true
            do { try Files.saveDurably(journal, journalFile) } catch { HelperRead.log(error) }
            return
        }
        Files.remove(journalFile)
    }

    private func delete(_ uuid: String) -> Bool {
        machine.forgetKey(uuid)
        for _ in 0..<5 {
            if machine.disks(["apfs", "deleteVolume", uuid], nil).code == 0 { return true }
            _ = machine.disks(["unmount", "force", uuid], nil)
            machine.rest()
        }
        return info(uuid) == nil
    }
}
