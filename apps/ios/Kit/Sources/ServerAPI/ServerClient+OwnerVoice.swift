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

        public init(_ status: OwnerVoiceStatus?, skipped: Bool) {
            if skipped { self = .hidden; return }
            if status?.isThin == true { self = .offer; return }
            self.init(status?.state, skipped: skipped)
        }
    }
}

public struct OwnerVoiceStatus: Sendable, Decodable, Equatable {
    /// Profiles with fewer than this many exemplars for the current model are thin.
    public static let readyExemplars = 3

    public let state: OwnerVoiceState
    /// Owner exemplar count for the current model; `nil` on older hosts that omit it.
    public let exemplars: Int?

    /// `false` where the computer can't learn a voice from a recording; `nil` where it can, and on older hosts.
    public let takesRecordings: Bool?

    public init(state: OwnerVoiceState, exemplars: Int? = nil, takesRecordings: Bool? = nil) {
        self.state = state
        self.exemplars = exemplars
        self.takesRecordings = takesRecordings
    }

    public var canRecord: Bool { takesRecordings != false }

    /// What more he can do when a thin voice has too few clips to confirm.
    public var fewClipsLine: String {
        canRecord
            ? "Confirm a few more clips when prompted."
            : "Teach Life more of your voice in Life’s setup on your computer."
    }

    /// Why the voice can't be set up from here (`unavailable`), and what he does instead.
    public var unavailableLine: String {
        canRecord
            ? "Voice setup needs local speech recognition running on your computer."
            : "This computer can’t learn from a recording here. Teach it in Life’s setup on your computer."
    }

    /// True only when a profile exists (`ready`) and the host explicitly reports fewer than 3 exemplars.
    /// Older hosts omit `exemplars` (`nil`), which stays non-thin and hides the teaching flow.
    public var isThin: Bool {
        guard state == .ready, let exemplars else { return false }
        return exemplars < Self.readyExemplars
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

    public init(state: WakeSeedState, count: Int, target: Int) {
        self.state = state
        self.count = count
        self.target = target
    }
}

extension ServerClient {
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

    func ownerVoiceCandidatesRequest() throws -> URLRequest {
        var request = try request("owner-voice/candidates", method: "POST")
        request.cachePolicy = .reloadIgnoringLocalCacheData
        request.timeoutInterval = 30
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        return request
    }

    func ownerVoiceConfirmRequest() throws -> URLRequest {
        var request = try request("owner-voice/confirm", method: "POST")
        request.cachePolicy = .reloadIgnoringLocalCacheData
        request.timeoutInterval = 30
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        return request
    }

    public func readOwnerVoice() async throws -> OwnerVoiceStatus {
        try decode(OwnerVoiceStatus.self, await send(ownerVoiceRequest(sample: nil)))
    }

    public func saveOwnerVoice(_ sample: Data) async throws -> OwnerVoiceStatus {
        try Task.checkCancellation()
        return try decode(OwnerVoiceStatus.self, await send(ownerVoiceRequest(sample: sample), body: sample))
    }

    public func ownerVoiceCandidates(turns: [OwnerVoiceTurnInput]) async throws -> [OwnerVoiceCandidate] {
        let data = try await send(ownerVoiceCandidatesRequest(), body: try Self.encodeCandidatesBody(turns))
        return try OwnerVoiceCandidatesReply.decode(data)
    }

    static func encodeCandidatesBody(_ turns: [OwnerVoiceTurnInput]) throws -> Data {
        struct Body: Encodable, Sendable {
            let turns: [OwnerVoiceTurnInput]
        }
        return try encode(Body(turns: Array(turns.prefix(OwnerVoiceCandidate.maxRequestTurns))))
    }

    public func confirmOwnerVoice(
        jobId: String, turnIndex: Int, start: Double, end: Double
    ) async throws -> OwnerVoiceConfirmation {
        try Task.checkCancellation()
        let data = try await send(
            ownerVoiceConfirmRequest(),
            body: try Self.encodeConfirmBody(jobId: jobId, turnIndex: turnIndex, start: start, end: end))
        return try decode(OwnerVoiceConfirmation.self, data)
    }

    static func encodeConfirmBody(jobId: String, turnIndex: Int, start: Double, end: Double) throws -> Data {
        struct Body: Encodable, Sendable {
            let jobId: String
            let turnIndex: Int
            let start: Double
            let end: Double
        }
        return try encode(Body(jobId: jobId, turnIndex: turnIndex, start: start, end: end))
    }

    public func readWakeSeeds() async throws -> WakeSeedStatus {
        try decode(WakeSeedStatus.self, await send(wakeSeedsRequest(sample: nil)))
    }

    public func saveWakeSeed(_ sample: Data) async throws -> WakeSeedStatus {
        try Task.checkCancellation()
        return try decode(WakeSeedStatus.self, await send(wakeSeedsRequest(sample: sample), body: sample))
    }
}
