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
    public func file(
        _ token: String, named name: String, page: UUID, isolation: isolated (any Actor)? = #isolation,
        read: () async throws -> Data
    ) async throws -> URL {
        let last = (name as NSString).lastPathComponent
        let folder = folder(of: page).appending(
            path: token.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? "file")
        let url = folder.appending(path: [".", "..", ""].contains(last) ? "file" : last)
        if FileManager.default.fileExists(atPath: url.path) { return url }
        let data = try await read()
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        try data.write(to: url, options: [.atomic, Self.protection])
        return url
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
}
