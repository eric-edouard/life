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
    }

    private struct WakeReply: Decodable, Sendable {
        let accepted: Bool
    }

    /// Best-effort hint that the on-phone detector heard "Hey Life" (`POST /sources/{sourceId}/wakes`). Accelerates
    /// block closure and transcription priority only; the transcript still confirms the phrase. False when the
    /// server refused it (its `heyLife` switch is off).
    @discardableResult
    public func postWake(source: String, start: Date, end: Date) async throws -> Bool {
        let data = try await send("sources/\(source)/wakes", method: "POST", WakeBody(start: start, end: end))
        return try decode(WakeReply.self, data).accepted
    }
}
