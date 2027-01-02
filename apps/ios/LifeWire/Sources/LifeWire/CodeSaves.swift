import Foundation

/// Only opaque record IDs and sealed bytes cross the owner-app boundary.
public struct CodeSaves: Codable, Sendable, Equatable {
    public struct Record: Codable, Equatable, Sendable {
        public let id: String
        public let sealed: Data
        public init(id: String, sealed: Data) { (self.id, self.sealed) = (id, sealed) }
    }

    public struct Change: Codable, Equatable, Sendable {
        public let vault: String
        public let save: Record?
        public let remove: String?
        public let create: Bool?
        public let unlessCommitted: Bool?
        public init(vault: String, save: Record?, remove: String?, unlessCommitted: Bool? = nil, create: Bool? = nil) {
            self.create = create
            self.unlessCommitted = unlessCommitted
            (self.vault, self.save, self.remove) = (vault, save, remove)
        }
    }

    public let vault: String
    public var records: [Record]
    public var deleted: [String]
    public init(vault: String, records: [Record], deleted: [String]) {
        (self.vault, self.records, self.deleted) = (vault, records, deleted)
    }
}
