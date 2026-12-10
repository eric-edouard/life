import Foundation

/// The setup state decoded from `imessage-automation` and its `check` command.
public enum AutomationCheck: Equatable, Sendable {
    public struct Act: Decodable, Equatable, Sendable {
        public let act: String
        public let why: String?
        public init(act: String, why: String?) {
            (self.act, self.why) = (act, why)
        }
    }
    case unread
    case proven([String], isStale: Bool)
    case permissions(accessibility: String, automation: String)
    case checking
    case askedAccessibility
    case askedAutomation
    case checked([Act])
    case failed(String)

    public static func statusName(_ status: String) -> String {
        switch status {
        case "done": "On"
        case "refused": "Off"
        default: "Not set"
        }
    }

    public static func read(_ data: Data) throws -> Self {
        struct Read: Decodable {
            let acts: [String]
            let isStale: Bool
            let accessibility: String
            let automation: String
        }
        let read = try JSONDecoder().decode(Read.self, from: data)
        return read.accessibility == "done" && read.automation == "done"
            ? .proven(read.acts, isStale: read.isStale)
            : .permissions(accessibility: read.accessibility, automation: read.automation)
    }

    public static func outcome(_ data: Data) throws -> Self {
        struct Outcome: Decodable {
            let accessibility: String?
            let automation: String?
            let proof: [Act]?
        }
        let outcome = try JSONDecoder().decode(Outcome.self, from: data)
        if let proof = outcome.proof { return .checked(proof) }
        if outcome.automation == "asked" { return .askedAutomation }
        if outcome.accessibility == "asked" { return .askedAccessibility }
        throw DecodingError.dataCorrupted(.init(codingPath: [], debugDescription: "No Messages check outcome"))
    }
}
