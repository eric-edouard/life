import Foundation
import Wire

/// Presence returned by `GET /live-voice` when a `live_voice` plugin is enabled (204 when none).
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
    case ended(reason: LiveVoiceEndReason, message: String?)
    case unknown

    private enum Keys: String, CodingKey {
        case kind, conversation, speed, text, pcm, ask, words, reason, message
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
            self = .ended(reason: reason, message: message)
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
    public let id: String
    public let name: String
    public let detail: String?

    public init(id: String, name: String, detail: String? = nil) {
        self.id = id
        self.name = name
        self.detail = detail
    }
}

/// Response of `GET /live-voice/voices`.
public struct LiveVoiceVoicesResponse: Decodable, Equatable, Sendable {
    public let voices: [LiveVoiceVoice]

    public init(voices: [LiveVoiceVoice]) {
        self.voices = voices
    }
}
