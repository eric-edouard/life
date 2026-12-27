/// GET /live-flow. Array order and group place nodes on either side of the host.
public struct LiveFlow: Codable, Sendable {
    public struct Node: Codable, Sendable {
        public enum Health: String, Codable, Sendable {
            case ok, off, connecting, broken, unknown
        }

        public enum Collector: String, Codable, Sendable {
            case primary, satellite
        }

        public let name: String
        public let group: Int
        public let health: Health
        public let arrived: Int
        public let hostOnly: Bool
        public let collectedOn: Collector?
    }

    public struct Satellite: Codable, Sendable {
        public enum Health: String, Codable, Sendable {
            case ok, away, off, broken
        }

        public let name: String
        public let health: Health
    }

    public let sources: [Node]
    public let computer: Node
    public let satellite: Satellite?
    public let life: [Node]
}
