import Foundation

/// The paired computer's backup, as this phone may start it (`GET /backup`, `backup-routes.ts`).
public struct HostBackup: Decodable, Equatable, Sendable {
    /// A cloud folder on the computer that can hold the copy.
    public struct Folder: Decodable, Equatable, Hashable, Sendable {
        /// What its disk has free, in the computer's words.
        public let free: String?
        public let name: String
        public let path: String

        public init(name: String, path: String, free: String? = nil) {
            (self.name, self.path, self.free) = (name, path, free)
        }
    }

    /// None: a backup is set already, or there is nowhere to put it from here.
    public let folders: [Folder]
    /// True while a recovery key is waiting for confirmation on the host or this phone.
    public let isKeyUnsaved: Bool

    private enum CodingKeys: String, CodingKey {
        case folders, isKeyUnsaved
    }

    public init(folders: [Folder], isKeyUnsaved: Bool = false) {
        self.folders = folders
        self.isKeyUnsaved = isKeyUnsaved
    }

    public init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        folders = try container.decode([Folder].self, forKey: .folders)
        isKeyUnsaved = try container.decodeIfPresent(Bool.self, forKey: .isKeyUnsaved) ?? false
    }
}
