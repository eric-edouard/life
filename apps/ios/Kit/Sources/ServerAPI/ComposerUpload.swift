import CryptoKit
import Foundation

/// A dictation's words as his computer heard them, unsure when it had to write a language its local speech doesn't have.
public struct ComposerWords: Equatable, Sendable {
    public let text: String
    public let isUnsure: Bool

    public init(text: String, isUnsure: Bool = false) { (self.text, self.isUnsure) = (text, isUnsure) }
}

/// A dictation's recording on its way to the paired computer (`POST /dictation/composer`): every early send and the
/// final carry only what follows the bytes the computer said it holds, so Send costs the same however long he talked.
/// The computer puts the recording back together byte for byte and checks its digest.
public actor ComposerUpload {
    private let client: ServerClient
    /// The recording under way and what the computer confirmed it holds of it; nil once its final went, so whatever is
    /// asked after it (Try again, a recording found on disk) goes whole.
    private var recording: (id: String, held: Data)?

    public init(client: ServerClient) { self.client = client }

    /// A new recording starts.
    public func begin() { recording = (UUID().uuidString, Data()) }

    public func words(_ ogg: Data, isPreview: Bool) async throws -> ComposerWords {
        guard let now = recording else {
            return try await client.composerWords(client.dictationRequest(isPreview: isPreview), ogg).words
        }
        if !isPreview { recording = nil }
        var request = try client.dictationRequest(isPreview: isPreview)
        request.setValue(now.id, forHTTPHeaderField: "X-Recording")
        request.setValue(
            SHA256.hash(data: ogg).map { String(format: "%02x", $0) }.joined(), forHTTPHeaderField: "X-Sha256")
        let kept = zip(now.held, ogg).prefix { $0 == $1 }.count
        let answer: ServerClient.ComposerAnswer
        do {
            answer = try await client.composerWords(request, ogg, after: kept)
        } catch ServerClient.ClientError.server(status: 409, code: "send_whole", message: _) {
            answer = try await client.composerWords(request, ogg, after: 0)
        }
        // Only the computer's word counts, never a request that was merely sent.
        if answer.held == ogg.count, recording?.id == now.id { recording?.held = ogg }
        return answer.words
    }
}

extension ServerClient {
    struct ComposerAnswer: Decodable {
        var text: String
        var held: Int?
        var unsure: Bool?

        var words: ComposerWords { .init(text: text, isUnsure: unsure == true) }
    }

    func composerWords(_ request: URLRequest, _ ogg: Data, after kept: Int = 0) async throws -> ComposerAnswer {
        var request = request
        if request.value(forHTTPHeaderField: "X-Recording") != nil {
            request.setValue("\(kept)", forHTTPHeaderField: "X-Kept")
        }
        return try decode(ComposerAnswer.self, try await send(request, body: Data(ogg.dropFirst(kept))))
    }
}
