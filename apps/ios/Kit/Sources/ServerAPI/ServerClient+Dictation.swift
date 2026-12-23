import Foundation
import Wire

/// Why a field's dictation brought no words: `notReached`, nothing reached the server's paid step (the route itself said
/// `identity_busy`, or the request never left the phone), or its answer was lost on the way (a timeout, a dropped
/// connection: the server answers the same recording again from its first hearing), so the same recording may go
/// again; `notWritten`, its words aren't whole, or the answer is unknown, so the owner says it again.
public enum DictationFailure: Error, Equatable {
    case notReached, notWritten

    /// The one rule for what failed.
    public init(_ error: any Error) {
        switch error {
        case ServerClient.ClientError.notPaired, ServerClient.ClientError.server(status: 503, "identity_busy", _):
            self = .notReached
        case let error as URLError
        where [
            .notConnectedToInternet, .cannotFindHost, .cannotConnectToHost, .dnsLookupFailed, .timedOut,
            .networkConnectionLost,
        ].contains(error.code):
            self = .notReached
        default: self = .notWritten
        }
    }
}

extension ServerClient {
    /// The composer's requests have their own endpoints, never the paid field endpoint.
    public enum DictationTarget: Sendable, Equatable { case composer, composerRemote, field }

    /// The words of one run of a field's dictation (Ogg Opus), heard ahead of all other work, once: the same bytes
    /// sent again get the first hearing's answer (`DictationFailure`).
    public func dictationWords(_ ogg: Data, target: DictationTarget, isPreview: Bool = false) async throws -> String {
        struct Words: Decodable { var text: String }
        return try decode(Words.self, try await send(try dictationRequest(target, isPreview: isPreview), body: ogg))
            .text
    }

    /// A "Hey Life" ask's live words, and each of them with its seconds from the start of the audio sent.
    public struct HeyLifeWords: Decodable, Equatable, Sendable {
        public struct Word: Decodable, Equatable, Sendable {
            public var text: String
            public var start: Double
            public var end: Double
        }

        public var text: String
        /// None from a computer on Life 0.17 or older: the words show, untimed.
        public var words: [Word]?
    }

    /// A "Hey Life" ask's live words: the pendant's Ogg Opus from `from` to `to`, previewed by the paired computer's
    /// local Parakeet. `isContinuation` skips re-requiring a second greeting when previewing uncovered follow-up speech.
    /// A 503 (`held`: the phone played a recording then; `transcription_off`) brings no words.
    public func heyLifeWords(
        _ ogg: Data, from: Date, to: Date, isContinuation: Bool = false
    ) async throws -> HeyLifeWords {
        var request = try request("dictation/hey-life", method: "POST")
        var items = [
            URLQueryItem(name: "from", value: from.formatted(.wire)),
            URLQueryItem(name: "to", value: to.formatted(.wire)),
        ]
        if isContinuation {
            items.append(URLQueryItem(name: "continuation", value: "1"))
        }
        request.url?.append(queryItems: items)
        request.setValue("audio/ogg", forHTTPHeaderField: "Content-Type")
        request.timeoutInterval = 30
        return try decode(HeyLifeWords.self, try await send(request, body: ogg))
    }

    /// A "Hey Life" ask's words verified as his: `text` only when the wake phrase opens them and every turn is his
    /// voice at the spoken path's own bar; else nil and `why` (`no_wake`, `not_his`, `no_clean_sample`, …). Only these
    /// words may go by themselves at his speech end.
    public struct HeyLifeVerified: Decodable, Equatable, Sendable {
        public var text: String?
        public var why: String?
    }

    /// Asks the paired computer to verify the pendant's Ogg Opus from `from` to `to` (`POST /dictation/hey-life/verified`).
    /// Pass `isContinuation: true` when verifying follow-up speech after an active wake (verifies owner voice without
    /// requiring a second "Hey Life" greeting). A 503 (`held`, `transcription_off`, `identity_busy`) throws.
    public func heyLifeVerifiedWords(
        _ ogg: Data, from: Date, to: Date, isContinuation: Bool = false
    ) async throws -> HeyLifeVerified {
        var request = try request("dictation/hey-life/verified", method: "POST")
        var items = [
            URLQueryItem(name: "from", value: from.formatted(.wire)),
            URLQueryItem(name: "to", value: to.formatted(.wire)),
        ]
        if isContinuation {
            items.append(URLQueryItem(name: "continuation", value: "1"))
        }
        request.url?.append(queryItems: items)
        request.setValue("audio/ogg", forHTTPHeaderField: "Content-Type")
        request.timeoutInterval = 30
        return try decode(HeyLifeVerified.self, try await send(request, body: ogg))
    }

    /// Its request. The server may wait 60 s for a transcription slot, then hear up to 10 minutes of audio: the phone waits
    /// longer than that, so a queued answer isn't lost to its own timeout.
    func dictationRequest(_ target: DictationTarget, isPreview: Bool = false) throws -> URLRequest {
        var request: URLRequest =
            switch target {
            case .composer: try self.request("dictation/composer", method: "POST")
            case .composerRemote: try self.request("dictation/composer/remote", method: "POST")
            case .field: try self.request("dictation/transcript", method: "POST")
            }
        request.setValue("audio/ogg", forHTTPHeaderField: "Content-Type")
        if isPreview {
            request.setValue("1", forHTTPHeaderField: "X-Preview")
        }
        request.timeoutInterval = 300
        return request
    }
}
