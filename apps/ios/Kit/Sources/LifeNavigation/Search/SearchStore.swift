import Foundation
import LifeWire
import Observation

/// Runs Search: every read at once, a moment after his last letter, each shown as it answers. An answer to words he typed
/// past, or to an earlier asking of the same words, changes nothing.
@preconcurrency @MainActor @Observable
public final class SearchStore {
    /// What this phone holds that matches the words.
    public typealias Held = @Sendable (_ words: String) async -> [SearchFind]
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

    /// The words in the field, kept with what they found.
    public var query = ""
    public private(set) var board = SearchBoard()
    /// Moves with each answer, never with his typing: what eases in.
    public private(set) var arrivals = 0
    private let waits: Waits
    private var asking = 0
    /// How many times it started over: nothing looked up before the last one counts.
    private var startOvers = 0
    private var tasks: [Task<Void, Never>] = []
    /// Looking through what this phone holds for his newest words. What is up stays until it is done.
    private var looking: Task<Void, Never>?
    /// What this phone holds now, to look through again for his words as Life's memory spells them.
    private var held: Held?

    public init(waits: Waits = Waits()) { self.waits = waits }

    /// Searches `raw` once `held` looked through what this phone holds, away from the main thread.
    public func search(
        _ raw: String, held: @escaping Held, isOutOfReach: Bool, directory: SearchBoard.Directory = .here,
        isRetry: Bool = false, read: @escaping Read
    ) {
        looking?.cancel()
        self.held = held
        let start = { [weak self] (local: [SearchFind]) in
            self?.search(
                raw, local: local, isOutOfReach: isOutOfReach, directory: directory, isRetry: isRetry, read: read)
        }
        guard !GlobalSearch.tokens(of: raw).isEmpty else {
            start([])
            return
        }
        looking = Task {
            let local = await held(raw)
            if !Task.isCancelled { start(local) }
        }
    }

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
                        var found = await Self.found(in: reply, words: words)
                        if let spelled = reply.spelled, let held = self?.held { found.local = await held(spelled) }
                        self?.change(asked) { [found] in $0.receive(found, for: tier) }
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

    /// Everyone in his life was read: `held` looks again.
    public func directoryRead(_ held: @escaping Held) {
        self.held = held
        Task { [looking, startOvers] in
            await looking?.value
            guard startOvers == self.startOvers else { return }
            let asked = asking
            let local = await held(board.words)
            let spelled = board.spelled.isEmpty ? [] : await held(board.spelled.joined(separator: " "))
            change(asked) { $0.receiveDirectory(local, spelled: spelled) }
        }
    }

    /// Reads everyone in his life: `directoryRead` follows when `read` finds them, else the search says who it missed.
    @preconcurrency public func readDirectory(_ read: @escaping @MainActor () async -> Bool) {
        Task { [startOvers] in
            guard await !read() else { return }
            await looking?.value
            guard startOvers == self.startOvers else { return }
            change(asking) { $0.missDirectory() }
        }
    }

    /// Each hit's row, its words cut to the match, made away from the main thread.
    @concurrent nonisolated private static func found(in reply: PhoneSearchReply, words: String) async -> SearchFound {
        SearchFound(reply, tokens: GlobalSearch.tokens(of: words))
    }

    /// Forgets his words and everything found: he hid something, or it is another Life's.
    public func startOver() {
        looking?.cancel()
        for task in tasks { task.cancel() }
        (tasks, board, query, held) = ([], SearchBoard(), "", nil)
        asking += 1
        startOvers += 1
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
