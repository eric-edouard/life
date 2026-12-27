import Foundation
import LifeWire
import Observation

/// Runs Search: every read at once, a moment after his last letter, each shown as it answers. An answer to words he typed
/// past, or to an earlier asking of the same words, changes nothing.
@preconcurrency @MainActor @Observable
public final class SearchStore {
    public typealias Read = @MainActor (_ words: String, _ tier: PhoneSearchReply.Tier) async throws -> PhoneSearchReply

    /// How long it waits for his next letter, for the first read before showing what this phone kept back, and for a read
    /// before saying it gave no answer (one later still counts).
    public struct Waits: Sendable {
        public var letter: Duration = .milliseconds(180)
        public var first: Duration = .milliseconds(600)
        public var answer: Duration = .seconds(20)
        public init() {}
    }

    private static let maxLength = 500

    public private(set) var board = SearchBoard()
    /// Moves with each answer, never with his typing: what eases in.
    public private(set) var arrivals = 0
    private let waits: Waits
    private var asking = 0
    private var tasks: [Task<Void, Never>] = []

    public init(waits: Waits = Waits()) { self.waits = waits }

    /// Searches `raw`; the same words again only when `isRetry`.
    public func search(
        _ raw: String, local: [SearchFind], isOutOfReach: Bool, directory: SearchBoard.Directory = .here,
        isRetry: Bool = false, read: @escaping Read
    ) {
        let words = String(raw.trimmingCharacters(in: .whitespacesAndNewlines).prefix(Self.maxLength))
        guard words != board.words || isRetry else { return }
        for task in tasks { task.cancel() }
        tasks = []
        asking += 1
        let asked = asking
        board.ask(words, local: local, isOutOfReach: isOutOfReach, directory: directory)
        guard !board.isSettled else { return }
        tasks =
            board.pending.map { tier in
                Task { [weak self, waits] in
                    do { try await Task.sleep(for: waits.letter) } catch { return }
                    do {
                        let reply = try await read(words, tier)
                        self?.change(asked) { $0.receive(reply, for: tier) }
                    } catch {
                        self?.change(asked) { $0.fail(tier) }
                    }
                }
            } + [
                Task { [weak self, waits] in
                    do {
                        try await Task.sleep(for: waits.letter + waits.first)
                        self?.change(asked) { $0.showHeld() }
                        try await Task.sleep(for: waits.answer)
                    } catch { return }
                    self?.change(asked) { board in
                        for tier in board.pending { board.fail(tier) }
                        board.missDirectory()
                    }
                }
            ]
    }

    /// Everyone in his life was read, `local` what this phone holds now; nil: the read gave no answer.
    public func directoryRead(_ local: [SearchFind]?) {
        change(asking) { if let local { $0.receiveDirectory(local) } else { $0.missDirectory() } }
    }

    /// Forgets everything found: he hid something, or it is another Life's.
    public func startOver() {
        for task in tasks { task.cancel() }
        (tasks, board) = ([], SearchBoard())
        asking += 1
    }

    private func change(_ asked: Int, _ apply: (inout SearchBoard) -> Void) {
        guard asked == asking else { return }
        var next = board
        apply(&next)
        guard next != board else { return }
        board = next
        arrivals += 1
    }
}
