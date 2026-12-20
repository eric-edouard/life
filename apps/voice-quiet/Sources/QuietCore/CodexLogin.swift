import Foundation

extension Summaries {
    // Match core/codex-login.ts. Choosing a login changes no credentials. Check the
    // selected home anew for each launch, even when the binary probe was cached.
    static func selectedHome(in root: URL) throws -> URL {
        if let file = try entry(root.appending(path: "codex-linked")) {
            guard file.st_mode & S_IFMT == S_IFREG, file.st_size == 0 else { throw CocoaError(.fileReadCorruptFile) }
            return root.appending(path: "codex")
        }
        return root.appending(path: "voice-quiet/codex")
    }

    private static func entry(_ path: URL) throws -> stat? {
        var info = stat()
        if lstat(path.path, &info) == 0 { return info }
        if errno == ENOENT { return nil }
        throw CocoaError(.fileReadNoPermission)
    }

    static func checkHome(_ home: URL) throws {
        guard let directory = try entry(home), directory.st_mode & S_IFMT == S_IFDIR,
            try entry(home.appending(path: "AGENTS.md")) == nil,
            try entry(home.appending(path: "AGENTS.override.md")) == nil,
            try entry(home.appending(path: "auth.json")).map({ $0.st_mode & S_IFMT == S_IFREG }) ?? true
        else { throw CocoaError(.fileReadNoPermission) }
    }
}
