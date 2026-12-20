import Foundation
import Wire

public enum OwnerVoiceState: String, Sendable, UnknownTolerant {
    case ready, needed, unavailable, retry, busy, unknown
}

extension ServerClient {
    struct OwnerVoiceReply: Decodable { let state: OwnerVoiceState }

    func ownerVoiceRequest(sample: Data?) throws -> URLRequest {
        var request = try request("owner-voice", method: sample == nil ? "GET" : "POST")
        request.cachePolicy = .reloadIgnoringLocalCacheData
        request.timeoutInterval = 30
        if let sample {
            guard (1...1_048_576).contains(sample.count) else { throw URLError(.dataLengthExceedsMaximum) }
            request.setValue("audio/ogg", forHTTPHeaderField: "Content-Type")
        }
        return request
    }

    public func readOwnerVoice() async throws -> OwnerVoiceState {
        try decode(OwnerVoiceReply.self, await send(ownerVoiceRequest(sample: nil))).state
    }

    public func saveOwnerVoice(_ sample: Data) async throws -> OwnerVoiceState {
        try Task.checkCancellation()
        return try decode(OwnerVoiceReply.self, await send(ownerVoiceRequest(sample: sample), body: sample)).state
    }
}
