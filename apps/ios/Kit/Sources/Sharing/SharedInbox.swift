import Foundation
import UniformTypeIdentifiers

/// What he shared to Life from another app's share sheet, waiting for Life's composer: one folder a share, in the app
/// group. The share extension writes it under a hidden name and renames it once whole, so the app never sees half a
/// share; the app deletes it once its composer holds the items.
nonisolated public struct SharedInbox: Sendable {
    /// A share left half-written this long will never be whole.
    static let abandonedAfter: TimeInterval = 24 * 3600
    private static let wordsFile = "words.txt"

    /// Why an item stayed out.
    public enum Refusal: Error, Equatable, Sendable {
        case folder, full, unreadable

        /// What stopped a copy.
        public init(_ error: any Error) { self = error.isOutOfSpace ? .full : .unreadable }
    }

    /// One share, whole.
    public struct Share: Equatable, Sendable, Identifiable {
        public let id: String
        /// Its files, in the order he shared them, each under its own name.
        public let files: [URL]
        /// Its links and texts.
        public let words: String?
    }

    /// A share being written.
    public struct Draft: Sendable {
        let hidden: URL
        let whole: URL

        /// Copies `file` in as item `index`, never reading it into memory.
        public func add(_ file: URL, at index: Int, named name: String?) throws(Refusal) {
            let values = try? file.resourceValues(forKeys: [.isDirectoryKey])
            guard let values else { throw .unreadable }
            guard values.isDirectory != true else { throw .folder }
            // A folder of its own: two items may have one name.
            let slot = hidden.appending(path: String(index))
            do {
                // Without its parents: an item that arrives after Cancel must not bring the folder back.
                try FileManager.default.createDirectory(at: slot, withIntermediateDirectories: false)
                try FileManager.default.copyItem(
                    at: file, to: slot.appending(path: Self.fileName(name, of: file), directoryHint: .notDirectory))
            } catch {
                // Half a file, or its empty place, is nothing to share.
                try? FileManager.default.removeItem(at: slot)
                throw Refusal(error)
            }
        }

        /// Makes it visible to the app. Without a file or a word there is nothing to show: false.
        public func finish(words: [String]) throws -> Bool {
            let words = words.map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty }
            if !words.isEmpty {
                try Data(words.joined(separator: "\n").utf8).write(to: hidden.appending(path: SharedInbox.wordsFile))
            }
            guard try !FileManager.default.contentsOfDirectory(atPath: hidden.path).isEmpty else {
                discard()
                return false
            }
            try FileManager.default.moveItem(at: hidden, to: whole)
            return true
        }

        public func discard() { try? FileManager.default.removeItem(at: hidden) }

        /// The name the sharing app gives, with the file's own extension when it left it out.
        static func fileName(_ name: String?, of file: URL) -> String {
            let own = file.lastPathComponent
            guard let name = name?.replacing("/", with: "-").trimmingCharacters(in: .whitespacesAndNewlines),
                !name.isEmpty, !name.hasPrefix(".")
            else { return own }
            let ending = file.pathExtension
            return ending.isEmpty || name.lowercased().hasSuffix(".\(ending.lowercased())") ? name : "\(name).\(ending)"
        }
    }

    private let folder: URL

    public init(folder: URL) { self.folder = folder }

    public func begin(now: Date = .now) throws -> Draft {
        // By time first, so the oldest share is taken first.
        let id = "\(Int(now.timeIntervalSince1970 * 1000))-\(UUID().uuidString)"
        let draft = Draft(hidden: folder.appending(path: ".\(id)"), whole: folder.appending(path: id))
        try FileManager.default.createDirectory(at: draft.hidden, withIntermediateDirectories: true)
        // His own files on their way: never in an iCloud backup.
        var (folder, values) = (folder, URLResourceValues())
        values.isExcludedFromBackup = true
        try folder.setResourceValues(values)
        return draft
    }

    /// The whole shares, oldest first.
    public func waiting() -> [Share] {
        names().filter { !$0.hasPrefix(".") }.sorted().map { id in
            let share = folder.appending(path: id)
            let slots = ((try? FileManager.default.contentsOfDirectory(atPath: share.path)) ?? []).compactMap(Int.init)
            let files = slots.sorted().flatMap { slot in
                (try? FileManager.default.contentsOfDirectory(
                    at: share.appending(path: String(slot)), includingPropertiesForKeys: nil)) ?? []
            }
            let words = try? String(contentsOf: share.appending(path: Self.wordsFile), encoding: .utf8)
            return Share(id: id, files: files, words: words)
        }
    }

    public func remove(_ share: Share) { try? FileManager.default.removeItem(at: folder.appending(path: share.id)) }

    /// Removes the shares an extension iOS stopped never finished.
    public func removeAbandoned(now: Date = .now) {
        for name in names() where name.hasPrefix(".") {
            guard let began = name.dropFirst().split(separator: "-").first.flatMap({ Double($0) }),
                now.timeIntervalSince1970 - began / 1000 > Self.abandonedAfter
            else { continue }
            try? FileManager.default.removeItem(at: folder.appending(path: name))
        }
    }

    private func names() -> [String] { (try? FileManager.default.contentsOfDirectory(atPath: folder.path)) ?? [] }
}

/// How one shared item goes to Life, from the types it offers: the first that fits of picture, movie or file, link, text.
/// A Live Photo is its picture, a web page its link.
nonisolated public enum SharedItem: Equatable, Sendable {
    case file(type: String)
    case link
    case text
    case folder

    public init?(types: [String]) {
        let known = types.compactMap { id in UTType(id).map { (id, $0) } }
        func first(_ parent: UTType) -> String? { known.first { $0.1.conforms(to: parent) }?.0 }
        let isOnDisk = known.contains { $0.1.conforms(to: .fileURL) }
        if let picture = first(.image) {
            self = .file(type: picture)
        } else if let movie = first(.movie) {
            self = .file(type: movie)
        } else if first(.folder) != nil {
            self = .folder
        } else if let file = known.first(where: { Self.isFile($0.1, isOnDisk: isOnDisk) })?.0 {
            self = .file(type: file)
        } else if isOnDisk {
            self = .file(type: UTType.item.identifier)
        } else if first(.url) != nil {
            self = .link
        } else if first(.text) != nil {
            self = .text
        } else {
            return nil
        }
    }

    /// Words he selected are text too, and a page's address is data: a file is what lies on disk, or neither of those.
    private static func isFile(_ type: UTType, isOnDisk: Bool) -> Bool {
        guard type.conforms(to: .data), !type.conforms(to: .url) else { return false }
        return isOnDisk || type.conforms(to: .vCard) || type.conforms(to: .calendarEvent) || !type.conforms(to: .text)
    }
}

nonisolated extension Error {
    /// The phone's disk is full.
    public var isOutOfSpace: Bool {
        let error = self as NSError
        return switch (error.domain, error.code) {
        case (NSCocoaErrorDomain, CocoaError.fileWriteOutOfSpace.rawValue), (NSPOSIXErrorDomain, Int(ENOSPC)): true
        default: (error.userInfo[NSUnderlyingErrorKey] as? any Error)?.isOutOfSpace ?? false
        }
    }
}
