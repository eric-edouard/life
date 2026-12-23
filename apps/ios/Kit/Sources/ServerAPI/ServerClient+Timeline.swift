import Foundation

extension ServerClient {
    /// Timeline spans and how far the phone has heard (`FactsBuilder`). A span replaces the one with its first page.
    public func putTimeline(source: String, _ timeline: some Encodable & Sendable) async throws {
        _ = try await send("sources/\(source)/timeline", method: "PUT", timeline)
    }

    private struct PressBody: Encodable, Sendable {
        let id: String
        let pressedAt: Date
    }

    /// Records a live short button press on the voice server so Mac ordered proof and block closure accelerate.
    public func postPress(source: String, id: String, pressedAt: Date) async throws {
        _ = try await send("sources/\(source)/presses", method: "POST", PressBody(id: id, pressedAt: pressedAt))
    }

    private struct WakeBody: Encodable, Sendable {
        let start: Date
        let end: Date
        let hasActivity: Bool
        let ask: UUID?
    }

    private struct WakeReply: Decodable, Sendable {
        let accepted: Bool
    }

    /// Best-effort hint that the on-phone detector heard "Hey Life" (`POST /sources/{sourceId}/wakes`). Accelerates
    /// block closure and transcription priority only; the transcript still confirms the phrase. False when the
    /// server refused it (its `heyLife` switch is off). `ask`: the phone's ask this wake opened or joined, its Live
    /// Activity's key; `hasActivity`: the phone shows that activity already, so the Mac starts none by push.
    @discardableResult
    public func postWake(
        source: String, start: Date, end: Date, ask: UUID? = nil, hasActivity: Bool = false
    ) async throws -> Bool {
        let body = WakeBody(start: start, end: end, hasActivity: hasActivity, ask: ask)
        let data = try await send("sources/\(source)/wakes", method: "POST", body)
        return try decode(WakeReply.self, data).accepted
    }

    private struct SpeechEndBody: Encodable, Sendable {
        let closed: Bool
        let start: Date
        let speechEnd: Date
    }

    /// His speech after the wake posted at `start` ended at `speechEnd`, as the phone's live loudness heard it
    /// (`POST /sources/{sourceId}/wakes/speech-end`): the server closes the wake's block there instead of waiting for a
    /// pause sent-through proves. `closed`: his request ended there, so nothing he says later joins it. False when the
    /// server holds no such wake.
    @discardableResult
    public func postWakeSpeechEnd(
        source: String, start: Date, speechEnd: Date, closed: Bool
    ) async throws -> Bool {
        let data = try await send(
            "sources/\(source)/wakes/speech-end", method: "POST",
            SpeechEndBody(closed: closed, start: start, speechEnd: speechEnd))
        return try decode(WakeReply.self, data).accepted
    }
}
