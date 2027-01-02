import Darwin
import Foundation
import LifeAppWire
import Testing
import os

@testable import MacRecovery

/// The whole conversion on made-up folders. The volume is a folder a made-up `diskutil` moves to where it is mounted.
@Suite("Storage conversion")
internal struct StorageConversionTests {
    private let uuid = "5F1C0E1A-0000-4000-8000-000000000002"

    private final class Mac: Sendable {
        struct State: Sendable {
            var key: String?
            var place: URL?
            var exists = false
            var isUnlocked = false
            var paused: [String] = []
            var resumed: [String] = []
            var asked: [[String]] = []
            // What this Mac refuses.
            var updating = false
            var originalMounted = false
            var isApproved = true
            var isInUse = false
            var mountsAtLife = true
            var free: Int64 = 1 << 50
            /// Something that writes to the original once the copy is made.
            var lateWrite: URL?
            var rested = 0
            /// How often the disk is asked before it answers again after a restart.
            var isSlowFor = 0
            var keepsVolumeFor = 0
        }

        let home = FileManager.default.temporaryDirectory.appending(path: "life-conversion-\(UUID().uuidString)")
            .resolvingSymlinksInPath()
        let uuid: String
        private let state = OSAllocatedUnfairLock(initialState: State())

        var key: String? {
            get { state.withLock { $0.key } }
            set { state.withLock { $0.key = newValue } }
        }
        var place: URL? {
            get { state.withLock { $0.place } }
            set { state.withLock { $0.place = newValue } }
        }
        var exists: Bool {
            get { state.withLock { $0.exists } }
            set { state.withLock { $0.exists = newValue } }
        }
        var isUnlocked: Bool {
            get { state.withLock { $0.isUnlocked } }
            set { state.withLock { $0.isUnlocked = newValue } }
        }
        var paused: [String] {
            get { state.withLock { $0.paused } }
            set { state.withLock { $0.paused = newValue } }
        }
        var resumed: [String] {
            get { state.withLock { $0.resumed } }
            set { state.withLock { $0.resumed = newValue } }
        }
        var asked: [[String]] {
            get { state.withLock { $0.asked } }
            set { state.withLock { $0.asked = newValue } }
        }
        var updating: Bool {
            get { state.withLock { $0.updating } }
            set { state.withLock { $0.updating = newValue } }
        }
        var originalMounted: Bool {
            get { state.withLock { $0.originalMounted } }
            set { state.withLock { $0.originalMounted = newValue } }
        }
        var isApproved: Bool {
            get { state.withLock { $0.isApproved } }
            set { state.withLock { $0.isApproved = newValue } }
        }
        var isInUse: Bool {
            get { state.withLock { $0.isInUse } }
            set { state.withLock { $0.isInUse = newValue } }
        }
        var mountsAtLife: Bool {
            get { state.withLock { $0.mountsAtLife } }
            set { state.withLock { $0.mountsAtLife = newValue } }
        }
        var free: Int64 {
            get { state.withLock { $0.free } }
            set { state.withLock { $0.free = newValue } }
        }
        var lateWrite: URL? {
            get { state.withLock { $0.lateWrite } }
            set { state.withLock { $0.lateWrite = newValue } }
        }
        var rested: Int {
            get { state.withLock { $0.rested } }
            set { state.withLock { $0.rested = newValue } }
        }
        var isSlowFor: Int {
            get { state.withLock { $0.isSlowFor } }
            set { state.withLock { $0.isSlowFor = newValue } }
        }

        /// How many more times the volume can't be removed.
        var keepsVolumeFor: Int {
            get { state.withLock { $0.keepsVolumeFor } }
            set { state.withLock { $0.keepsVolumeFor = newValue } }
        }

        init(_ uuid: String) { self.uuid = uuid }

        var folder: URL { home.appending(path: "Life") }
        var control: URL { home.appending(path: "Life Storage") }
        var original: URL { home.appending(path: "Life Before Encryption") }
        /// The volume's content while it is mounted nowhere.
        var content: URL { home.appending(path: "volume") }

        private func move(_ from: URL, _ to: URL) -> Bool {
            lchflags(to.path, 0)
            rmdir(to.path)
            return rename(from.path, to.path) == 0
        }

        func mount(_ at: URL) -> Bool {
            if isSlowFor > 0 {
                isSlowFor -= 1
                return false
            }
            guard isUnlocked, place == nil, access(at.path, F_OK) == 0, at.path != folder.path || mountsAtLife,
                move(content, at)
            else { return false }
            place = at
            return true
        }

        func unmount() {
            guard let from = place, move(from, content) else { return }
            place = nil
            mkdir(from.path, 0o700)
        }

        func disks(_ arguments: [String], _ input: String?) -> (code: Int32, out: Data) {
            asked.append(arguments)
            switch arguments.prefix(2).joined(separator: " ") {
            case "apfs addVolume":
                key = input
                exists = true
                isUnlocked = true
                mkdir(content.path, 0o700)
                // Like the real one: only root may choose the place.
                return (arguments.contains("-mountpoint") ? 1 : 0, Data())
            case "apfs unlockVolume":
                guard exists, !isUnlocked, input == key else { return (1, Data()) }
                isUnlocked = true
                return (mount(URL(filePath: arguments.last ?? "")) ? 0 : 1, Data())
            case "apfs deleteVolume":
                if keepsVolumeFor > 0 {
                    keepsVolumeFor -= 1
                    return (1, Data())
                }
                unmount()
                exists = false
                do { try FileManager.default.removeItem(at: content) } catch { return (1, Data()) }
                return (0, Data())
            default: break
            }
            switch arguments[0] {
            case "unmount": unmount()
            case "mount": return (mount(URL(filePath: arguments[2])) ? 0 : 1, Data())
            case "info":
                // Like the real one, no plain folder.
                guard arguments[2].hasPrefix("/dev/") || exists else { return (1, Data()) }
                let info = [
                    "APFSContainerReference": "disk3", "VolumeUUID": uuid, "MountPoint": place?.path ?? "",
                ]
                do {
                    return (0, try PropertyListSerialization.data(fromPropertyList: info, format: .xml, options: 0))
                } catch { return (1, Data()) }
            default: return (1, Data())
            }
            return (0, Data())
        }

        /// A restart: nothing is mounted or unlocked any more.
        func restart() {
            unmount()
            isUnlocked = false
        }

        var conversion: StorageConversion {
            .init(
                LifeStorage(folder: folder),
                .init(
                    disks: { self.disks($0, $1) }, key: { _ in self.key }, saveKey: { _, _ in true },
                    forgetKey: { _ in self.key = nil }, approve: { _ in self.isApproved },
                    loadedJobs: { ["com.ericedouard.life.voice-server"] },
                    pause: {
                        self.paused = $0
                        return true
                    }, resume: { self.resumed = $0 },
                    isUpdating: { self.updating },
                    isInUse: { folder in
                        if let lateWrite = self.lateWrite, self.place != nil,
                            FileManager.default.fileExists(atPath: folder.appending(path: "archive").path),
                            (try? FileManager.default.contentsOfDirectory(atPath: self.place?.path ?? "").count) ?? 0
                                > 2
                        {
                            try? Data("late".utf8).write(to: lateWrite)
                        }
                        return self.isInUse
                    }, takeLock: { true }, free: { _ in self.free },
                    mounted: { folder in
                        (self.place?.path == folder.path || (self.originalMounted && folder.path == self.original.path))
                            ? self.uuid : nil
                    },
                    rest: { self.rested += 1 }))
        }
    }

    /// A folder with everything a copy tends to lose.
    private func life() throws -> (Mac, [String: FolderCopy.Entry]) {
        let mac = Mac(uuid)
        let files = FileManager.default
        for path in ["archive/deep", "state/host-update", "Life.git/objects"] {
            try files.createDirectory(at: mac.folder.appending(path: path), withIntermediateDirectories: true)
        }
        let archive = mac.folder.appending(path: "archive/archive.sqlite")
        try Data(repeating: 7, count: 3 << 20).write(to: archive)
        #expect(link(archive.path, mac.folder.appending(path: "archive/deep/same").path) == 0)
        try Data("tx".utf8).write(to: mac.folder.appending(path: "state/host-update/serving.json"))
        let object = mac.folder.appending(path: "Life.git/objects/ab")
        try Data("object".utf8).write(to: object)
        #expect(setxattr(object.path, "life.test", "kept", 4, 0, 0) == 0)
        #expect(chmod(object.path, 0o444) == 0)
        try files.setAttributes(
            [.modificationDate: Date(timeIntervalSince1970: 1_700_000_000.25)], ofItemAtPath: object.path)
        #expect(symlink("../gone", mac.folder.appending(path: "archive/dangling").path) == 0)
        #expect(mkfifo(mac.folder.appending(path: "state/pipe").path, 0o600) == 0)
        try Data().write(to: mac.folder.appending(path: "Café à l’été.txt"))
        #expect(chmod(mac.folder.appending(path: "archive/deep").path, 0o500) == 0)
        return (mac, try FolderCopy.read(mac.folder))
    }

    private func prepared() throws -> (Mac, [String: FolderCopy.Entry]) {
        let (mac, before) = try life()
        guard case .success = mac.conversion.prepare(recoveryKey: "recovery") else {
            Issue.record("prepare refused")
            return (mac, before)
        }
        #expect(try FolderCopy.read(mac.folder) == before)
        return (mac, before)
    }

    private func expectConverted(_ mac: Mac, _ before: [String: FolderCopy.Entry]) throws {
        #expect(mac.place?.path == mac.folder.path)
        #expect(try FolderCopy.read(mac.folder) == before)
        #expect(try FolderCopy.read(mac.original) == before)
        #expect(mac.resumed == ["com.ericedouard.life.voice-server"])
        #expect(!mac.conversion.isUnfinished)
        let storage = LifeStorage(folder: mac.folder)
        #expect(storage.volume?.uuid == uuid)
        #expect(storage.key(recoveredWith: "recovery") == mac.key)
        #expect(FileManager.default.fileExists(atPath: storage.updates.appending(path: "serving.json").path))
    }

    @Test("A volume that can't be removed is left to the next launch, and only then called left over")
    internal func leftover() throws {
        for (refusals, isLeft) in [(1, false), (5, true)] {
            let (mac, before) = try life()
            mac.isApproved = false
            mac.keepsVolumeFor = refusals
            guard case .failure(.approval) = mac.conversion.prepare(recoveryKey: "recovery", id: "tap") else {
                Issue.record("not refused")
                return
            }
            #expect(mac.conversion.journal?.isLeftover == (isLeft ? true : nil))
            #expect(mac.conversion.isUnfinished == isLeft)
            #expect(mac.conversion.finish())
            try expectUntouched(mac, before)
        }
    }

    private func expectUntouched(_ mac: Mac, _ before: [String: FolderCopy.Entry]) throws {
        #expect(try FolderCopy.read(mac.folder) == before)
        #expect(!mac.exists)
        #expect(mac.key == nil)
        #expect(!mac.conversion.isUnfinished)
        #expect(!LifeStorage(folder: mac.folder).isEncrypted)
        #expect(access(mac.original.path, F_OK) != 0)
    }

    @Test("conversion-whole: every file, hard link, permission, date and attribute arrives, and the original stays")
    internal func converts() throws {
        let (mac, before) = try prepared()
        #expect(before["archive/deep/same"]?.sameAs == "archive/archive.sqlite")
        #expect(before["state/pipe"] == nil)
        #expect(mac.conversion.finish())
        try expectConverted(mac, before)
        #expect(mac.asked.allSatisfy { !$0.contains(mac.key ?? "") })
        // The next launch has nothing left to do.
        #expect(mac.conversion.finish())
    }

    /// What a power cut can leave, from the first copied file to the last step.
    internal enum Cut: CaseIterable {
        case preparing, copying, copied, recorded, renamed, mountPoint, locked, mounted, inPlace
    }

    @Test("conversion-restart: a restart at any point ends with one whole Life", arguments: Cut.allCases)
    internal func restarts(_ cut: Cut) throws {
        let (mac, before) = try prepared()
        let storage = LifeStorage(folder: mac.folder)
        let file = mac.control.appending(path: "conversion.json")
        var journal = try #require(mac.conversion.journal)
        let staging = mac.control.appending(path: "New")
        if cut == .preparing {
            journal.step = .making
            try Files.saveDurably(journal, file)
            mac.restart()
            #expect(mac.conversion.finish())
            try expectUntouched(mac, before)
            return
        }
        journal.jobs = ["com.ericedouard.life.voice-server"]
        #expect(mac.mount(staging))
        if cut == .copying {
            try Data("half".utf8).write(to: staging.appending(path: "half a file"))
            let locked = staging.appending(path: "locked")
            try Data("half".utf8).write(to: locked)
            #expect(chflags(locked.path, UInt32(UF_IMMUTABLE)) == 0)
            let readOnly = staging.appending(path: "read only")
            try FileManager.default.createDirectory(at: readOnly, withIntermediateDirectories: true)
            let kept = readOnly.appending(path: "kept")
            try Data("half".utf8).write(to: kept)
            let rule = "!#acl 1\ngroup:ABCDEFAB-CDEF-ABCD-EFAB-CDEF0000000C:everyone:12:deny:delete\n"
            let rules = try #require(acl_from_text(rule))
            #expect(acl_set_link_np(kept.path, ACL_TYPE_EXTENDED, rules) == 0)
            acl_free(UnsafeMutableRawPointer(rules))
            #expect(chmod(readOnly.path, 0o500) == 0)
            try Files.saveDurably(journal, file)
        } else {
            try FolderCopy.copy(mac.folder, into: staging)
            try FolderCopy.copy(
                mac.folder.appending(path: "state/host-update"),
                into: {
                    try FileManager.default.createDirectory(at: $0, withIntermediateDirectories: true); return $0
                }(
                    mac.control.appending(path: "host-update")))
            journal.seen = FolderCopy.digest(try FolderCopy.look(mac.folder))
            journal.step = cut == .inPlace ? .inPlace : .copied
            try Files.saveDurably(journal, file)
            mac.unmount()
            let reached = Cut.allCases.firstIndex(of: cut) ?? 0
            func isPast(_ step: Cut) -> Bool { reached >= (Cut.allCases.firstIndex(of: step) ?? 0) }
            if isPast(.recorded) { try storage.save(.init(uuid: uuid)) }
            if isPast(.renamed) { #expect(rename(mac.folder.path, mac.original.path) == 0) }
            if isPast(.mountPoint) { #expect(mkdir(mac.folder.path, 0o700) == 0) }
            if isPast(.locked) { #expect(chflags(mac.folder.path, UInt32(UF_IMMUTABLE)) == 0) }
            if isPast(.mounted) { #expect(mac.mount(mac.folder)) }
        }
        mac.restart()
        mac.isSlowFor = cut == .inPlace ? 0 : 3
        #expect(mac.conversion.finish())
        try expectConverted(mac, before)
    }

    @Test("conversion-written-after-copy: a write between the copy and the swap, a restart included, is never lost")
    internal func writtenAfterCopy() throws {
        let (mac, _) = try prepared()
        var journal = try #require(mac.conversion.journal)
        #expect(mac.mount(mac.control.appending(path: "New")))
        try FolderCopy.copy(mac.folder, into: mac.control.appending(path: "New"))
        journal.seen = FolderCopy.digest(try FolderCopy.look(mac.folder))
        journal.step = .copied
        try Files.saveDurably(journal, mac.control.appending(path: "conversion.json"))
        try Data("late".utf8).write(to: mac.folder.appending(path: "archive/late"))
        mac.restart()
        #expect(mac.conversion.finish())
        #expect(mac.conversion.failure?.why == .changed)
        #expect(try Data(contentsOf: mac.folder.appending(path: "archive/late")) == Data("late".utf8))
        #expect(!mac.exists)
        #expect(!LifeStorage(folder: mac.folder).isEncrypted)
        #expect(access(mac.original.path, F_OK) != 0)
    }

    @Test("conversion-in-use: only Spotlight reading a file, or a program that ended, doesn't count")
    func inUse() {
        let spotlight =
            "/System/Library/Frameworks/CoreServices.framework/Versions/A/Frameworks/Metadata.framework/Versions/A/Support/mdworker_shared"
        let ruby = "/System/Library/Frameworks/Ruby.framework/Versions/2.6/usr/bin/ruby"
        func isInUse(_ access: String, _ program: String?, isGone: Bool = false, own: Int32 = 1) -> Bool {
            let open = "p7\nf3\na\(access)\nn/tmp/made-up/Life/a\nf4\nar\nn/tmp/made-up/Life Storage/b\n"
            return LifeProcesses.isInUse(
                URL(filePath: "/tmp/made-up/Life"), lsof: Data(open.utf8), by: own, path: { _ in program },
                isGone: { _ in isGone })
        }
        #expect(!isInUse("r", spotlight))
        for access in ["w", "u", " "] { #expect(isInUse(access, spotlight)) }
        for program in [ruby, nil] {
            for access in ["r", "w"] { #expect(isInUse(access, program)) }
        }
        #expect(!isInUse("w", ruby, isGone: true))
        #expect(!isInUse("w", ruby, own: 7))
        #expect(LifeProcesses.isInUse(URL(filePath: "/tmp/made-up/Life"), lsof: Data(), by: 1))
    }

    @Test("conversion-own-program: a program installed in Life's folder may run, but not hold anything else there")
    func ownProgram() {
        let folder = URL(filePath: "/tmp/made-up/Life")
        let codex = folder.path + "/codex/bin/codex"
        func isInUse(_ file: String, _ name: String) -> Bool {
            LifeProcesses.isInUse(
                folder, lsof: Data("p7\nf\(file)\na \nn\(name)\n".utf8), by: 1, path: { _ in codex },
                isGone: { _ in false })
        }
        #expect(!isInUse("txt", codex))
        #expect(isInUse("3", codex))
        #expect(isInUse("txt", folder.path + "/archive/archive.sqlite-shm"))
        #expect(isInUse("cwd", folder.path + "/codex"))
    }

    @Test("conversion-leftovers: only what stands in the agents' temporary folder is asked to end")
    func leftovers() {
        let folder = URL(filePath: "/tmp/made-up/Life/state/agent-service/t3/tmp")
        let open = """
            p7
            fcwd
            n\(folder.path)/op
            f0
            n\(folder.path)/op/pid
            p8
            fcwd
            n/
            f3
            n\(folder.path)/note
            p9
            fcwd
            n\(folder.path)-other
            p10
            fcwd
            n\(folder.path)

            """
        #expect(LifeProcesses.standing(in: folder, lsof: Data(open.utf8), by: 10) == [7])
    }

    @Test("conversion-refused: without room, approval or a quiet folder, nothing changed and Life runs as before")
    internal func refusals() throws {
        for (why, refuse) in [
            (.space, { $0.free = 1 << 20 }), (.approval, { $0.isApproved = false }), (.busy, { $0.updating = true }),
        ] as [(StorageConversion.Refusal, (Mac) -> Void)] {
            let (mac, before) = try life()
            refuse(mac)
            let id = UUID().uuidString
            guard case .failure(why) = mac.conversion.prepare(recoveryKey: "recovery", id: id) else {
                Issue.record("\(why) was not refused")
                continue
            }
            #expect(mac.conversion.failure?.id == id)
            #expect(mac.conversion.failure?.why == why)
            if why == .space { #expect((mac.conversion.failure?.missingBytes ?? 0) > 0) }
            try expectUntouched(mac, before)
        }
        for (why, refuse) in [
            (.busy, { $0.isInUse = true }), (.mount, { $0.mountsAtLife = false }),
        ] as [(StorageConversion.Refusal, (Mac) -> Void)] {
            let (mac, before) = try prepared()
            refuse(mac)
            #expect(mac.conversion.finish())
            try expectUntouched(mac, before)
            #expect(mac.conversion.failure?.why == why)
            #expect(mac.resumed == ["com.ericedouard.life.voice-server"])
        }
    }

    @Test("Only the request that failed to relaunch cancels its ready volume")
    internal func relaunchRefused() throws {
        let (mac, before) = try life()
        let id = UUID().uuidString
        try mac.conversion.prepare(recoveryKey: "recovery", id: id).get()
        mac.conversion.cancelReady(UUID().uuidString)
        #expect(mac.conversion.journal?.id == id)
        mac.conversion.cancelReady(id)
        #expect(mac.conversion.failure?.id == id)
        try expectUntouched(mac, before)
    }

    @Test("conversion-late-write: a write while it copies is never lost: it goes back to the original")
    internal func lateWrite() throws {
        let (mac, _) = try prepared()
        mac.lateWrite = mac.folder.appending(path: "archive/late")
        #expect(mac.conversion.finish())
        #expect(mac.conversion.failure?.why == .changed)
        #expect(try Data(contentsOf: mac.folder.appending(path: "archive/late")) == Data("late".utf8))
        #expect(!LifeStorage(folder: mac.folder).isEncrypted)
    }

    @Test("conversion-damaged-journal: one that can't be read never lets Life start on a guess")
    internal func damaged() throws {
        let (mac, before) = try prepared()
        try Data("{".utf8).write(to: mac.control.appending(path: "conversion.json"))
        #expect(!mac.conversion.finish())
        #expect(try FolderCopy.read(mac.folder) == before)
    }

    /// A first launch: nothing but the lock it took.
    private func newLife() throws -> Mac {
        let mac = Mac(uuid)
        try FileManager.default.createDirectory(at: mac.folder, withIntermediateDirectories: true)
        try Data("1".utf8).write(to: mac.folder.appending(path: "app.lock"))
        return mac
    }

    private func expectPlain(_ mac: Mac) throws {
        #expect(!LifeStorage(folder: mac.folder).isEncrypted)
        #expect(!mac.exists && mac.key == nil && mac.place == nil)
        #expect(!mac.conversion.isUnfinished && mac.conversion.mayStart)
        // Life can write there.
        try Data().write(to: mac.folder.appending(path: "written"))
    }

    @Test("new-life-encrypted: a first launch is on the volume before anything is written, with nothing to delete")
    func newLifeIsEncrypted() throws {
        let mac = try newLife()
        #expect(mac.conversion.isNewLife)
        #expect(mac.conversion.encryptNewLife() == nil)
        let storage = LifeStorage(folder: mac.folder)
        #expect(mac.place?.path == mac.folder.path && storage.volume?.uuid == uuid)
        #expect(!mac.conversion.isUnfinished && mac.conversion.mayStart && !mac.conversion.isNewLife)
        #expect(access(mac.original.path, F_OK) != 0)
        #expect(!FileManager.default.fileExists(atPath: mac.control.appending(path: "original.json").path))
        #expect(!FileManager.default.fileExists(atPath: mac.folder.appending(path: "app.lock").path))
        #expect(mac.asked.allSatisfy { !$0.contains(mac.key ?? "") })
        // The next launch has nothing left to do, and opens it.
        #expect(mac.conversion.finish() && mac.place?.path == mac.folder.path)
    }

    @Test("new-life-only: a folder with anything of someone's, a link or one that can't be read is never new")
    func neverNew() throws {
        for change in [
            { try Data().write(to: $0.folder.appending(path: "unknown")) },
            { try FileManager.default.createDirectory(at: $0.original, withIntermediateDirectories: true) },
            { #expect(chmod($0.folder.path, 0) == 0) },
            {
                try FileManager.default.moveItem(at: $0.folder, to: $0.home.appending(path: "elsewhere"))
                #expect(symlink($0.home.appending(path: "elsewhere").path, $0.folder.path) == 0)
            },
            { try FileManager.default.removeItem(at: $0.folder) },
            {
                try FileManager.default.createDirectory(at: $0.control, withIntermediateDirectories: true)
                try Data("{".utf8).write(to: $0.control.appending(path: "volume.json"))
            },
        ] as [(Mac) throws -> Void] {
            let mac = try newLife()
            try change(mac)
            #expect(!mac.conversion.isNewLife)
            #expect(mac.conversion.encryptNewLife() == .changed)
            #expect(mac.asked.isEmpty)
            chmod(mac.folder.path, 0o700)
        }
    }

    @Test("new-life-cut: a launch that ends at any point leaves a folder the next one encrypts", arguments: 0..<6)
    func newLifeCut(_ reached: Int) throws {
        let mac = try newLife()
        let storage = LifeStorage(folder: mac.folder)
        try Files.prepare(mac.control)
        var journal = StorageConversionJournal(
            name: "Life-00000000", uuid: "", step: .making, jobs: [], isNewLife: true)
        let file = mac.control.appending(path: "conversion.json")
        try Files.saveDurably(journal, file)
        if reached > 0 { _ = mac.disks(["apfs", "addVolume", "disk3"], "a key") }
        if reached > 1 {
            journal.uuid = uuid
            try Files.saveDurably(journal, file)
        }
        if reached > 2 { try storage.save(.init(uuid: uuid)) }
        if reached > 3 {
            #expect(unlink(mac.folder.appending(path: "app.lock").path) == 0)
            #expect(chflags(mac.folder.path, UInt32(UF_IMMUTABLE)) == 0)
        }
        if reached > 4 { #expect(mac.mount(mac.folder)) }
        mac.restart()
        #expect(mac.conversion.finish())
        #expect(!storage.isEncrypted && !mac.exists)
        #expect(mac.conversion.isNewLife)
        #expect(mac.conversion.encryptNewLife() == nil)
        #expect(mac.place?.path == mac.folder.path && storage.isEncrypted)
    }

    @Test("new-life-refused: what can't be encrypted starts on a plain folder, and says why")
    func newLifeRefused() throws {
        let mac = try newLife()
        mac.mountsAtLife = false
        #expect(mac.conversion.encryptNewLife() == .mount)
        #expect(mac.conversion.failure?.why == .mount)
        try expectPlain(mac)
    }

    @Test("new-life-leftover: with a volume that can't be removed, Life starts only beside it, never on it")
    func newLifeLeftover() throws {
        let mac = try newLife()
        mac.mountsAtLife = false
        mac.keepsVolumeFor = 5
        #expect(mac.conversion.encryptNewLife() == .mount)
        #expect(mac.conversion.isUnfinished && mac.conversion.mayStart)
        // Life ran meanwhile: the next launch removes the volume and nothing of Life.
        let written = mac.folder.appending(path: "archive")
        try Data("kept".utf8).write(to: written)
        #expect(mac.conversion.finish())
        #expect(try Data(contentsOf: written) == Data("kept".utf8))
        try expectPlain(mac)
        let stuck = try newLife()
        try Files.prepare(stuck.control)
        try Files.saveDurably(
            StorageConversionJournal(name: "Life-0", uuid: uuid, step: .making, jobs: [], isNewLife: true),
            stuck.control.appending(path: "conversion.json"))
        _ = stuck.disks(["apfs", "addVolume", "disk3"], "a key")
        unlink(stuck.folder.appending(path: "app.lock").path)
        #expect(stuck.mount(stuck.folder))
        #expect(!stuck.conversion.mayStart)
    }

    @Test("Only the recorded directory after a new boot and new local backups can go")
    internal func deleting() async throws {
        let (mac, _) = try prepared()
        defer { try? FileManager.default.removeItem(at: mac.home) }
        let move = mac.conversion
        #expect(move.finish())
        let file = mac.control.appending(path: "original.json")
        let saved = try JSONDecoder().decode(StorageConversion.Original.self, from: Data(contentsOf: file))
        let boot = UUID().uuidString
        func remove() -> Int64? { move.deleteOriginal(swappedAt: saved.swappedAt, hasVoice: true, boot: boot) }
        try Data("here".utf8).write(to: mac.folder.appending(path: "host-id"))
        let voice = mac.folder.appending(path: "voice")
        try FileManager.default.createDirectory(at: voice, withIntermediateDirectories: true)
        let backup = mac.folder.appending(path: "state/backup.json")
        let sound = voice.appending(path: "voice-backup.json")
        func verify(_ url: URL, host: String = "here", failed: Bool = false, date: Date = .now) throws {
            var values = [
                "verifiedHostId": host,
                "verifiedAt": date.ISO8601Format(Date.ISO8601FormatStyle(includingFractionalSeconds: true)),
            ]
            if failed { values["verifyError"] = "failed" }
            try JSONEncoder().encode(values).write(to: url)
        }
        try await Task.sleep(for: .milliseconds(5))
        try verify(backup)
        try verify(sound)
        try Data("saved".utf8).write(to: mac.folder.appending(path: "state/backup.key"))
        #expect(move.provenRecoveryKey(now: .now.addingTimeInterval(47 * 3600)) == "saved")
        #expect(move.provenRecoveryKey(now: .now.addingTimeInterval(48 * 3600)) == nil)
        #expect(remove() == nil)
        move.recordOpening(boot: boot)
        let proof = try Data(contentsOf: file)
        let values = try #require(JSONSerialization.jsonObject(with: proof) as? [String: Any])
        for (field, bad) in [("uuid", UUID().uuidString), ("name", "Other"), ("inode", "0"), ("boot", boot)] {
            var changed = values
            changed[field] = bad
            try JSONSerialization.data(withJSONObject: changed).write(to: file)
            #expect(remove() == nil)
        }
        try proof.write(to: file)
        #expect(move.deleteOriginal(swappedAt: saved.swappedAt, hasVoice: true, boot: saved.boot) == nil)
        #expect(move.deleteOriginal(swappedAt: 0, hasVoice: true, boot: boot) == nil)
        for url in [backup, sound] {
            try verify(url, host: "elsewhere")
            #expect(remove() == nil)
            try verify(url, failed: true)
            #expect(remove() == nil)
            try verify(url, date: .distantFuture)
            #expect(remove() == nil)
            try verify(url, date: .distantPast)
            #expect(remove() == nil)
            try verify(url)
        }
        mac.updating = true
        #expect(remove() == nil)
        mac.updating = false
        mac.originalMounted = true
        #expect(remove() == nil)
        mac.originalMounted = false
        mac.place = nil
        #expect(remove() == nil)
        mac.place = mac.folder
        let journal = mac.control.appending(path: "conversion.json")
        try Data().write(to: journal)
        #expect(remove() == nil)
        try FileManager.default.removeItem(at: journal)
        let moved = mac.home.appending(path: "other")
        #expect(rename(mac.original.path, moved.path) == 0)
        #expect(symlink(moved.path, mac.original.path) == 0)
        #expect(remove() == nil)
        #expect(unlink(mac.original.path) == 0)
        #expect(mkdir(mac.original.path, 0o700) == 0)
        #expect(remove() == nil)
        #expect(rmdir(mac.original.path) == 0)
        #expect(rename(moved.path, mac.original.path) == 0)
        #expect(remove() != nil)
        #expect(access(mac.original.path, F_OK) != 0)
        try proof.write(to: file)
        move.recordOpening(boot: boot)
        #expect(!FileManager.default.fileExists(atPath: file.path))
    }
}
