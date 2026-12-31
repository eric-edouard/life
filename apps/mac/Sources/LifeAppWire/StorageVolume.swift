import Foundation

/// Identifies the encrypted APFS volume mounted at Life's folder, stored in `volume.json`.
public struct LifeStorageVolume: Codable, Equatable, Sendable {
    public let uuid: String

    public init(uuid: String) {
        self.uuid = uuid
    }
}
