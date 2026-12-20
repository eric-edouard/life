import Foundation

/// A step handed off from the phone ("Show on my computer") to Life's menu bar (`GET /status/handoffs`,
/// `memory/asks/computer-handoff.ts`). Life opens nothing on its own; clicking the step in Life's menu bar
/// opens its window or runs its check.
public struct ComputerHandoff: Decodable, Equatable, Identifiable, Sendable {
    public struct Step: Decodable, Equatable, Sendable {
        public let check: String
        public let status: String
        public let text: String

        public init(check: String, status: String, text: String) {
            self.check = check
            self.status = status
            self.text = text
        }
    }

    public enum Action: Decodable, Equatable, Sendable {
        case access(check: String, status: String)
        case messagesAutomation
        case setupPage(page: String)
        case nothingToOpen

        private enum CodingKeys: String, CodingKey {
            case kind, check, status, page
        }

        public init(from decoder: any Decoder) throws {
            let container = try decoder.container(keyedBy: CodingKeys.self)
            switch try container.decode(String.self, forKey: .kind) {
            case "access":
                self = .access(
                    check: try container.decode(String.self, forKey: .check),
                    status: try container.decode(String.self, forKey: .status)
                )
            case "messages-automation":
                self = .messagesAutomation
            case "setup-page":
                self = .setupPage(page: try container.decode(String.self, forKey: .page))
            default:
                self = .nothingToOpen
            }
        }
    }

    public let id: String
    public let title: String
    public let detail: String?
    public let action: Action
    public let steps: [Step]?
    public let requestedAt: String
    public let acknowledgedAt: String?

    public init(
        id: String,
        title: String,
        detail: String? = nil,
        action: Action,
        steps: [Step]? = nil,
        requestedAt: String,
        acknowledgedAt: String? = nil
    ) {
        self.id = id
        self.title = title
        self.detail = detail
        self.action = action
        self.steps = steps
        self.requestedAt = requestedAt
        self.acknowledgedAt = acknowledgedAt
    }
}

/// Reply of `GET /status/handoffs` on `LOCAL_PORT`.
public struct ComputerHandoffsReply: Decodable, Equatable, Sendable {
    public let handoffs: [ComputerHandoff]
    public let version: String

    public init(handoffs: [ComputerHandoff], version: String) {
        self.handoffs = handoffs
        self.version = version
    }
}
