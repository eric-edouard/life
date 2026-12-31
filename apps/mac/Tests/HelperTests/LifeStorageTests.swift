import Foundation
import Testing
import os

@testable import MacRecovery

/// Life's encrypted folder on made-up folders and a made-up `diskutil`: nothing here touches a disk or the Keychain.
@Suite("Life storage")
internal struct LifeStorageTests {
    private let uuid = "5F1C0E1A-0000-4000-8000-000000000001"

    /// A `diskutil` that remembers what it was asked, and a volume that opens with one key.
    private final class Disk: Sendable {
        private struct State: Sendable {
            var place: String?
            var isUnlocked = false
            var asked: [[String]] = []
        }

        private let state = OSAllocatedUnfairLock(initialState: State())
        let key: String

        var place: String? {
            get { state.withLock { $0.place } }
            set { state.withLock { $0.place = newValue } }
        }

        var isUnlocked: Bool {
            get { state.withLock { $0.isUnlocked } }
            set { state.withLock { $0.isUnlocked = newValue } }
        }

        var asked: [[String]] { state.withLock { $0.asked } }

        init(key: String) { self.key = key }

        func run(_ arguments: [String], _ input: String?) -> (code: Int32, out: Data) {
            state.withLock { state in
                state.asked.append(arguments)
                switch arguments[0] {
                case "info":
                    let info = ["MountPoint": state.place ?? ""]
                    // A dictionary of strings always has a plist form.
                    let bytes = try? PropertyListSerialization.data(fromPropertyList: info, format: .xml, options: 0)
                    return (0, bytes ?? Data())
                case "unmount": state.place = nil
                case "mount":
                    guard state.isUnlocked else { return (1, Data()) }
                    state.place = arguments[2]
                default:
                    guard !state.isUnlocked, input == key else { return (1, Data()) }
                    state.isUnlocked = true
                    state.place = arguments[5]
                }
                return (0, Data())
            }
        }
    }

    private func storage(volume: String?) throws -> LifeStorage {
        let home = FileManager.default.temporaryDirectory.appending(path: "life-storage-\(UUID().uuidString)")
        let storage = LifeStorage(folder: home.appending(path: "Life"))
        try FileManager.default.createDirectory(at: storage.control, withIntermediateDirectories: true)
        if let volume {
            try Data(volume.utf8).write(to: storage.control.appending(path: "volume.json"))
        }
        return storage
    }

    private func encrypted() throws -> LifeStorage { try storage(volume: #"{"uuid":"\#(uuid)"}"#) }

    private func open(_ storage: LifeStorage, _ disk: Disk, key: String?) -> LifeStorage.Problem? {
        let opened = storage.open(
            key: { key }, disks: { disk.run($0, $1) },
            mounted: { disk.place == storage.folder.path ? uuid : nil }, tries: 2)
        guard case .failure(let problem) = opened else { return nil }
        return problem
    }

    @Test(
        "storage-plain: an install that was never encrypted opens at once and keeps its lock and updates where they are"
    )
    internal func plain() throws {
        let storage = try storage(volume: nil)
        let disk = Disk(key: "k")
        #expect(storage.isReady)
        #expect(open(storage, disk, key: nil) == nil)
        #expect(disk.asked.isEmpty)
        #expect(storage.lock.path == storage.folder.path + "/app.lock")
        #expect(storage.updates.path == storage.folder.path + "/state/host-update")
    }

    @Test("storage-outside: once encrypted, the lock and an update's recovery stay readable beside the locked folder")
    internal func whatStaysOutside() throws {
        let storage = try encrypted()
        #expect(!storage.isReady)
        #expect(storage.lock.path == storage.folder.path + " Storage/app.lock")
        #expect(storage.updates.path == storage.folder.path + " Storage/host-update")
    }

    @Test(
        "storage-opens: after a restart, unlocked but not mounted, or mounted elsewhere, it ends in the one right place"
    )
    internal func opens() throws {
        let storage = try encrypted()
        for (isUnlocked, place) in [(false, nil), (true, nil), (true, "/Volumes/Life")] as [(Bool, String?)] {
            let disk = Disk(key: "right")
            disk.isUnlocked = isUnlocked
            disk.place = place
            #expect(open(storage, disk, key: "right") == nil)
            #expect(disk.place == storage.folder.path)
            #expect(!disk.asked.joined().contains("right"))
        }
    }

    @Test("storage-closed: a wrong or missing key, or a damaged record, never passes for a fresh or open Life")
    internal func staysClosed() throws {
        let disk = Disk(key: "right")
        #expect(open(try encrypted(), disk, key: "wrong") == .notOpened)
        #expect(open(try encrypted(), disk, key: nil) == .noKey)
        for record in ["", "{}", #"{"uuid":"nonsense"}"#] {
            let storage = try storage(volume: record)
            #expect(storage.isEncrypted)
            #expect(!storage.isReady)
            #expect(open(storage, disk, key: "right") == .unreadable)
        }
    }

    @Test("storage-recovery-key: only the right recovery key gives the volume's key, and a new one replaces the old")
    internal func recovery() throws {
        let storage = try encrypted()
        #expect(storage.key(recoveredWith: "none yet") == nil)
        try storage.seal(key: "volume key", with: "first")
        #expect(storage.key(recoveredWith: "first") == "volume key")
        #expect(storage.key(recoveredWith: "second") == nil)
        let sealed = try Data(contentsOf: storage.control.appending(path: "key.sealed"))
        #expect(sealed.range(of: Data("volume key".utf8)) == nil)
        try storage.seal(key: "volume key", with: "second")
        #expect(storage.key(recoveredWith: "first") == nil)
        #expect(storage.key(recoveredWith: "second") == "volume key")
        #expect(throws: RecoveryError.self) { try storage.seal(key: "volume key", with: "") }
        #expect(storage.key(recoveredWith: "second") == "volume key")
    }
}
