import Foundation
import Wire

// The facts Settings' pictures are drawn from, beside its settings: how much Life does by itself, each AI account's plan
// usage, yesterday's notifications and what OpenRouter costs. A value Life doesn't know is absent, never 0.

/// How much Life does without being asked, `read_settings`' `automation` (`wire/settings/automation-level.ts`): four
/// settings under one name. Changed by `SettingChangeRequest.automation(_:confirmed:)`.
public struct Automation: Decodable, Sendable, Equatable {
    /// `custom`: his four settings match no level.
    public enum Level: String, UnknownTolerant, Sendable {
        case wait, ask, small, custom
        case unknown
    }

    public struct Choice: Decodable, Sendable, Equatable, Identifiable {
        public let id: Level
        public let label: String
        /// Choosing it now asks "Are you sure?" first.
        public let needsConfirm: Bool
        /// What it sets, by setting key.
        public let parts: [String: Bool]
    }

    public let level: Level
    public let levels: [Choice]
    /// No to-do app: `autoAdd` counts for no level until he adds one.
    public let needsTodoApp: Bool
}

/// `change_setting`'s answer to an automation level: its own row, then each setting that moved.
public struct AutomationChange: ParsedRead, Equatable {
    private struct Row: Decodable {
        let key: String
        let value: SettingValue
        let undo: SettingValue?
        let note: String?
    }

    /// The level that stands now.
    public let level: Automation.Level
    /// What Undo sends back as it came (`SettingChangeRequest.undoAutomation`); nil when nothing moved.
    public let undo: SettingValue?
    /// What an Undo could not put back, in Life's words, to show him; nil when it put back everything.
    public let note: String?

    public static func parsed(_ text: String) throws -> Self {
        let rows = try JSONDecoder.wire.decode([Row].self, from: Data(text.utf8))
        guard let row = rows.first(where: { $0.key == SettingChangeRequest.automationLevel }) else {
            throw DecodingError.dataCorrupted(.init(codingPath: [], debugDescription: "no automation level"))
        }
        return Self(level: row.value.text.flatMap(Automation.Level.init) ?? .unknown, undo: row.undo, note: row.note)
    }
}

extension SettingChangeRequest {
    static let automationLevel = "automationLevel"

    public static func automation(_ level: Automation.Level, confirmed: Bool) -> Self {
        Self(key: automationLevel, value: .string(level.rawValue), confirmed: confirmed)
    }

    /// His tap on Undo: Life puts back exactly what the change it came from replaced.
    public static func undoAutomation(_ undo: SettingValue) -> Self {
        Self(key: automationLevel, value: .record(["undo": undo]), confirmed: false)
    }
}

/// One AI account's plan usage as T3 last read it, a row of `AIAccountsOverview.accounts`. Two accounts of one provider
/// are two rows, told apart by `instanceId` alone.
public struct AccountPlanUsage: Decodable, Sendable, Equatable, Identifiable {
    /// Why T3 has no fresh reading: the plan has none, or the last read failed.
    public enum Unavailable: String, UnknownTolerant, Sendable {
        case unsupported, probeFailed
        case unknown
    }

    public struct Window: Decodable, Sendable, Equatable, Identifiable {
        public enum Kind: String, UnknownTolerant, Sendable {
            case session, weekly, monthly, other
            case unknown
        }

        public let id: String
        public let kind: Kind
        public let label: String
        public let modelIds: [String]?
        public let resetsAt: Date?
        /// Nil once its reset has passed: unknown until T3 reads it again.
        public let usedPercent: Double?
        public let windowDurationMins: Int?
    }

    /// Resets saved on the plan, used only on his Mac or PC.
    public struct SavedResets: Decodable, Sendable, Equatable {
        public struct Option: Decodable, Sendable, Equatable, Identifiable {
            public var id: String { creditId }
            public let count: Int
            public let creditId: String
            public let description: String
            public let expiresAt: Date?
            public let label: String
        }

        public let count: Int
        public let nextCreditId: String?
        public let nextExpiresAt: Date?
        public let options: [Option]?
    }

    public var id: String { instanceId }
    public let instanceId: String
    public let driver: String
    public let label: String
    public let checkedAt: Date
    public let windows: [Window]
    public let savedResets: SavedResets?
    /// T3 may not read this account's plan until he allows it on his Mac or PC.
    public let needsUsageAccess: Bool?
    public let unavailable: Unavailable?
}

/// What Life asked or told him yesterday, `read_settings`' `yesterday`: only on a read of the `notifications` section.
public struct YesterdayNotifications: Decodable, Sendable, Equatable {
    public struct Notification: Decodable, Sendable, Equatable, Identifiable {
        /// `silent`: Life has it and no push will come; `held`: no push yet at the day's end, and one may still come.
        public enum Result: String, UnknownTolerant, Sendable {
            case pushed, silent, held
            case unknown
        }

        /// The same card at another interruption level, by the gate's own rule over what Life stored.
        public struct AtLevel: Decodable, Sendable, Equatable {
            /// As `Notification.Result`; `earlier`: its push would have gone before that day.
            public enum Result: String, UnknownTolerant, Sendable {
                case pushed, silent, held, earlier
                case unknown
            }

            public let result: Result
            /// True for a likely result, not a sure one: what would have followed isn't known. Say "About".
            public let isAbout: Bool?
        }

        /// By `preferences.minInterruptImpact`'s values.
        public struct AtLevels: Decodable, Sendable, Equatable {
            public let asked: AtLevel
            public let high: AtLevel
            public let medium: AtLevel
        }

        public let id: String
        public let at: Date
        public let title: String
        public let result: Result
        /// Nil when what is stored doesn't explain what happened: show no other level's result for it.
        public let atLevels: AtLevels?
        public let heldUntil: Date?
        /// The instructions that decided (`InstructionsView`'s ids), each nil when none did or Life didn't note it.
        public let heldBy: [String]?
        public let letThroughBy: [String]?
        public let silencedBy: [String]?
    }

    /// His local day, `YYYY-MM-DD`.
    public let day: String
    public let notifications: [Notification]
}

/// The part of `read_model_spending` the AI usage page draws.
public struct ModelSpending: Decodable, Sendable, Equatable, ParsedRead {
    public struct Amount: Decodable, Sendable, Equatable {
        public let amount: Double
        public let currency: String

        public init(amount: Double, currency: String) { (self.amount, self.currency) = (amount, currency) }
    }

    /// Nil when nothing of his runs on OpenRouter.
    public struct OpenRouter: Decodable, Sendable, Equatable {
        public struct Agents: Decodable, Sendable, Equatable {
            /// At list price, not what was charged: never added to dollars charged.
            public let estimatedListPriceCost: Amount
            public let meteredUsageCost: Amount?
            public let hasCompleteCostData: Bool
            public let tokens: Int
        }

        public struct MemoryAndVoice: Decodable, Sendable, Equatable {
            public let meteredUsageCost: Amount
            /// The current month's end at its closed days' pace; nil in its first days and for a past month.
            public let monthEnd: Amount?
            public let hasCompleteCostData: Bool
        }

        public let agents: Agents
        public let creditLeft: Amount?
        public let totalMonthly: Amount?
        public let memoryAndVoice: MemoryAndVoice
    }

    /// One kind of work: `night` and `daytime` build the memory, `agents` are Ask Life and the others.
    public struct Kind: Decodable, Sendable, Equatable {
        public let kind: String
        /// Nil when none were counted.
        public let tokens: Int?
    }

    public struct Day: Decodable, Sendable, Equatable {
        /// His local day, `YYYY-MM-DD`.
        public let day: String
        public let meteredUsageCost: Amount
    }

    public let openRouter: OpenRouter?
    public var byKind: [Kind]?
    /// Each day held, and `month`, their sum: dollars charged, what the spending limit counts.
    public var days: [Day]?
    public var month: Amount?
}

/// One of his areas or projects by name, `read_settings`' `agentScopes` (his phone alone).
public struct AgentScopeName: Decodable, Sendable, Equatable, Identifiable {
    /// As `agentService.scopes` keys it: `area:home`, `project:kitchen`.
    public let id: String
    public let name: String
    /// The area a project is in, by its id here.
    public var area: String?
}
