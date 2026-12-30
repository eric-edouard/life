import Foundation

// The helper's answers setup reads, each pinned by a fixture the server's tests write (`LifeAppWireTests`).

/// `life backup check` (`isBackupReady`, `host/backups/backup.ts`): the backup's key reads and its repository opens with it.
public struct BackupCheck: Decodable, Sendable {
    public let ready: Bool
}

/// A cloud folder the helper offers a copy in (`life backup folders`), named as he knows it, with what its volume has
/// free when it can be read.
public struct CloudFolder: Decodable, Identifiable, Sendable {
    public let name: String
    public let path: String
    public let free: String?

    public var id: String { path }
}

/// `life settings setup-report status` (`createSetupReporter().mac(["status"])`, `host/setup/setup-reporting.ts`).
public enum SetupReportStatus: String, Decodable, Sendable {
    case off, on, paired
}

/// `life settings`, the parts setup reads: the sources Life reads now and the configured engine.
public struct SetupSettings: Decodable, Sendable {
    /// Configured AI engine (`claude`, `codex`, `openrouter`), when set.
    public let engine: String?
    /// Whether the owner explicitly deferred AI setup (`init --engine later`).
    public let aiDeferred: Bool?
    /// Enabled source names.
    public let sources: [String]?
    public let host: Host?
    /// Where the encrypted copy goes, once a backup is set.
    public let backup: Backup?
    public let screen: Screen?
    public let photos: Photos?
    public let pastCalendar: PastCalendar?
    public let todoList: TodoList?
    public let openAtLogin: Bool?

    public struct Photos: Decodable, Sendable {
        /// Where Photos are collected (`"local"` or `"satellite"`).
        public let source: String?
    }

    public struct PastCalendar: Decodable, Sendable {
        /// Google account when using Google Calendar; nil when using Apple Calendar via EventKit.
        public let account: String?
    }

    public struct TodoList: Decodable, Sendable {
        /// To-do backend (`"reminders"`, `"google"`, etc.).
        public let backend: String?
    }

    public struct Screen: Decodable, Sendable {
        /// Remember the screen, once he answered.
        public let remembersWords: Bool?
        /// Where screen words are collected (`"local"` or `"satellite"`).
        public let source: String?
    }

    public struct Backup: Decodable, Sendable {
        /// None when he chose to go without a backup he never set up.
        public let repository: String?
    }

    public struct Host: Decodable, Sendable {
        /// Unlock from iPhone, as his phone set it.
        public let unlockFromPhone: Bool?
        /// His computer's screen on his phone: off unless true.
        public let screenOnPhone: Bool?
    }
}

/// `life voice status` (`voiceStatus`, `host/processes/voice.ts`), the one part setup reads: whether an OpenRouter key is configured.
/// Not fixture-pinned: the whole answer needs launchd; its `openRouterKey` is `readOpenRouterKey() != undefined`.
public struct VoiceStatus: Decodable, Sendable {
    public let openRouterKey: Bool?
}

/// Voice's language mode (its `transcriber` switch, the server-computed mode, `life computer --languages`): all on this
/// Mac (`local`), local six languages plus Microsoft MAI via OpenRouter on Azure for other languages (`hybrid`), or
/// whole recordings via MAI for cloud-only computers (`mai`).
public enum LanguageMode: String, Decodable, Sendable {
    case local
    case hybrid
    case mai
}

/// One act of iMessage automation's live test, and why it failed when it did.
public struct AutomationAct: Decodable, Equatable, Sendable {
    public let act: String
    public let why: String?
    public init(act: String, why: String?) {
        (self.act, self.why) = (act, why)
    }
}

/// `life imessage-automation` (`automationReadOf`, `host/platform/mac-access.ts`): the permissions, the acts proven on this build,
/// and whether a proof of another build waits on a new check.
public struct AutomationRead: Decodable, Sendable {
    public let acts: [String]
    public let isStale: Bool
    public let accessibility: String
    public let automation: String
}

/// `life imessage-automation check` (`automationCheckAnswerOf`): the permission asked, or each act's proof.
public struct AutomationOutcome: Decodable, Sendable {
    public let accessibility: String?
    public let automation: String?
    public let proof: [AutomationAct]?
}

/// The one setup catalog (`SETUP_CATALOG`, `core/mac-step-catalog.ts`), in `life app`'s answer: setup's pages in order and
/// those a Mac step opens, the languages offered, "How far back"'s answers, the AI's picks, the web address's suffix and
/// the acts iMessage automation's test proves.
public struct SetupCatalog: Codable, Equatable, Sendable {
    public struct Language: Codable, Equatable, Sendable {
        public let name: String
        /// What a Mac reports for it (`Locale`); none for Other.
        public let code: String?
    }

    /// One of step 3's answers (`init --engine`'s name as `id`): where his words go, and what each costs.
    public struct AIPick: Codable, Equatable, Sendable {
        public let id: String
        public let name: String
        public let line: String
        public let fig: String
        public let figSmall: String?
    }

    public struct Act: Codable, Equatable, Sendable {
        public let id: String
        public let words: String
    }

    /// Stage titles for moving Life between computers (`MOVE_STAGES`), in order.
    public struct MoveStages: Codable, Equatable, Sendable {
        public let leave: [String]
        public let arrive: [String]

        public init(leave: [String], arrive: [String]) {
            self.leave = leave
            self.arrive = arrive
        }
    }

    public let firstRunPages: [String]
    public let outsidePages: [String]
    public let languages: [Language]
    public let farAnswers: [String]
    public let aiPicks: [AIPick]
    public let addressSuffix: String
    public let automationActs: [Act]
    /// The voice step's words; none from a made-up catalog.
    public let teachVoice: TeachVoiceWords?
    /// The Messaging step's words; none from a made-up catalog.
    public let messaging: MessagingWords?
    /// Move Life stage titles; none from an older server or made-up catalog.
    public let moveStages: MoveStages?

    public func initialLanguage(for code: String?) -> String? {
        (languages.first { $0.code != nil && $0.code == code } ?? languages.first { $0.code == "en" })?.name
    }
}

/// A compatible memory model. Only its ID goes back to Codex when selected.
public struct CodexMemoryModel: Decodable, Identifiable, Sendable, Equatable {
    public let id: String
    public let name: String
}

/// One agent account on the embedded T3 (`life agent-service providers`, `t3-provider-setup.ts`'s `ProviderRow`): T3's
/// words for it and what T3 says can be done with it now. Life names no provider: what it can do is T3's.
public struct AgentAccount: Decodable, Identifiable, Sendable, Equatable {
    /// One exact model T3 offers on an eligible account that may be chosen as backup.
    public struct BackupModel: Decodable, Identifiable, Sendable, Equatable {
        public let id: String
        public let name: String
        public let isDefault: Bool?

        public init(id: String, name: String, isDefault: Bool? = nil) {
            self.id = id
            self.name = name
            self.isDefault = isDefault
        }
    }

    /// Verified usage window currently blocking this account, reported by T3 (`readT3Usage`).
    public struct UsageLimit: Decodable, Sendable, Equatable {
        public let kind: String
        public let resetsAt: String
        public let windowDurationMins: Int?

        public init(kind: String, resetsAt: String, windowDurationMins: Int? = nil) {
            self.kind = kind
            self.resetsAt = resetsAt
            self.windowDurationMins = windowDurationMins
        }
    }

    public let instanceId: String
    public let label: String
    public let enabled: Bool
    public let ready: Bool
    public let signedIn: Bool
    public let account: String?
    public let note: String?
    public let limit: UsageLimit?
    public let backupModel: String?
    public let backupModels: [BackupModel]?
    /// T3 can add another account of this one's provider, with its own sign-in.
    public let canAddAccount: Bool
    public let canInstall: Bool
    /// An account added beside its provider's own: T3 can remove it.
    public let canRemove: Bool
    public let canSignIn: Bool
    public let canSignOut: Bool
    public let canUpdate: Bool

    public var id: String { instanceId }
}

/// One ask of `life agent-service providers`, sent on stdin: an `op`, the account it is about, and a sign-in's own
/// words (`flowId`, `interactionId`, typed `values`, the pasted `callback`). Unset fields are left out of the JSON.
public struct ProvidersAsk: Encodable, Sendable, Equatable {
    public let op: String
    public var instanceId: String?
    public var model: String?
    public var confirmed: Bool?
    public var flowId: String?
    public var interactionId: String?
    public var values: [String: String]?
    public var callback: String?

    public init(
        _ op: String, instanceId: String? = nil, model: String? = nil, confirmed: Bool? = nil,
        flowId: String? = nil, interactionId: String? = nil,
        values: [String: String]? = nil, callback: String? = nil
    ) {
        self.op = op
        self.instanceId = instanceId
        self.model = model
        self.confirmed = confirmed
        self.flowId = flowId
        self.interactionId = interactionId
        self.values = values
        self.callback = callback
    }
}

/// A sign-in T3 runs (`SignInStep`): the page to open, the code to enter there, what he pastes or types back.
public struct AgentSignIn: Decodable, Sendable, Equatable {
    public struct Field: Decodable, Sendable, Equatable {
        public let name: String
        public let label: String
        public let secret: Bool
    }

    public let phase: String
    public let flowId: String?
    public let interactionId: String?
    public let message: String?
    public let url: String?
    public let userCode: String?
    /// `url` or `code`: what he pastes back from his browser.
    public let pasteBack: String?
    public let fields: [Field]?
    public let terminal: Bool?
}

/// The current mode and hardware reported by `settings never-sleep status`.
public struct MacPowerStatus: Decodable, Sendable {
    public let isHeld: Bool?
    public let hasBattery: Bool?
    public let isPluggedInOnly: Bool
    public let isGranted: Bool
    public let isWanted: Bool
}

/// Whether the helper applied the requested sleep mode.
public struct NeverSleepGranted: Decodable, Sendable { public let granted: Bool }

/// `life archive whatsapp-history status|start` (`whatsappHistory`, `sources/whatsapp/whatsapp-history.ts`).
public struct WhatsAppHistory: Decodable, Equatable, Sendable {
    public enum Phase: String, Decodable, Equatable, Sendable {
        case ready, copying, access, missing, unverified, disconnected, failed, done
    }

    public let phase: Phase
    public let added: Int
}
