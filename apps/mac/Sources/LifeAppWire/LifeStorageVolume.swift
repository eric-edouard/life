/// The encrypted volume mounted at Life's folder, recorded in `control/volume.json` beside it.
public struct LifeStorageVolume: Codable, Equatable, Sendable {
    public let uuid: String
    public init(uuid: String) { self.uuid = uuid }
}
