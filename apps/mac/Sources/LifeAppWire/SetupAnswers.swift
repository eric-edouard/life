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

/// `life settings`, the one part setup reads: the sources Life reads now (setup adds to them).
public struct SetupSettings: Decodable, Sendable {
    public let sources: [String]?
}

/// `life voice status` (`voiceStatus`, `host/processes/voice.ts`), the one part setup reads: whether voice has its ElevenLabs key.
/// Not fixture-pinned: the whole answer needs launchd; its `elevenLabsKey` is `hasElevenLabsKeyOf`'s boolean.
public struct VoiceStatus: Decodable, Sendable {
    public let elevenLabsKey: Bool?
}

/// Voice's language mode (its `transcriber` switch, the server-computed mode, `life computer --languages`): all on this
/// Mac, ElevenLabs for the languages this Mac can't hear (`speech` routes those turns only), or ElevenLabs whole.
public enum LanguageMode: String, Decodable, Sendable {
    case local
    case speech
    case scribe
}

/// One act of iMessage automation's live test, and why it failed when it did.
public struct AutomationAct: Decodable, Equatable, Sendable {
    public let act: String
    public let why: String?
    public init(act: String, why: String?) {
        (self.act, self.why) = (act, why)
    }
}

/// `life imessage-automation` (`automationReadOf`, `host/setup/mac-access.ts`): the permissions, the acts proven on this build,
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

    public let pages: [String]
    public let outsidePages: [String]
    public let languages: [Language]
    public let farAnswers: [String]
    public let aiPicks: [AIPick]
    public let addressSuffix: String
    public let automationActs: [Act]

    public func initialLanguage(for code: String?) -> String? {
        (languages.first { $0.code != nil && $0.code == code } ?? languages.first { $0.code == "en" })?.name
    }
}
