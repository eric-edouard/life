import Foundation
import LifeWire

/// A handed-over page as his computer streams it (`GET /browser-turn/stream`): its state when it changes, its pictures
/// while it moves. What he does still goes by `POST /browser-turn`, which alone says how the turn ended.
public enum BrowserTurnStream {
    public enum Heard: Equatable, Sendable {
        /// The page with no picture: that comes as a frame.
        case state(BrowserTurn.View)
        /// One JPEG.
        case frame(Data)
        /// The stream is over, not always the turn: another device of his may have opened the page.
        case ended(BrowserTurn.Answer)
    }

    /// Frames from bytes as they arrive: a length (4 bytes, big endian), a kind and a content.
    public struct Parser: Sendable {
        /// Past any picture of a page: no frame of Life's.
        static let longest = 8 * 1024 * 1024
        private static let head = 4
        private var bytes = Data()

        public init() { /* Starts between two frames. */  }

        /// How many more bytes the next step needs.
        var missing: Int {
            bytes.count < Self.head ? Self.head - bytes.count : max(Self.head + length - bytes.count, 1)
        }

        public mutating func take(_ data: Data) throws -> [Heard] {
            bytes.append(data)
            var heard: [Heard] = []
            while bytes.count >= Self.head {
                let length = length
                guard (1...Self.longest).contains(length) else { throw MCPError.failed("Not a frame of the page.") }
                guard bytes.count >= Self.head + length else { break }
                let frame = bytes.dropFirst(Self.head).prefix(length)
                if let one = try Self.heard(frame.first, Data(frame.dropFirst())) { heard.append(one) }
                bytes = Data(bytes.dropFirst(Self.head + length))
            }
            return heard
        }

        private var length: Int { bytes.prefix(Self.head).reduce(0) { $0 << 8 | Int($1) } }

        /// A kind of a later Life is skipped.
        private static func heard(_ kind: UInt8?, _ content: Data) throws -> Heard? {
            switch kind {
            case 1: .state(try JSONDecoder().decode(BrowserTurn.View.self, from: content))
            case 2: .frame(content)
            case 5: .ended(try JSONDecoder().decode(BrowserTurn.Answer.self, from: content))
            default: nil
            }
        }
    }
}

/// Keeps one page's stream open beside its looks. A drop opens it again, quietly: the looks carry the page meanwhile.
/// A computer that doesn't stream, or ended the stream, is not asked again until the page is next followed.
@preconcurrency @MainActor public final class BrowserTurnLive {
    public typealias Open =
        @MainActor (@escaping @Sendable (BrowserTurnStream.Heard) -> Void) async throws -> Void

    /// The stream carries the page now: the looks only check on it.
    public private(set) var isLive = false
    /// How much was heard so far, for a look to know whether the page moved on while it was away.
    public private(set) var heardCount = 0
    private let again: Duration
    private var reading: Task<Void, any Error>?
    /// The latest `run`: an earlier one still letting go changes nothing.
    private var round = 0

    public init(again: Duration = .seconds(2)) { self.again = again }

    /// Streams until the caller's task ends, the stream says it is over, or his computer can't stream.
    @preconcurrency public func run(_ open: @escaping Open, hear: @MainActor (BrowserTurnStream.Heard) -> Void) async {
        round += 1
        let mine = round
        var silent = 0
        while !Task.isCancelled, mine == round {
            let before = heardCount
            let isWorthAgain = await connect(open, mine, hear)
            guard mine == round else { return }
            isLive = false
            guard isWorthAgain, !Task.isCancelled else { return }
            silent = heardCount == before ? min(silent + 1, Self.mostWaits) : 1
            do { try await Task.sleep(for: again * silent) } catch { return }
        }
    }

    /// A look found no way to his computer: what is open is dead, whatever it says.
    public func drop() {
        isLive = false
        reading?.cancel()
    }

    private static let mostWaits = 15

    /// Whether to open it again once it is over.
    private func connect(
        _ open: @escaping Open, _ mine: Int, _ hear: @MainActor (BrowserTurnStream.Heard) -> Void
    ) async -> Bool {
        let (heard, feed) = AsyncStream.makeStream(of: BrowserTurnStream.Heard.self)
        let reading = Task {
            defer { feed.finish() }
            try await open { feed.yield($0) }
        }
        self.reading = reading
        return await withTaskCancellationHandler {
            for await one in heard {
                guard mine == round, !Task.isCancelled, !reading.isCancelled else { break }
                heardCount += 1
                if case .ended = one {
                    isLive = false
                    reading.cancel()
                    hear(one)
                    return false
                }
                isLive = true
                hear(one)
            }
            do { try await reading.value } catch { return !BrowserTurn.endsTurn(MCPError.of(error)) }
            return true
        } onCancel: {
            reading.cancel()
        }
    }
}
