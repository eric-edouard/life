import Darwin
import Foundation
import LifeAppWire

extension StorageConversion {
    struct Original: Codable {
        let uuid: String
        let name: String
        let inode: String
        let bytes: Int64
        let swappedAt: Int64
        let boot: String
        var opened: String?
        var device: Int32?
    }

    private var receipt: URL { storage.control.appending(path: "original.json") }

    public static var boot: String? {
        var bytes = [CChar](repeating: 0, count: 64)
        var size = bytes.count
        guard sysctlbyname("kern.bootsessionuuid", &bytes, &size, nil, 0) == 0 else { return nil }
        guard let value = String(bytes: bytes.prefix { $0 != 0 }.map { UInt8(bitPattern: $0) }, encoding: .utf8) else {
            return nil
        }
        return UUID(uuidString: value)?.uuidString
    }

    private var inode: String? {
        var item = stat()
        var parent = stat()
        guard lstat(original.path, &item) == 0, item.st_mode & S_IFMT == S_IFDIR,
            lstat(original.deletingLastPathComponent().path, &parent) == 0, parent.st_dev == item.st_dev,
            machine.mounted(original) == nil
        else { return nil }
        return String(item.st_ino)
    }

    func recordOriginal(_ journal: Journal) throws {
        guard let inode, let boot = Self.boot else { throw Refusal.changed }
        try Files.saveDurably(
            Original(
                uuid: journal.uuid, name: original.lastPathComponent, inode: inode,
                bytes: try journal.bytes ?? FolderCopy.look(original).values.reduce(0) { $0 + $1.size },
                swappedAt: Files.now, boot: boot), receipt)
    }

    /// Only a Keychain unlock at launch proves that this boot needed no help.
    public func recordOpening(boot: String? = Self.boot) {
        guard let boot, var saved = Files.read(Original.self, receipt), boot != saved.boot,
            saved.uuid == storage.volume?.uuid, machine.mounted(storage.folder) == saved.uuid
        else { return }
        var mounted = stat()
        guard lstat(storage.folder.path, &mounted) == 0 else { return }
        saved.device = mounted.st_dev
        saved.opened = boot
        do { try Files.saveDurably(saved, receipt) } catch { HelperRead.log(error) }
    }

    private func checked(_ path: String, after swap: Int64) -> Bool {
        struct Backup: Decodable {
            let verifiedAt: String?
            let verifiedHostId: String?
            let verifyError: String?
            let error: String?
        }
        guard let host = Self.text(storage.folder.appending(path: "host-id")),
            let status = Files.read(Backup.self, storage.folder.appending(path: path)),
            status.verifiedHostId == host, status.verifyError == nil, status.error == nil,
            let at = status.verifiedAt.flatMap(Self.date), at <= Date.now
        else { return false }
        return Int64(at.timeIntervalSince1970 * 1000) > swap
    }

    public func deleteOriginal(swappedAt: Int64, hasVoice: Bool, boot: String? = Self.boot) -> Int64? {
        let before = machine.free(storage.control)
        guard let saved = Files.read(Original.self, receipt), saved.swappedAt == swappedAt,
            let boot, saved.opened == boot, saved.boot != boot,
            saved.uuid == storage.volume?.uuid, machine.mounted(storage.folder) == saved.uuid,
            checked("state/backup.json", after: swappedAt),
            !hasVoice || checked("voice/voice-backup.json", after: swappedAt),
            !isUnfinished, !machine.isUpdating(), saved.name == original.lastPathComponent, saved.inode == inode
        else { return nil }
        do { try FolderCopy.removeTree(original, original: true) } catch { return nil }
        Files.remove(receipt)
        return max(0, machine.free(storage.control) - before)
    }
}
