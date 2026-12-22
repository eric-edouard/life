import Foundation

/// How much picture may be on its way to the phone: at most about half a second of it, so what he sees is never old. The
/// phone's acknowledgements say how long a picture took; a queue building on a slow link shrinks the window, room grows
/// it back. A blocked stdout says nothing: megabytes are buffered before one blocks. Times are seconds, any origin.
public struct PictureFlow: Sendable {
    /// Half a second at 4 Mbit/s, the most a view takes; and the least that still moves.
    static let most = 250_000
    static let least = 12_000
    /// A queue longer than this shrinks the window; one shorter than half of it may grow.
    private static let longestQueue = 0.3

    private var waiting: [(seq: UInt32, bytes: Int, at: Double)] = []
    private var window = Self.most / 2
    private var wasHeldBack = false
    /// The link's own delay: the quickest acknowledgement, let up slowly as he moves to another network.
    private var quickest: Double?
    private var shrinksAgainAt = 0.0

    public init() { /* A view starts with nothing on its way. */  }

    public var bitsPerSecond: Int { window * 2 * 8 }

    /// Whether the next picture may be made now; a no is remembered until the next acknowledgement.
    public mutating func hasRoom() -> Bool {
        guard waiting.reduce(0, { $0 + $1.bytes }) < window else {
            wasHeldBack = true
            return false
        }
        return true
    }

    public mutating func sent(_ seq: UInt32, bytes: Int, at now: Double) { waiting.append((seq, bytes, now)) }

    /// The phone took every picture up to `seq`.
    public mutating func acknowledged(_ seq: UInt32, at now: Double) {
        guard let newest = waiting.last(where: { $0.seq <= seq }) else { return }
        waiting.removeAll { $0.seq <= seq }
        let age = now - newest.at
        let least = min(age, (quickest ?? age) + 0.002)
        quickest = least
        let queue = age - least
        if queue > Self.longestQueue {
            // Once per round: what is already on its way was sent under the old window.
            if now >= shrinksAgainAt {
                window = max(Self.least, window * 6 / 10)
                shrinksAgainAt = now + age
            }
        } else if queue < Self.longestQueue / 2, wasHeldBack {
            window = min(Self.most, window + window / 10)
        }
        wasHeldBack = false
    }
}
