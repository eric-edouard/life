import Foundation
import Testing
import UniformTypeIdentifiers
@testable import Sharing

private let noon = Date(timeIntervalSince1970: 1_797_940_800)

private struct Desk {
    let folder = FileManager.default.temporaryDirectory.appending(path: "share-\(UUID().uuidString)")
    var inbox: SharedInbox { SharedInbox(folder: folder.appending(path: "inbox")) }

    init() throws { try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true) }

    func file(_ name: String, bytes: Int = 4) throws -> URL {
        let url = folder.appending(path: name)
        try Data(count: bytes).write(to: url)
        return url
    }
}

@Test func aShareIsSeenOnlyOnceItIsWholeAndOnlyUntilItIsTaken() throws {
    let desk = try Desk()
    let draft = try desk.inbox.begin(now: noon)
    try draft.add(desk.file("plan.pdf"), at: 0, named: nil)
    #expect(desk.inbox.waiting().isEmpty)
    #expect(try draft.finish(words: [" https://a.test ", ""]))
    let share = try #require(desk.inbox.waiting().first)
    #expect(share.files.map(\.lastPathComponent) == ["plan.pdf"])
    #expect(share.words == "https://a.test")
    desk.inbox.remove(share)
    #expect(desk.inbox.waiting().isEmpty)
}

@Test func twoSharesInARowBothWaitTheOldestFirst() throws {
    let desk = try Desk()
    for (offset, words) in [(5.0, "second"), (0.0, "first")] {
        #expect(try desk.inbox.begin(now: noon.addingTimeInterval(offset)).finish(words: [words]))
    }
    #expect(desk.inbox.waiting().compactMap(\.words) == ["first", "second"])
}

@Test func itemsKeepTheirOrderAndMayShareAName() throws {
    let desk = try Desk()
    let draft = try desk.inbox.begin(now: noon)
    let photo = try desk.file("image.heic")
    for (index, name) in ["Beach", "Beach", "a/b", ".hidden", nil].enumerated() {
        try draft.add(photo, at: index, named: name)
    }
    #expect(try draft.finish(words: []))
    #expect(
        desk.inbox.waiting().first?.files.map(\.lastPathComponent)
            == ["Beach.heic", "Beach.heic", "a-b.heic", "image.heic", "image.heic"])
}

@Test func whatLifeCannotTakeIsRefusedUncopied() throws {
    let desk = try Desk()
    let draft = try desk.inbox.begin(now: noon)
    #expect(throws: SharedInbox.Refusal.folder) { try draft.add(desk.folder, at: 1, named: nil) }
    let missing = desk.folder.appending(path: "gone.pdf")
    #expect(throws: SharedInbox.Refusal.unreadable) { try draft.add(missing, at: 2, named: nil) }
    let locked = try desk.file("locked.pdf")
    try FileManager.default.setAttributes([.posixPermissions: 0], ofItemAtPath: locked.path)
    #expect(throws: SharedInbox.Refusal.unreadable) { try draft.add(locked, at: 3, named: nil) }
    #expect(try !draft.finish(words: []))
    #expect(desk.inbox.waiting().isEmpty)
}

@Test func aFullPhoneIsSaidAsOne() {
    let noSpace = NSError(domain: NSPOSIXErrorDomain, code: Int(ENOSPC))
    let wrapped = NSError(domain: NSCocoaErrorDomain, code: 512, userInfo: [NSUnderlyingErrorKey: noSpace])
    for error in [CocoaError(.fileWriteOutOfSpace) as any Error, noSpace, wrapped] {
        #expect(SharedInbox.Refusal(error) == .full)
    }
    #expect(SharedInbox.Refusal(CocoaError(.fileReadNoPermission)) == .unreadable)
}

@Test func manyItemsKeepTheirOrder() throws {
    let desk = try Desk()
    let draft = try desk.inbox.begin(now: noon)
    let photo = try desk.file("image.heic")
    for index in 0..<120 { try draft.add(photo, at: index, named: "\(index)") }
    #expect(try draft.finish(words: []))
    #expect(desk.inbox.waiting().first?.files.map(\.lastPathComponent) == (0..<120).map { "\($0).heic" })
}

@Test func onlyAShareLeftHalfWrittenForADayIsRemoved() throws {
    let desk = try Desk()
    let draft = try desk.inbox.begin(now: noon)
    desk.inbox.removeAbandoned(now: noon.addingTimeInterval(3600))
    #expect(FileManager.default.fileExists(atPath: draft.hidden.path))
    desk.inbox.removeAbandoned(now: noon.addingTimeInterval(25 * 3600))
    #expect(!FileManager.default.fileExists(atPath: draft.hidden.path))
}

@Test(arguments: [
    (
        ["com.apple.live-photo", "public.heic", "com.apple.quicktime-movie"],
        SharedItem.file(type: "public.heic")
    ),
    (["com.apple.quicktime-movie"], .file(type: "com.apple.quicktime-movie")),
    (["com.adobe.pdf", "public.file-url"], .file(type: "com.adobe.pdf")),
    (["public.plain-text", "public.file-url"], .file(type: "public.plain-text")),
    (["public.file-url"], .file(type: "public.item")),
    (["public.vcard"], .file(type: "public.vcard")),
    (["public.url", "public.plain-text"], .link),
    (["public.utf8-plain-text"], .text),
    (["public.folder", "public.file-url"], .folder),
])
func eachItemGoesAsTheFirstOfItsTypesThatFits(types: [String], item: SharedItem) {
    #expect(SharedItem(types: types) == item)
}

@Test func anItemThatArrivesAfterCancelLeavesNothingBehind() throws {
    let desk = try Desk()
    let draft = try desk.inbox.begin(now: noon)
    draft.discard()
    #expect(throws: SharedInbox.Refusal.unreadable) {
        try draft.add(desk.file("late.pdf"), at: 0, named: nil)
    }
    #expect(try FileManager.default.contentsOfDirectory(atPath: desk.folder.appending(path: "inbox").path).isEmpty)
}

@Test func whatWaitsStaysOutOfBackups() throws {
    let desk = try Desk()
    _ = try desk.inbox.begin(now: noon)
    let folder = URL(filePath: desk.folder.appending(path: "inbox").path)
    #expect(try folder.resourceValues(forKeys: [.isExcludedFromBackupKey]).isExcludedFromBackup == true)
}
