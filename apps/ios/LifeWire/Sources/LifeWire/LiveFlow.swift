import Wire

/// GET /live-flow. Array order and group place nodes on either side of the host.
public struct LiveFlow: Codable, Sendable {
    public struct Node: Codable, Sendable {
        public enum Health: String, Codable, UnknownTolerant, Sendable {
            case ok, off, connecting, broken, unknown
        }

        public enum Collector: String, Codable, Sendable {
            case primary, satellite
        }

        public let id: String
        public let name: String
        public let icon: String
        public let line: String
        public let status: String
        public let group: Int
        public let health: Health
        public let arrived: Int
        public let hostOnly: Bool
        public let collectedOn: Collector?
        public let hostComputer: SettingsView.HostComputer?
    }

    public struct Satellite: Codable, Sendable {
        public enum Health: String, Codable, UnknownTolerant, Sendable {
            case ok, away, off, broken, unknown
        }

        public let name: String
        public let health: Health
        public let line: String?
        public let status: String?
        public let state: String?
        public let hostComputer: SettingsView.HostComputer?
    }

    public let sources: [Node]
    public let computer: Node
    public let satellite: Satellite?
    public let life: [Node]
}
