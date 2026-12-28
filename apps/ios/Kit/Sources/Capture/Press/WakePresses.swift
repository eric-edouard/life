import Foundation
import Timeline

/// One atomic receipt owns the last button and all presses still owed to this pairing.
/// A failed write leaves the same receipt in memory. Only the uploader acknowledges a released id.
@preconcurrency @MainActor public final class WakePresses {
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
        let press: ShortPress
        var wake: Mark?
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

    /// Reconnecting to the same computer restores pending uploads and wake checks, never live asks.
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
        pairing: String, liveOnly: Bool = false, decision: (Date) -> Bool?
    ) throws -> [ShortPress] {
        var next = try read(pairing)
        var changed = false
        next.items = next.items.compactMap { item in
            guard let wake = item.wake, !liveOnly || live.contains(item.press.id),
                let release = decision(wake.start)
            else { return item }
            changed = true
            return release ? Item(press: item.press, wake: nil) : nil
        }
        if changed {
            save(next)
            live.formIntersection(next.items.map(\.press.id))
            marking.formIntersection(next.items.compactMap { $0.wake?.start })
        }
        return next.items.compactMap {
            $0.wake == nil && inFlight.insert($0.press.id).inserted ? $0.press : nil
        }
    }

    /// A retry or a restored press only needs the durable upload, never a second notification or live ask.
    public func takeLive(_ id: String) -> Bool { live.remove(id) != nil }

    public func queued(_ id: String, success: Bool) {
        inFlight.remove(id)
        guard success, var next = state, next.items.contains(where: { $0.press.id == id }) else { return }
        next.items.removeAll { $0.press.id == id }
        save(next)
    }
}
