@testable import LifeNavigation
import Foundation
import Testing

/// Regression case `chat-files-temp-deleted`: a page's file is read once, survives a tab switch, and is gone once its
/// page closes, by every close path (a chat page's video sticker and a chat file opened over it included); launch sweeps every page's files and the old card files.
@MainActor @Test func aPagesFileLivesExactlyAsLongAsItsPage() async throws {
    let root = URL.temporaryDirectory.appending(path: "page-temp-files-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: root) }
    let files = PageTempFiles(root: root)
    let pages = TabbedPages<FakePage> { files.drop($0) }
    var reads = 0
    let read = { () async throws -> Data in
        reads += 1
        return Data("a made-up file".utf8)
    }
    let exists = { (url: URL) in FileManager.default.fileExists(atPath: url.path) }

    // Asked twice for one page, read once.
    pages.open(.file)
    let first = try await files.file("card_1/0", named: "../plan.pdf", page: pages.shown[0].id, read: read)
    #expect(try await files.file("card_1/0", named: "../plan.pdf", page: pages.shown[0].id, read: read) == first)
    #expect(reads == 1)
    #expect(first.lastPathComponent == "plan.pdf")
    #expect(first.path.hasPrefix(root.appending(path: "page-files").path))

    // A tab switch keeps it.
    pages.selectedTab = .messaging
    pages.selectedTab = .life
    #expect(exists(first))

    // Each close path deletes its page's file.
    let closes: [(TabbedPages<FakePage>) -> Void] = [
        { $0.lifePath = [] }, { $0.closeOverlays() }, { $0.closeAll(in: .life) }, { $0.closeAll() },
        { $0.replace(with: .file) },
    ]
    for close in closes {
        pages.closeAll()
        pages.open(.file)
        let url = try await files.file("t", named: "x.mov", page: pages.shown[0].id, read: read)
        #expect(exists(url))
        close(pages)
        #expect(!exists(url))
    }

    // On Messaging: a chat page's video sticker, and a chat file opened full page over it. Closing the file keeps the
    // sticker; every close of the chat page deletes both.
    let messagingCloses: [(TabbedPages<FakePage>) -> Void] = [
        { $0.messagingPath = [] }, { $0.closeOverlays() }, { $0.closeAll(in: .messaging) }, { $0.closeAll() },
    ]
    for close in messagingCloses {
        pages.closeAll()
        pages.open(.chat)
        let sticker = try await files.file("s", named: "sticker.mp4", page: pages.messagingPath[0].id, read: read)
        pages.open(.file)
        let file = try await files.file("f", named: "photo.jpg", page: pages.messagingPath[1].id, read: read)
        pages.messagingPath.removeLast()
        #expect(!exists(file))
        #expect(exists(sticker))
        pages.open(.file)
        let again = try await files.file("f", named: "photo.jpg", page: pages.messagingPath[1].id, read: read)
        close(pages)
        #expect(!exists(sticker))
        #expect(!exists(again))
    }

    // Launch sweeps both folders.
    pages.open(.file)
    _ = try await files.file("t", named: "x", page: pages.shown[0].id, read: read)
    let cardFiles = root.appending(path: "card-files/old")
    try FileManager.default.createDirectory(at: cardFiles, withIntermediateDirectories: true)
    files.sweepAtLaunch()
    #expect(!exists(root.appending(path: "page-files")))
    #expect(!exists(root.appending(path: "card-files")))
}

/// Regression case `chat-file-named-by-kind`: a chat's photo shown as "Photo" (no name of its own) is kept with the
/// extension its bytes say, so Quick Look knows it, read once.
@MainActor @Test func aFileNamedByItsKindTakesTheExtensionItsBytesSay() async throws {
    let root = URL.temporaryDirectory.appending(path: "page-temp-files-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: root) }
    let files = PageTempFiles(root: root)
    var reads = 0
    let jpeg = Data([0xFF, 0xD8, 0xFF, 0xE0, 0, 0x10]) + Data("JFIF".utf8)
    let page = UUID()
    let read = { () async throws -> Data in
        reads += 1
        return jpeg
    }
    let photo = try await files.file("tok", named: "Photo", page: page, read: read)
    #expect(photo.lastPathComponent == "Photo.jpg")
    #expect(try await files.file("tok", named: "Photo", page: page, read: read) == photo)
    #expect(reads == 1)
    let video = Data([0, 0, 0, 0x18]) + Data("ftypqt  ".utf8)
    #expect(PageTempFiles.fileExtension(of: video) == "mov")
    #expect(PageTempFiles.fileExtension(of: Data("%PDF-1.7".utf8)) == "pdf")
    #expect(PageTempFiles.fileExtension(of: Data("plain words".utf8)) == nil)
}

/// A download is moved into its page's folder, never read whole, and named by its first bytes.
@Test func aDownloadedFileIsMovedAndNamedByItsFirstBytes() async throws {
    let root = URL.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: root) }
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    let download = root.appending(path: "download")
    try Data("%PDF-1.7 words".utf8).write(to: download)
    let file = try await PageTempFiles(root: root).file("dec_1/0", named: "Quote", page: UUID(), download: { download })
    #expect(file.lastPathComponent == "Quote.pdf")
    #expect(try Data(contentsOf: file) == Data("%PDF-1.7 words".utf8))
    #expect(!FileManager.default.fileExists(atPath: download.path))
}
