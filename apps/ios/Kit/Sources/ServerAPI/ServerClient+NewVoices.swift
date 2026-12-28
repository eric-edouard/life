import Foundation
import LifeWire

public struct NewVoice: Decodable, Identifiable, Sendable {
    public let id: UUID
    public let startedAt: Date
    public let endedAt: Date
    public let deletedAt: Date
    public let isUnheard: Bool

    public func needsAttention(at now: Date) -> Bool {
        isUnheard && now.timeIntervalSince(endedAt) > 86400
    }

    public struct Clip: Decodable, Sendable {
        public let audio: Data
        public let words: String?
    }
}

extension ServerClient {
    public func newVoices(for choice: RecordingPrivacy?) async throws -> [NewVoice] {
        guard choice?.myConversations == true else { return [] }
        struct Waiting: Decodable { let voices: [NewVoice] }
        return try decode(Waiting.self, await send(request("new-voices"))).voices
    }

    /// The phone's voice session has no URL cache. Never pass the result to the recording file loader.
    public func newVoiceClip(_ id: UUID) async throws -> NewVoice.Clip? {
        do {
            var read = try request("new-voices/\(lower(id))/clip")
            read.cachePolicy = .reloadIgnoringLocalCacheData
            read.setValue("no-store", forHTTPHeaderField: "Cache-Control")
            return try decode(NewVoice.Clip.self, await send(read))
        } catch ClientError.server(404, _, _) { return nil }
    }

    public func answerNewVoice(_ id: UUID, keep: Bool) async throws {
        let path = "new-voices/\(lower(id))"
        do {
            _ = try await send(request(keep ? path + "/keep" : path, method: keep ? "POST" : "DELETE"))
        } catch ClientError.server(404, _, _) { return }
    }
}
