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

    public let folders: [Folder]
    public let isKeyUnsaved: Bool
    public let isOn: Bool

    public init(folders: [Folder], isOn: Bool = false, isKeyUnsaved: Bool = false) {
        (self.folders, self.isOn, self.isKeyUnsaved) = (folders, isOn, isKeyUnsaved)
    }
}
