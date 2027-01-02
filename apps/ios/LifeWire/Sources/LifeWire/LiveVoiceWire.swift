import Foundation
import Wire

/// Presence returned by `GET /live-voice` when a live voice is ready (204 when none).
public struct LiveVoiceInfo: Codable, Equatable, Hashable, Sendable {
    public let id: String
    public let name: String
    public let appearance: IntegrationAppearance?

    public init(id: String, name: String, appearance: IntegrationAppearance? = nil) {
        self.id = id
        self.name = name
        self.appearance = appearance
    }
}

/// One voice he can talk with, in `read_settings.liveVoice`: whether its key is on his computer, never the key.
public struct LiveVoiceProvider: Decodable, Hashable, Sendable, Identifiable {
    public let id: String
    public let name: String
    /// Who hears him and bills his key.
    public let company: String
    public let accent: IntegrationAppearance.Accent
    public let hasKey: Bool
    public let isOn: Bool
    /// Where he makes a key.
    public let keyPage: URL

    /// The key of one of its settings (`liveVoice.<id>.<field>`).
    public func settingKey(_ field: String) -> String { "liveVoice.\(id).\(field)" }
}

/// Why a live voice conversation ended (`ended.reason`).
public enum LiveVoiceEndReason: String, Codable, UnknownTolerant, Hashable, Sendable {
    case owner
    case goodbye
    case quiet
    case replaced
    case off
    case provider
    case failed
    case unknown
}

/// What his computer proved a conversation needs before it can start (`ended.setup`), and whose key it is when known.
public struct LiveVoiceSetup: Equatable, Hashable, Sendable {
    public enum Need: String, Hashable, Sendable {
        case off
        case missingKey = "missing_key"
        case refusedKey = "refused_key"
        /// This phone's pairing is gone.
        case unpaired
    }

    public let need: Need
    /// `LiveVoiceProvider.id`.
    public let provider: String?

    public init(_ need: Need, provider: String? = nil) {
        self.need = need
        self.provider = provider
    }

    /// Whose key page to open. Nil, and the Live voice page instead: turned off, no provider named, or settings read
    /// before this that say otherwise about its key.
    public func key(in providers: [LiveVoiceProvider]) -> LiveVoiceProvider? {
        guard need != .off else { return nil }
        return providers.first { $0.id == provider && $0.hasKey == (need == .refusedKey) }
    }
}

/// One NDJSON line on `GET /live-voice/conversation`. Unknown `kind`s decode as `.unknown` and are skipped.
public enum LiveVoiceEvent: Decodable, Equatable, Sendable {
    case ready(conversation: String, speed: Double)
    case alive
    case heard(text: String)
    case said(text: String)
    case sound(pcm: Data)
    case interrupted
    case asked(ask: Int, words: String)
    case step(ask: Int, text: String)
    case answered(ask: Int)
    case ended(reason: LiveVoiceEndReason, message: String?, setup: LiveVoiceSetup? = nil)
    case unknown

    private enum Keys: String, CodingKey {
        case kind, conversation, speed, text, pcm, ask, words, reason, message, setup, provider
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: Keys.self)
        let kind = try c.decode(String.self, forKey: .kind)
        switch kind {
        case "ready":
            let conversation = try c.decode(String.self, forKey: .conversation)
            let speed = try c.decodeIfPresent(Double.self, forKey: .speed) ?? 1.0
            self = .ready(conversation: conversation, speed: speed)
        case "alive":
            self = .alive
        case "heard":
            self = .heard(text: try c.decode(String.self, forKey: .text))
        case "said":
            self = .said(text: try c.decode(String.self, forKey: .text))
        case "sound":
            let base64 = try c.decode(String.self, forKey: .pcm)
            self = .sound(pcm: Data(base64Encoded: base64) ?? Data())
        case "interrupted":
            self = .interrupted
        case "asked":
            self = .asked(
                ask: try c.decode(Int.self, forKey: .ask),
                words: try c.decode(String.self, forKey: .words))
        case "step":
            self = .step(
                ask: try c.decode(Int.self, forKey: .ask),
                text: try c.decode(String.self, forKey: .text))
        case "answered":
            self = .answered(ask: try c.decode(Int.self, forKey: .ask))
        case "ended":
            let reason = try c.decodeIfPresent(LiveVoiceEndReason.self, forKey: .reason) ?? .unknown
            let message = try c.decodeIfPresent(String.self, forKey: .message)
            // A need this app doesn't know is no step: the message alone shows.
            let need = try c.decodeIfPresent(String.self, forKey: .setup).flatMap(LiveVoiceSetup.Need.init(rawValue:))
            let provider = try c.decodeIfPresent(String.self, forKey: .provider)
            self = .ended(
                reason: reason, message: message, setup: need.map { LiveVoiceSetup($0, provider: provider) })
        default:
            self = .unknown
        }
    }
}

/// Body for `POST /live-voice/input`.
public struct LiveVoiceInputRequest: Encodable, Equatable, Sendable {
    public let conversation: String
    public let n: Int
    public let pcm: String?
    public let text: String?

    public init(conversation: String, n: Int, pcm: String? = nil, text: String? = nil) {
        self.conversation = conversation
        self.n = n
        self.pcm = pcm
        self.text = text
    }
}

/// Body for `POST /live-voice/input` 200 response.
public struct LiveVoiceInputResponse: Decodable, Equatable, Sendable {
    public let taken: String

    public init(taken: String) {
        self.taken = taken
    }
}

/// Body for `POST /live-voice/screen`.
public struct LiveVoiceScreenRequest: Encodable, Equatable, Sendable {
    public let conversation: String
    public let screen: MainSessionScreen

    public init(conversation: String, screen: MainSessionScreen) {
        self.conversation = conversation
        self.screen = screen
    }
}

/// One voice returned by `GET /live-voice/voices`.
public struct LiveVoiceVoice: Codable, Equatable, Hashable, Sendable, Identifiable {
    public enum Gender: String, Codable, Equatable, Hashable, Sendable, CaseIterable {
        case female, male, neutral
    }

    public enum Pitch: String, Codable, Equatable, Hashable, Sendable, CaseIterable {
        case low, medium, high
    }

    public let id: String
    public let name: String
    public let detail: String?
    /// BCP 47 language tag (e.g. `fr-CA`); nil means the voice speaks any language.
    public let language: String?
    public let gender: Gender?
    public let pitch: Pitch?
    public let place: String?
    public let age: Int?

    public init(
        id: String,
        name: String,
        detail: String? = nil,
        language: String? = nil,
        gender: Gender? = nil,
        pitch: Pitch? = nil,
        place: String? = nil,
        age: Int? = nil
    ) {
        self.id = id
        self.name = name
        self.detail = detail
        self.language = language
        self.gender = gender
        self.pitch = pitch
        self.place = place
        self.age = age
    }

    private enum CodingKeys: String, CodingKey {
        case id, name, detail, language, gender, pitch, place, age
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        name = try c.decode(String.self, forKey: .name)
        detail = try c.decodeIfPresent(String.self, forKey: .detail)
        language = try c.decodeIfPresent(String.self, forKey: .language)
        gender = try c.decodeIfPresent(String.self, forKey: .gender).flatMap(Gender.init(rawValue:))
        pitch = try c.decodeIfPresent(String.self, forKey: .pitch).flatMap(Pitch.init(rawValue:))
        place = try c.decodeIfPresent(String.self, forKey: .place)
        age = try c.decodeIfPresent(Int.self, forKey: .age)
    }
}

/// Response of `GET /live-voice/voices`.
public struct LiveVoiceVoicesResponse: Decodable, Equatable, Sendable {
    public let voices: [LiveVoiceVoice]

    public init(voices: [LiveVoiceVoice]) {
        self.voices = voices
    }
}
