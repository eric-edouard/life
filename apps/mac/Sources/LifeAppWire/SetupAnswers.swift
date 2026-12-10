import Foundation

// The helper's answers setup reads, each pinned by a fixture the server's tests write (`LifeAppWireTests`).

/// `life backup check` (`isBackupReady`, `host/backup.ts`): the backup's key reads and its repository opens with it.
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

/// `life voice status` (`voiceStatus`, `host/voice.ts`), the one part setup reads: whether voice has its ElevenLabs key.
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

/// `life imessage-automation` (`automationReadOf`, `host/mac-access.ts`): the permissions, the acts proven on this build,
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

    /// What setup draws before the helper's first answer (a window opened from a link at launch, or a helper that
    /// doesn't answer): the server's catalog, kept equal to it by `LifeAppWireTests`.
    public static let builtIn = SetupCatalog(
        pages: ["computer", "you", "ai", "langs", "sources", "messaging", "far", "backup", "phone", "address"],
        outsidePages: ["address", "ai", "backup", "langs", "messaging", "phone", "sources"],
        languages: [
            .init(name: "English", code: "en"), .init(name: "French", code: "fr"), .init(name: "German", code: "de"),
            .init(name: "Spanish", code: "es"), .init(name: "Thai", code: "th"), .init(name: "Italian", code: "it"),
            .init(name: "Portuguese", code: "pt"), .init(name: "Other", code: nil),
        ],
        farAnswers: ["Read 3 months", "Read the last year", "Read everything"],
        aiPicks: [
            .init(
                id: "claude", name: "Claude",
                line: "Your words go to Anthropic. Uses your Claude Pro or Max plan; usually the best answers.",
                fig: "in your plan", figSmall: nil),
            .init(
                id: "openrouter", name: "DeepSeek",
                line: "Your words go to OpenRouter, then to DeepSeek V4.1 Flash, only at providers that keep nothing.",
                fig: "$5–20", figSmall: "a month, by use"),
            .init(
                id: "both", name: "Both",
                line: "Your memory on DeepSeek, Life's agents on Claude. Your words go to both.", fig: "",
                figSmall: nil),
        ],
        addressSuffix: ".hostedbyme.app",
        automationActs: [
            .init(id: "reaction", words: "React"), .init(id: "reply", words: "Reply"), .init(id: "edit", words: "Edit"),
            .init(id: "unsend", words: "Unsend"), .init(id: "read", words: "Mark read"),
            .init(id: "typing", words: "See typing"),
        ])
}
