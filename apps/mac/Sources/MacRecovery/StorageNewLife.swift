import Darwin
import Foundation
import LifeAppWire

/// A new Life is encrypted before its first file: its folder is still empty, so nothing is copied, nothing stops and no
/// second copy needs room. What fails leaves a plain folder, and Life starts there.
extension StorageConversion {
    /// Life's folder is a real one holding nothing but this launch's lock. One that can't be read is never new.
    public var isNewLife: Bool {
        guard !storage.isEncrypted, !isUnfinished, lstatIsAbsent(original) else { return false }
        return contents.map { $0.allSatisfy { $0 == lockName } } == true
    }

    /// False while the folder is still a volume the next launch removes: a Life written there would be lost.
    public var mayStart: Bool {
        guard isUnfinished else { return true }
        guard let journal else { return false }
        return journal.step != .making || machine.mounted(storage.folder) == nil
    }

    private var lockName: String { storage.controlLock.lastPathComponent }

    private func lstatIsAbsent(_ file: URL) -> Bool {
        var found = stat()
        return lstat(file.path, &found) != 0 && errno == ENOENT
    }

    /// Nil when Life's folder is a link, missing or unreadable.
    private var contents: [String]? {
        var found = stat()
        guard lstat(storage.folder.path, &found) == 0, found.st_mode & S_IFMT == S_IFDIR else { return nil }
        do { return try FileManager.default.contentsOfDirectory(atPath: storage.folder.path) } catch {
            HelperRead.log(error)
            return nil
        }
    }

    /// Only for the launch that holds Life's lock. Nil once the folder is encrypted and open.
    @discardableResult public func encryptNewLife() -> Refusal? {
        guard isNewLife else { return .changed }
        var journal = Journal(
            name: "Life-" + UUID().uuidString.prefix(8), uuid: "", step: .making, jobs: [], isNewLife: true)
        do {
            try Files.prepare(storage.control)
            guard machine.takeLock() else { return .busy }
            try Files.saveDurably(journal, journalFile)
            if case .failure(let why) = make(&journal, secure: { _, _ in .success(()) }) {
                undo(journal, why)
                return why
            }
            if let why = try takePlace(journal) {
                undo(journal, why)
                return why
            }
            journal.step = .inPlace
            try Files.saveDurably(journal, journalFile)
        } catch {
            HelperRead.log(error)
            undo(journal, .volume)
            return .volume
        }
        Files.remove(journalFile)
        return nil
    }

    private func takePlace(_ journal: Journal) throws -> Refusal? {
        let folder = storage.folder
        // First: from here another launch waits for the lock beside the folder, never for one in it.
        try storage.save(LifeStorage.Volume(uuid: journal.uuid))
        guard unlink(folder.appending(path: lockName).path) == 0 || errno == ENOENT,
            // Nothing can write under the volume while it is locked.
            chflags(folder.path, UInt32(UF_IMMUTABLE)) == 0
        else { return .mount }
        guard contents?.isEmpty == true else { return .changed }
        for _ in 0..<3 {
            let opened = storage.open(
                key: { machine.key(journal.uuid) }, disks: machine.disks, mounted: { machine.mounted(folder) })
            if case .success = opened {
                // Life's files were never in Spotlight, being in the Library.
                try Data().write(to: folder.appending(path: ".metadata_never_index"))
                return nil
            }
            machine.rest()
        }
        return .mount
    }

    /// Life's folder is an ordinary one again. Nothing of the owner's was ever on the volume.
    func clearPlace() {
        if machine.mounted(storage.folder) != nil { _ = machine.disks(["unmount", storage.folder.path], nil) }
        if machine.mounted(storage.folder) == nil { chflags(storage.folder.path, 0) }
        _ = storage.forget()
    }
}
