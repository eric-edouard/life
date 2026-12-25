import Foundation

/// The files a page shows that need a URL on the phone (Quick Look of a card's file): one folder per page,
/// `<root>/page-files/<page id>/`, under complete file protection, deleted when its page closes (`TabbedPages`' close
/// paths, the only deleter) and all at launch. Never a cache: nothing outlives its page.
public struct PageTempFiles: Sendable {
    public static let shared = PageTempFiles(root: .temporaryDirectory)

    let root: URL

    public init(root: URL) { self.root = root }

    // periphery:ignore:parameters isolation - runs on the caller's isolation
    /// Page `page`'s file `token`: the one there, else `read`'s bytes written once, so a restarted view never reads twice.
    /// A name with no extension ("Photo", as a chat's file without its own name is shown) takes the one its bytes say,
    /// so Quick Look knows what it holds.
    public func file(
        _ token: String, named name: String, page: UUID, isolation: isolated (any Actor)? = #isolation,
        read: () async throws -> Data
    ) async throws -> URL {
        try await file(token, named: name, page: page, isolation: isolation) {
            let bytes = URL.temporaryDirectory.appending(path: UUID().uuidString)
            try await read().write(to: bytes, options: Self.protection)
            return bytes
        }
    }

    // periphery:ignore:parameters isolation - runs on the caller's isolation
    /// The same, from a file `download` leaves on the phone: moved, never read whole.
    public func file(
        _ token: String, named name: String, page: UUID, isolation: isolated (any Actor)? = #isolation,
        download: () async throws -> URL
    ) async throws -> URL {
        let last = (name as NSString).lastPathComponent
        let folder = folder(of: page).appending(
            path: token.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? "file")
        let named = folder.appending(path: [".", "..", ""].contains(last) ? "file" : last)
        let isNamedFully = !named.pathExtension.isEmpty
        if isNamedFully, FileManager.default.fileExists(atPath: named.path) { return named }
        if !isNamedFully, let kept = keptFileName(in: folder) { return folder.appending(path: kept) }
        let downloaded = try await download()
        // Moved below; still there only when that failed.
        defer { try? FileManager.default.removeItem(at: downloaded) }
        let url =
            isNamedFully
            ? named
            : Self.fileExtension(of: try Self.head(of: downloaded)).map { named.appendingPathExtension($0) } ?? named
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        #if os(iOS)
            try FileManager.default.setAttributes(
                [.protectionKey: FileProtectionType.complete], ofItemAtPath: downloaded.path)
        #endif
        if FileManager.default.fileExists(atPath: url.path) { return url }
        try FileManager.default.moveItem(at: downloaded, to: url)
        return url
    }

    private static func head(of file: URL) throws -> Data {
        let handle = try FileHandle(forReadingFrom: file)
        defer { try? handle.close() }
        return try handle.read(upToCount: 64) ?? Data()
    }

    /// The extension a file's first bytes say it has: the photo, video and document kinds chats carry; nil for any other.
    static func fileExtension(of data: Data) -> String? {
        let head = [UInt8](data.prefix(12))
        func starts(_ bytes: [UInt8], at offset: Int = 0) -> Bool {
            head.count >= offset + bytes.count && Array(head[offset..<offset + bytes.count]) == bytes
        }
        if starts([0xFF, 0xD8, 0xFF]) { return "jpg" }
        if starts([0x89, 0x50, 0x4E, 0x47]) { return "png" }
        if starts(Array("GIF8".utf8)) { return "gif" }
        if starts(Array("%PDF".utf8)) { return "pdf" }
        if starts(Array("RIFF".utf8)), starts(Array("WEBP".utf8), at: 8) { return "webp" }
        if starts(Array("ftyp".utf8), at: 4) {
            let brand =
                String(bytes: Array(head.dropFirst(8).prefix(4)), encoding: .utf8) ?? ""
            if ["avif", "avis"].contains(brand) { return "avif" }
            if ["heic", "heix", "hevc", "hevx", "mif1", "msf1"].contains(brand) { return "heic" }
            return brand == "qt  " ? "mov" : "mp4"
        }
        if starts(Array("OggS".utf8)) { return "ogg" }
        if AttachmentKind.looksLikeHTML(data) { return "html" }
        return nil
    }

    /// Deletes page `page`'s files: it closed.
    public func drop(_ page: UUID) { try? FileManager.default.removeItem(at: folder(of: page)) }

    /// Deletes every page's files, and the old `card-files/` folder nothing swept: no page is open at launch.
    public func sweepAtLaunch() {
        for name in ["page-files", "card-files"] { try? FileManager.default.removeItem(at: root.appending(path: name)) }
    }

    /// Complete protection on the phone. A Mac (the Kit's tests) refuses that class to an unsandboxed process (EPERM).
    #if os(iOS)
        private static let protection: Data.WritingOptions = .completeFileProtection
    #else
        private static let protection: Data.WritingOptions = []
    #endif

    private func folder(of page: UUID) -> URL { root.appending(path: "page-files").appending(path: page.uuidString) }

    private func keptFileName(in folder: URL) -> String? {
        do {
            return try FileManager.default.contentsOfDirectory(atPath: folder.path).first { name in
                !name.hasPrefix(".")
            }
        } catch {
            return nil
        }
    }
}
