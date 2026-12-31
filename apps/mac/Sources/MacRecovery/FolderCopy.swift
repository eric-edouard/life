import CryptoKit
import Darwin
import Foundation
import os

/// A whole folder copied to another volume and compared byte for byte. `ditto` waits for good on a named pipe, and
/// `cp` splits hard links, so each entry goes through `copyfile` here.
enum FolderCopy {
    struct Failed: Error, Equatable {
        let path: String
        let code: Int32
    }

    struct Entry: Equatable, Sendable {
        let kind: UInt16
        let mode: UInt16
        let flags: UInt32
        let size: Int64
        /// Microseconds: what `copyfile` keeps.
        let modified: Int64
        let link: String
        let attributes: [String: Data]
        /// The first path of the same file, when it has several.
        var sameAs = ""
        var digest = Data()
    }

    /// Whether a folder changed between two looks: any write moves a change time or a file's number.
    struct Look: Equatable, Sendable {
        let file: UInt64
        let size: Int64
        let seconds: Int
        let nanoseconds: Int
    }

    /// What macOS keeps at the top of a volume, never Life's.
    private static let macOSOwn: Set<String> = [
        ".DocumentRevisions-V100", ".Spotlight-V100", ".TemporaryItems", ".Trashes", ".apdisk", ".fseventsd",
        ".metadata_never_index",
    ]
    /// Written by macOS on every file it sees made, so it always differs.
    private static let macOSAttributes: Set<String> = ["com.apple.provenance"]
    private static let compressed = UInt32(UF_COMPRESSED)

    /// Every folder, file and link under `root`, folders before what is in them. Pipes and sockets carry nothing and are
    /// left out. A folder on another disk inside is refused: it is not Life's to move.
    private static func walk(
        _ root: URL, skipSystemFolders: Bool = true,
        _ each: (_ path: String, _ found: stat, _ isLeaving: Bool) throws -> Void
    ) throws {
        guard let top = strdup(root.path) else { throw Failed(path: "", code: ENOMEM) }
        defer { free(top) }
        var names: [UnsafeMutablePointer<CChar>?] = [top, nil]
        guard let tree = fts_open(&names, FTS_PHYSICAL | FTS_NOCHDIR, nil) else {
            throw Failed(path: "", code: errno)
        }
        defer { fts_close(tree) }
        var disk: dev_t?
        errno = 0
        while let entry = fts_read(tree) {
            let path = String(String(cString: entry.pointee.fts_path).dropFirst(root.path.count + 1))
            let info = Int32(entry.pointee.fts_info)
            guard ![FTS_DNR, FTS_ERR, FTS_NS, FTS_DC].contains(info) else {
                // macOS's own folders at the top of a volume can't be read.
                if skipSystemFolders && macOSOwn.contains(path) { continue }
                throw Failed(path: path, code: entry.pointee.fts_errno)
            }
            let found = entry.pointee.fts_statp.pointee
            if path.isEmpty { disk = found.st_dev }
            guard found.st_dev == disk else { throw Failed(path: path, code: EXDEV) }
            if skipSystemFolders && macOSOwn.contains(path) {
                fts_set(tree, entry, FTS_SKIP)
                continue
            }
            if [S_IFDIR, S_IFREG, S_IFLNK].contains(found.st_mode & S_IFMT) {
                try each(path, found, info == FTS_DP)
            }
            errno = 0
        }
        guard errno == 0 else { throw Failed(path: "", code: errno) }
    }

    private static func place(_ path: String, in root: URL) -> String {
        path.isEmpty ? root.path : root.path + "/" + path
    }

    static func copy(_ source: URL, into target: URL) throws {
        var made: [UInt64: String] = [:]
        try walk(source) { path, found, isLeaving in
            let from = place(path, in: source)
            let to = place(path, in: target)
            func check(_ code: Int32) throws { if code != 0 { throw Failed(path: path, code: errno) } }
            switch found.st_mode & S_IFMT {
            case S_IFDIR:
                if path.isEmpty {
                    if isLeaving { try check(chmod(to, found.st_mode & 0o7777)) }
                } else if isLeaving {
                    // Last: writing inside moves its time, and it may be read-only.
                    try check(copyfile(from, to, nil, copyfile_flags_t(COPYFILE_METADATA | COPYFILE_NOFOLLOW)))
                } else {
                    try check(mkdir(to, 0o700))
                }
            case S_IFREG where found.st_nlink > 1 && made[found.st_ino] != nil:
                try check(link(place(made[found.st_ino] ?? "", in: target), to))
            default:
                try check(
                    copyfile(
                        from, to, nil,
                        copyfile_flags_t(COPYFILE_ALL | COPYFILE_NOFOLLOW | COPYFILE_EXCL | COPYFILE_DATA_SPARSE)))
                made[found.st_ino] = path
            }
        }
    }

    /// Empties a volume a copy was cut short on.
    static func empty(_ root: URL) throws {
        for name in try FileManager.default.contentsOfDirectory(atPath: root.path) where !macOSOwn.contains(name) {
            try removeTree(root.appending(path: name))
        }
    }

    static func removeTree(_ entry: URL, original: Bool = false) throws {
        try walk(entry, skipSystemFolders: !original) { path, found, isLeaving in
            guard !isLeaving else { return }
            // Unlink shared files without changing permissions on their other names.
            if original && found.st_mode & S_IFMT != S_IFDIR && found.st_nlink > 1 { return }
            // The copy keeps locks, read-only folders and "deny delete" rules, and each would stop its removal.
            let full = place(path, in: entry)
            if found.st_flags != 0 { _ = lchflags(full, 0) }
            if let none = acl_init(1) {
                _ = acl_set_link_np(full, ACL_TYPE_EXTENDED, none)
                acl_free(UnsafeMutableRawPointer(none))
            }
            if found.st_mode & S_IFMT == S_IFDIR { _ = chmod(full, 0o700) }
        }
        try FileManager.default.removeItem(at: entry)
    }

    static func look(_ root: URL) throws -> [String: Look] {
        var seen: [String: Look] = [:]
        try walk(root) { path, found, isLeaving in
            guard !isLeaving else { return }
            seen[path] = Look(
                file: found.st_ino, size: found.st_size, seconds: found.st_ctimespec.tv_sec,
                nanoseconds: found.st_ctimespec.tv_nsec)
        }
        return seen
    }

    /// One value for a whole look. The top folder is left out: a rename moves its own change time.
    static func digest(_ look: [String: Look]) -> String {
        var sha = SHA256()
        for (path, seen) in look.sorted(by: { $0.key < $1.key }) where !path.isEmpty {
            sha.update(data: Data("\(path)\0\(seen.file) \(seen.size) \(seen.seconds) \(seen.nanoseconds)\0".utf8))
        }
        return Data(sha.finalize()).base64EncodedString()
    }

    /// Every entry with its content's hash, read from the disk and not from memory.
    static func read(_ root: URL) throws -> [String: Entry] {
        var paths: [String] = []
        var entries: [Entry] = []
        var numbers: [UInt64] = []
        var first: [UInt64: String] = [:]
        try walk(root) { path, found, isLeaving in
            guard !isLeaving, !path.isEmpty else { return }
            let kind = found.st_mode & S_IFMT
            // The walk's order differs between two disks, so the smallest path names a file that has several.
            if kind == S_IFREG, found.st_nlink > 1 { first[found.st_ino] = min(first[found.st_ino] ?? path, path) }
            let full = place(path, in: root)
            paths.append(path)
            numbers.append(found.st_ino)
            entries.append(
                Entry(
                    kind: kind, mode: kind == S_IFLNK ? 0 : found.st_mode & 0o7777,
                    flags: found.st_flags & ~compressed, size: kind == S_IFDIR ? 0 : found.st_size,
                    modified: kind == S_IFLNK
                        ? 0 : Int64(found.st_mtimespec.tv_sec) * 1_000_000 + Int64(found.st_mtimespec.tv_nsec / 1000),
                    link: kind == S_IFLNK ? try FileManager.default.destinationOfSymbolicLink(atPath: full) : "",
                    attributes: kind == S_IFLNK ? [:] : attributes(full)))
        }
        let digests = try hashes(paths, entries, in: root)
        var answer: [String: Entry] = [:]
        for (index, path) in paths.enumerated() {
            entries[index].sameAs = first[numbers[index]] ?? ""
            entries[index].digest = digests[index]
            answer[path] = entries[index]
        }
        return answer
    }

    private static func attributes(_ path: String) -> [String: Data] {
        let size = listxattr(path, nil, 0, XATTR_NOFOLLOW)
        guard size > 0 else { return [:] }
        var names = [UInt8](repeating: 0, count: size)
        guard listxattr(path, &names, size, XATTR_NOFOLLOW) == size else { return [:] }
        var found: [String: Data] = [:]
        for bytes in names.split(separator: 0) {
            guard let name = String(bytes: bytes, encoding: .utf8), !macOSAttributes.contains(name) else { continue }
            let length = getxattr(path, name, nil, 0, 0, XATTR_NOFOLLOW)
            var value = Data(count: max(length, 0))
            let read = value.withUnsafeMutableBytes {
                getxattr(path, name, $0.baseAddress, $0.count, 0, XATTR_NOFOLLOW)
            }
            found[name] = read == length ? value : Data("unread".utf8)
        }
        return found
    }

    private static func hashes(_ paths: [String], _ entries: [Entry], in root: URL) throws -> [Data] {
        let results = OSAllocatedUnfairLock(
            initialState: Result<[Data], any Error>.success(Array(repeating: Data(), count: paths.count)))
        DispatchQueue.concurrentPerform(iterations: paths.count) { index in
            let isGoing = results.withLock { if case .success = $0 { true } else { false } }
            guard entries[index].kind == S_IFREG, isGoing else { return }
            do {
                let digest = try hash(place(paths[index], in: root))
                results.withLock { all in
                    // Taken out first, so that saving one never copies them all.
                    guard case .success(var digests) = all else { return }
                    all = .success([])
                    digests[index] = digest
                    all = .success(digests)
                }
            } catch { results.withLock { $0 = .failure(error) } }
        }
        return try results.withLock { try $0.get() }
    }

    private static func hash(_ path: String) throws -> Data {
        let fd = open(path, O_RDONLY | O_NOFOLLOW)
        guard fd >= 0 else { throw Failed(path: path, code: errno) }
        defer { close(fd) }
        _ = fcntl(fd, F_NOCACHE, 1)
        var sha = SHA256()
        var bytes = [UInt8](repeating: 0, count: 1 << 20)
        while true {
            let count = Darwin.read(fd, &bytes, bytes.count)
            guard count >= 0 else { throw Failed(path: path, code: errno) }
            if count == 0 { return Data(sha.finalize()) }
            bytes.withUnsafeBytes { sha.update(bufferPointer: UnsafeRawBufferPointer(rebasing: $0[..<count])) }
        }
    }
}
