/// Whose turn it is to be encoded, one picture at a time: whether the phone is owed one, and whether it must be whole.
public struct PictureTurn: Sendable {
    /// The phone has yet to be sent the newest picture.
    private var isOwed = false
    private var wantsWhole = true
    private var isEncoding = false
    /// The picture being encoded was to be whole.
    private var isWhole = false

    public init() { /* The first picture is whole. */  }

    public mutating func owe() { isOwed = true }
    public mutating func wantWhole() { wantsWhole = true }
    /// Another display or size: nothing is left of the encoding before it.
    public mutating func restart() { self = Self() }

    /// Whether a picture may be encoded now; the caller asks for room on the link too.
    public var isReady: Bool { isOwed && !isEncoding }

    /// Takes the turn: true when this picture must be whole.
    public mutating func start() -> Bool {
        (isWhole, wantsWhole) = (wantsWhole, false)
        (isOwed, isEncoding) = (false, true)
        return isWhole
    }

    public mutating func encoded() { isEncoding = false }

    /// The encoder gave this one up to keep to its bit rate: still owed, and whole if it was to be, but only with the
    /// next picture, beat or word from the phone, never at once.
    public mutating func dropped() {
        if isWhole { wantsWhole = true }
        (isOwed, isEncoding) = (true, false)
    }
}
