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
