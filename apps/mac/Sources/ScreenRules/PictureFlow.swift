import Foundation

/// How much picture may be on its way to the phone, so what he sees is never old, and what that allows of its size and
/// pace. The phone's acknowledgements say how long a picture took; a queue building on a slow link shrinks the window,
/// room grows it back. A blocked stdout says nothing: megabytes are buffered before one blocks. Times are seconds, any
/// origin. Through a relay (`isDirect` false, until the server says otherwise) a view takes no more than 4 Mbit/s: the
/// relay carries every byte.
public struct PictureFlow: Sendable {
    /// Half a second at 4 Mbit/s through a relay and at 12 Mbit/s direct; and the least that still moves.
    static let most = 250_000
    static let mostDirect = 750_000
    static let least = 12_000
    /// A queue longer than this shrinks the window; one shorter than half of it may grow.
    private static let longestQueue = 0.3
    /// The window below which a smaller picture reads better, and the one that brings the finer one back.
    private static let coarseBelow = 62_500
    private static let fineFrom = 125_000

    private var waiting: [(seq: UInt32, bytes: Int, at: Double)] = []
    private var window = Self.most / 2
    private var wasHeldBack = false
    /// The link's own delay: the quickest acknowledgement, let up slowly as he moves to another network.
    private var quickest: Double?
    private var shrinksAgainAt = 0.0
    /// What the phone took in the last second, and what was sent since its last word: what the link carries and whether
    /// the pictures use what they are allowed.
    private var taken: [(at: Double, bytes: Int)] = []
    private var sentSince = 0
    private var heardAt: Double?
    private var isFine = true

    /// The phone reaches this computer with nothing in between.
    public var isDirect = false { didSet { if !isDirect { window = min(window, Self.most) } } }

    public init() { /* A view starts with nothing on its way. */  }

    public var bitsPerSecond: Int { window * 2 * 8 }
    /// Whether the encoder is told `wanted` over the rate it has: any step down, so a lower ceiling always holds, and a
    /// step up only past a tenth.
    public static func isWorthSetting(_ wanted: Int, over set: Int) -> Bool {
        wanted < set || (wanted - set) * 10 > set
    }
    /// The longest side of a picture, in pixels.
    public var longestSide: Int { isDirect && isFine ? 2560 : 1920 }
    /// 60 once the link carries twice the starting rate, so each picture keeps its share.
    public var picturesASecond: Int { isDirect && window >= Self.most ? 60 : 30 }

    /// Whether the next picture may be made at `now`.
    public mutating func hasRoom(at now: Double) -> Bool {
        // Nothing heard of the oldest for longer than this link takes: a fast link that just turned slow gets no more.
        if isDirect, let oldest = waiting.first, now - oldest.at > 2 * (quickest ?? 1) + 0.35 { return false }
        guard waiting.reduce(0, { $0 + $1.bytes }) < window else {
            // Remembered until the next acknowledgement.
            wasHeldBack = true
            return false
        }
        return true
    }

    public mutating func sent(_ seq: UInt32, bytes: Int, at now: Double) {
        waiting.append((seq, bytes, now))
        sentSince += bytes
    }

    /// The phone took every picture up to `seq`.
    public mutating func acknowledged(_ seq: UInt32, at now: Double) {
        guard let newest = waiting.last(where: { $0.seq <= seq }) else { return }
        taken.append((now, waiting.filter { $0.seq <= seq }.reduce(0) { $0 + $1.bytes }))
        taken.removeAll { now - $0.at > 1 }
        waiting.removeAll { $0.seq <= seq }
        let age = now - newest.at
        let least = min(age, (quickest ?? age) + 0.002)
        quickest = least
        let queue = age - least
        // Half of what is allowed, counted a second as `bitsPerSecond` is.
        let isUsed = heardAt.map { Double(sentSince) > Double(window) * (now - $0) } ?? false
        (heardAt, sentSince) = (now, 0)
        if queue > Self.longestQueue {
            // Once per round: what is already on its way was sent under the old window.
            if now >= shrinksAgainAt {
                window = max(Self.least, min(window * 6 / 10, carried(at: now)))
                shrinksAgainAt = now + age
            }
        } else if queue < Self.longestQueue / 2, wasHeldBack || (isDirect && isUsed) {
            window = min(isDirect ? Self.mostDirect : Self.most, window + window / 10)
        }
        wasHeldBack = false
        if window < Self.coarseBelow { isFine = false } else if window >= Self.fineFrom { isFine = true }
    }

    /// The window for four fifths of what the phone took over the last second; through a relay, no say.
    private func carried(at now: Double) -> Int {
        guard isDirect, let first = taken.first, now - first.at > 0.2 else { return .max }
        let bytes = taken.dropFirst().reduce(0) { $0 + $1.bytes }
        return Int(Double(bytes) / (now - first.at) * 0.4)
    }
}
