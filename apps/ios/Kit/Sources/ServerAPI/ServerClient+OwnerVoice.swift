import Foundation
import Wire

public enum OwnerVoiceState: String, Sendable, UnknownTolerant {
    case ready, needed, unavailable, retry, busy, unknown

    public enum Invitation: Sendable {
        case waiting, offer, hidden

        public init(_ state: OwnerVoiceState?, skipped: Bool) {
            if skipped { self = .hidden; return }
            switch state {
            case .needed: self = .offer
            case .ready, .unknown: self = .hidden
            case nil, .unavailable, .retry, .busy: self = .waiting
            }
        }
    }
}

extension ServerClient.ClientError {
    /// A paired computer can refuse an unknown voice route before routing it (403), or at the router (404).
    public var refusesVoiceSetup: Bool {
        switch self {
        case .server(403, _, _), .server(404, _, _): true
        default: false
        }
    }
}

public enum WakeSeedState: String, Sendable, UnknownTolerant {
    case ready, needed, unavailable, retry, unknown
}

public struct WakeSeedStatus: Sendable, Decodable, Equatable {
    public let state: WakeSeedState
    public let count: Int
    public let target: Int

    /// Only a confirmed submission can enable detection. A status read never calls this.
    @MainActor public func enableAfterSave(_ enable: () async -> Bool) async -> Bool {
        guard state == .ready, !Task.isCancelled else { return false }
        return await enable()
    }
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

    func wakeSeedsRequest(sample: Data?) throws -> URLRequest {
        var request = try request("owner-voice/wake-seeds", method: sample == nil ? "GET" : "POST")
        request.cachePolicy = .reloadIgnoringLocalCacheData
        request.timeoutInterval = 30
        if let sample {
            guard (1...1_048_576).contains(sample.count) else { throw URLError(.dataLengthExceedsMaximum) }
            request.setValue("audio/ogg", forHTTPHeaderField: "Content-Type")
            request.setValue("local-retain", forHTTPHeaderField: "X-Wake-Seed-Consent")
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

    public func readWakeSeeds() async throws -> WakeSeedStatus {
        try decode(WakeSeedStatus.self, await send(wakeSeedsRequest(sample: nil)))
    }

    public func saveWakeSeed(_ sample: Data) async throws -> WakeSeedStatus {
        try Task.checkCancellation()
        return try decode(WakeSeedStatus.self, await send(wakeSeedsRequest(sample: sample), body: sample))
    }
}
