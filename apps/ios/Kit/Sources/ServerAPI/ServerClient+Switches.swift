import Foundation
import Wire

extension ServerClient {
    /// The owner's switches for paid processing (openapi `Switches`), set through Life's settings. Off, that
    /// work waits and goes on once it is back on. `openAppAfterMinutes` is not one of them: it is when the server asks
    /// him to open the app, set the same way.
    public struct Switches: Sendable, Codable, Equatable {
        /// Allow transcription in the selected language mode and speaker recognition.
        public var transcription: Bool
        /// Summaries and titles on the Mac, off by default. Search doesn't depend on it.
        public var ai: Bool
        public enum Engine: String, Sendable, Codable, UnknownTolerant { case claude, codex, openrouter, unknown }
        public var engine: Engine
        /// Minutes the Pendant's audio may wait on the phone, while it records, before a notification asks him to open
        /// the app; 0 is never.
        public var openAppAfterMinutes: Int
        /// On-phone "Hey Life" detector switch, off by default.
        public var heyLife: Bool
        /// Effective on-phone "Hey Life" wake-word confidence threshold (0.50–0.99), when supplied by `/changes`.
        public var heyLifeThreshold: Float?
        /// SHA-256 hex of the active on-device "Hey Life" ONNX model on the Mac, when supplied by `/changes`.
        public var heyLifeModelSha: String?

        private enum CodingKeys: String, CodingKey {
            case transcription, ai, engine, openAppAfterMinutes, heyLife, heyLifeThreshold, heyLifeModelSha
        }

        public init(from decoder: any Decoder) throws {
            let values = try decoder.container(keyedBy: CodingKeys.self)
            transcription = try values.decode(Bool.self, forKey: .transcription)
            ai = try values.decode(Bool.self, forKey: .ai)
            engine = try values.decodeIfPresent(Engine.self, forKey: .engine) ?? .claude
            openAppAfterMinutes = try values.decode(Int.self, forKey: .openAppAfterMinutes)
            heyLife = try values.decodeIfPresent(Bool.self, forKey: .heyLife) ?? false
            heyLifeThreshold = try values.decodeIfPresent(Float.self, forKey: .heyLifeThreshold)
            heyLifeModelSha = try values.decodeIfPresent(String.self, forKey: .heyLifeModelSha)
        }

    }
}
