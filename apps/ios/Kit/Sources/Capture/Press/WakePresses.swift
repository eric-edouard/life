import Foundation
import Timeline

/// One atomic receipt owns the last button and all presses still owed to this pairing.
/// A failed write leaves the same receipt in memory.
/// - `.recording`: removed once queued to the recording uploader.
/// - `.paused`: never queued to the recording uploader; kept until acknowledged by the main session or thread history.
/// - `.unknown`: queued to the recording uploader at once and kept until the first fresh mode evidence (or 24 h);
///   paused evidence turns it into a paused press under the same id.
@preconcurrency @MainActor public final class WakePresses {
    public static let unknownMaxAge: TimeInterval = 86_400

    public struct Mark: Codable, Sendable, Equatable {
        public let start: Date
        public let end: Date
        public let ask: UUID
        public let hasActivity: Bool

        public init(start: Date, end: Date, ask: UUID, hasActivity: Bool) {
            (self.start, self.end, self.ask, self.hasActivity) = (start, end, ask, hasActivity)
        }
    }

    private struct Item: Codable {
        var press: ShortPress
        var wake: Mark?
        var uploadQueued: Bool

        init(press: ShortPress, wake: Mark?, uploadQueued: Bool = false) {
            (self.press, self.wake, self.uploadQueued) = (press, wake, uploadQueued)
        }
    }

    private struct State: Codable {
        let pairing: String
        var sequence = PressSequence()
        var items: [Item] = []
    }

    private let file: URL
    private var state: State?
    private var inFlight = Set<String>()
    private var live = Set<String>()
    private var marking = Set<Date>()
    private let onWriteError: (any Error) -> Void

    public init(file: URL, onWriteError: @escaping (any Error) -> Void = { _ in }) {
        self.file = file
        self.onWriteError = onWriteError
    }

    private func read(_ pairing: String) throws -> State {
        if state == nil {
            do {
                state = try PropertyListDecoder().decode(State.self, from: Data(contentsOf: file))
            } catch CocoaError.fileReadNoSuchFile {
                state = State(pairing: pairing)
            } catch is DecodingError {
                state = State(pairing: pairing)
            }
        }
        if let state, state.pairing == pairing { return state }
        try clear()
        return State(pairing: pairing)
    }

    private func save(_ next: State) {
        state = next
        do { try PropertyListEncoder().encode(next).write(to: file, options: .atomic) } catch { onWriteError(error) }
    }

    /// Reconnecting to the same computer restores pending uploads, paused sends and wake checks, never live asks.
    public func disconnect() {
        inFlight.removeAll()
        live.removeAll()
        marking.removeAll()
    }

    public func clear() throws {
        disconnect()
        state = nil
        do { try FileManager.default.removeItem(at: file) } catch CocoaError.fileNoSuchFile {}
    }

    public func accept(_ event: PressEvent, wake: Mark?, pairing: String) throws -> ShortPress? {
        var next = try read(pairing)
        defer { save(next) }
        guard let press = next.sequence.take(event) else { return nil }
        next.items.append(Item(press: press, wake: wake))
        live.insert(press.id)
        return press
    }

    /// The original post may have died before reaching the host. Acknowledged marks
    /// wait for thread history, never for a local verdict from another launch.
    public func unconfirmed(pairing: String) throws -> [(Mark, Date)] {
        try read(pairing).items.compactMap { item in
            guard let mark = item.wake, !live.contains(item.press.id),
                marking.insert(mark.start).inserted
            else { return nil }
            return (mark, item.press.at.date)
        }
    }

    public func refused(_ mark: Mark, pairing: String) throws {
        var next = try read(pairing)
        next.items.removeAll { $0.wake == mark }
        save(next)
        marking.remove(mark.start)
    }

    public func retryMark(_ start: Date) { marking.remove(start) }

    public func resolve(
        pairing: String, liveOnly: Bool = false, now: Date = .now, decision: (Date) -> Bool?
    ) throws -> [ShortPress] {
        var next = try read(pairing)
        var changed = false
        next.items = next.items.compactMap { item in
            if item.press.mode == .unknown, item.uploadQueued,
                now.timeIntervalSince(item.press.at.date) > Self.unknownMaxAge
            {
                changed = true
                return nil
            }
            guard let wake = item.wake, !liveOnly || live.contains(item.press.id),
                let release = decision(wake.start)
            else { return item }
            changed = true
            return release ? Item(press: item.press, wake: nil, uploadQueued: item.uploadQueued) : nil
        }
        if changed {
            save(next)
            live.formIntersection(next.items.map(\.press.id))
            marking.formIntersection(next.items.compactMap { $0.wake?.start })
        }
        return next.items.compactMap { item in
            guard item.wake == nil else { return nil }
            let needsWork = item.press.mode == .paused || !item.uploadQueued
            guard needsWork, inFlight.insert(item.press.id).inserted else { return nil }
            return item.press
        }
    }

    /// Applies fresh recording-mode evidence (`.paused` or `.recording`) to any pending `.unknown` presses.
    /// Returns presses that became `.paused` and are ready to send (not held under a wake).
    public func applyMode(_ mode: PressMode, pairing: String, now: Date = .now) throws -> [ShortPress] {
        guard mode == .paused || mode == .recording else { return [] }
        var next = try read(pairing)
        var changed = false
        var becamePaused: [ShortPress] = []
        next.items = next.items.compactMap { item in
            guard item.press.mode == .unknown else { return item }
            if item.uploadQueued, now.timeIntervalSince(item.press.at.date) > Self.unknownMaxAge {
                changed = true
                return nil
            }
            changed = true
            if mode == .recording {
                if item.uploadQueued { return nil }
                var updated = item
                updated.press = ShortPress(
                    id: item.press.id, at: item.press.at, mode: .recording, previous: item.press.previous)
                return updated
            }
            var updated = item
            updated.press = ShortPress(
                id: item.press.id, at: item.press.at, mode: .paused, previous: item.press.previous)
            // Even while its upload is being queued: a press becomes paused only once, so this sends it only once.
            if updated.wake == nil {
                inFlight.insert(updated.press.id)
                becamePaused.append(updated.press)
            }
            return updated
        }
        if changed {
            save(next)
            live.formIntersection(next.items.map(\.press.id))
            marking.formIntersection(next.items.compactMap { $0.wake?.start })
        }
        return becamePaused
    }

    /// Acknowledges any pending presses that already landed in thread history, and drops stale unknown holds (> 24 h).
    public func reconcileHistory(_ pressIDs: Set<String>, pairing: String, now: Date = .now) throws {
        var next = try read(pairing)
        let before = next.items.count
        next.items.removeAll { item in
            if pressIDs.contains(item.press.id) { return true }
            if item.press.mode == .unknown, item.uploadQueued,
                now.timeIntervalSince(item.press.at.date) > Self.unknownMaxAge
            {
                return true
            }
            return false
        }
        guard next.items.count != before else { return }
        save(next)
        inFlight.formIntersection(next.items.map(\.press.id))
        live.formIntersection(next.items.map(\.press.id))
        marking.formIntersection(next.items.compactMap { $0.wake?.start })
    }

    /// A retry or a restored press only needs the durable upload or paused send, never a second notification or live ask.
    public func takeLive(_ id: String) -> Bool { live.remove(id) != nil }

    public func queued(_ id: String, success: Bool) {
        let index = state?.items.firstIndex { $0.press.id == id }
        // It turned out paused meanwhile: the paused send owns it now, until it is acknowledged.
        if let index, state?.items[index].press.mode == .paused { return }
        inFlight.remove(id)
        guard success, var next = state, let index else { return }
        if next.items[index].press.mode == .unknown {
            next.items[index].uploadQueued = true
        } else {
            next.items.remove(at: index)
        }
        save(next)
    }

    public func acknowledged(_ id: String, success: Bool) {
        inFlight.remove(id)
        guard success, var next = state, next.items.contains(where: { $0.press.id == id }) else { return }
        next.items.removeAll { $0.press.id == id }
        save(next)
    }
}
