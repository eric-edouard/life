import Foundation
import Security
import Testing

@testable import MacLink

private let key = "made-up-backup-key"

@Test func aBackupKeyGoesToICloudKeychainUnderANameThatNeverTellsIt() throws {
    let items = FakeSavedLoginItems()
    items.password = key
    #expect(BackupKeys(items: items).keep(key, place: "iCloud Drive"))
    let item = try #require(items.added.first)
    #expect(item[kSecAttrSynchronizable as String] as? Bool == true)
    // A key kept on this device only could never reach a new phone.
    #expect(
        item[kSecAttrAccessible as String] as? String == kSecAttrAccessibleAfterFirstUnlock as String)
    #expect(item[kSecValueData as String] as? Data == Data(key.utf8))
    let named = item.filter { $0.key != kSecValueData as String }
    #expect(!named.values.contains { "\($0)".contains(key) })
}

@Test func aKeyThatDoesNotReadBackIsNotKept() {
    let items = FakeSavedLoginItems()
    #expect(!BackupKeys(items: items).keep(key, place: "iCloud Drive"))
    items.password = "another"
    #expect(!BackupKeys(items: items).keep(key, place: "iCloud Drive"))
}

@Test func keysAreListedNewestFirstWithoutReadingThem() {
    let items = FakeSavedLoginItems()
    let row = { (id: String, place: String, at: TimeInterval) -> [String: Any] in
        [
            kSecAttrAccount as String: id, kSecAttrComment as String: place,
            kSecAttrCreationDate as String: Date(timeIntervalSince1970: at),
        ]
    }
    items.rows = [row("a", "OneDrive", 1), row("b", "iCloud Drive", 2)]
    #expect(BackupKeys(items: items).list().map(\.place) == ["iCloud Drive", "OneDrive"])
    #expect(items.reads.isEmpty)
}

@Test func keyIdIsFirstEightSha256BytesAsLowercaseHex() {
    let id = BackupKeys.id(of: key)
    #expect(BackupKeys.isValidID(id))
    #expect(id.count == 16)
    #expect(id == id.lowercased())
    #expect(!id.contains(key))
    #expect(!BackupKeys.isValidID(""))
    #expect(!BackupKeys.isValidID("0123456789abcde"))
    #expect(!BackupKeys.isValidID("0123456789ABCDEF"))
    #expect(!BackupKeys.isValidID("0123456789abcdeg"))
}
