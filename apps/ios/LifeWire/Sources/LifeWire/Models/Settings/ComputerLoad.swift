import Foundation
import Wire

/// His computer's processor, memory and disk as Life worked them out (`read_system_resource_samples`, `computer`). A
/// part Life has no current reading of is nil, never 0.
public struct ComputerLoad: Decodable, Sendable, Equatable, ParsedRead, NamesParties {
    public enum Level: String, UnknownTolerant, Sendable { case fine, orange, red, unknown }

    public struct Part: Decodable, Sendable, Equatable {
        public var level: Level
        /// Used, never free.
        public var percent: Int
        /// The disk's alone.
        public var freeGb: Int?

        public init(level: Level, percent: Int, freeGb: Int? = nil) {
            (self.level, self.percent, self.freeGb) = (level, percent, freeGb)
        }
    }

    public struct AskAction: Identifiable, Equatable, Sendable {
        public let id: String
        public let title: String
        public let prompt: String

        public init(id: String, title: String, prompt: String) {
            (self.id, self.title, self.prompt) = (id, title, prompt)
        }
    }

    public enum Kind: String, CaseIterable, Sendable {
        case cpu, memory, disk

        public var name: String {
            switch self {
            case .cpu: "CPU"
            case .memory: "Memory"
            case .disk: "Disk"
            }
        }

        /// Under the name, so colour never says it alone; the disk always says the space free.
        public func words(_ part: Part?) -> String {
            guard let part else { return "Unknown" }
            switch self {
            case .cpu: return part.level == .red ? "Overloaded" : part.level == .orange ? "Working hard" : "Fine"
            case .memory: return part.level == .red ? "Almost full" : part.level == .orange ? "Getting full" : "Fine"
            case .disk: return part.freeGb.map { "\($0) GB free" } ?? "Unknown"
            }
        }

        /// Explicit Ask Life actions for orange/red memory and disk only; never CPU, never direct cleanup.
        public func askActions(for part: Part?) -> [AskAction] {
            guard let part, part.level == .orange || part.level == .red else { return [] }
            switch self {
            case .cpu:
                return []
            case .memory:
                return [
                    AskAction(
                        id: "memory.usage",
                        title: "What’s using the most memory?",
                        prompt: "What’s using the most memory on my computer right now?"
                    ),
                    AskAction(
                        id: "memory.free",
                        title: "Help me free up memory",
                        prompt:
                            "Help me free up memory on my computer. Show me options first and don’t close or delete anything without my approval."
                    ),
                ]
            case .disk:
                return [
                    AskAction(
                        id: "disk.usage",
                        title: "What’s using the most disk space?",
                        prompt: "What’s using the most disk space on my computer right now?"
                    ),
                    AskAction(
                        id: "disk.free",
                        title: "Help me free up disk space",
                        prompt:
                            "Help me free up disk space on my computer. Show me options first and don’t delete or move anything without my approval."
                    ),
                ]
            }
        }

        /// What VoiceOver says of the part, as one.
        public func spoken(_ part: Part?) -> String {
            guard let part else { return "\(name), unknown" }
            return "\(name), \(part.percent)% used, \(words(part).lowercased())"
        }
    }

    public var cpu: Part?
    public var memory: Part?
    public var disk: Part?

    public var parties: [Party] { [] }

    public init(cpu: Part? = nil, memory: Part? = nil, disk: Part? = nil) {
        (self.cpu, self.memory, self.disk) = (cpu, memory, disk)
    }

    public subscript(kind: Kind) -> Part? {
        switch kind {
        case .cpu: cpu
        case .memory: memory
        case .disk: disk
        }
    }

    public static func parsed(_ text: String) throws -> Self {
        struct Answer: Decodable { var computer: ComputerLoad }
        return try JSONDecoder.wire.decode(Answer.self, from: Data(text.utf8)).computer
    }
}
