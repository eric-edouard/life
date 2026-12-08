import Foundation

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
    /// The words of one run of a field's dictation (Ogg Opus), heard ahead of all other work, once: the same bytes
    /// sent again get the first hearing's answer (`DictationFailure`).
    public func dictationWords(_ ogg: Data) async throws -> String {
        struct Words: Decodable { var text: String }
        return try decode(Words.self, try await send(try dictationRequest(), body: ogg)).text
    }

    /// Its request. The server may wait 60 s for a Scribe slot, then hear up to 10 minutes of audio: the phone waits
    /// longer than that, so a queued answer isn't lost to its own timeout.
    func dictationRequest() throws -> URLRequest {
        var request = try request("dictation/transcript", method: "POST")
        request.setValue("audio/ogg", forHTTPHeaderField: "Content-Type")
        request.timeoutInterval = 300
        return request
    }

    /// A single-use ElevenLabs realtime token (`POST /live-words/token`): the key stays on the Mac.
    public func liveWordsToken() async throws -> String {
        struct Token: Decodable { var token: String }
        return try decode(Token.self, try await send(try request("live-words/token", method: "POST"))).token
    }
}
