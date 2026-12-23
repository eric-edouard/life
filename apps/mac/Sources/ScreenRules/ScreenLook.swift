import Foundation

/// What is true of the computer when `life-screen words` is about to look: any one of these and it looks at nothing.
public struct ScreenMoment {
    /// No key, click or scroll for this long is a computer nobody is using.
    public static let idleAfter = 60.0

    public var isLocked: Bool
    /// A password field has the keyboard (macOS' secure input), in any app.
    public var isSecureInput: Bool
    public var isDisplayAsleep: Bool
    public var isLowPower: Bool
    public var secondsSinceInput: Double

    public init(
        isLocked: Bool, isSecureInput: Bool, isDisplayAsleep: Bool, isLowPower: Bool, secondsSinceInput: Double
    ) {
        self.isLocked = isLocked
        self.isSecureInput = isSecureInput
        self.isDisplayAsleep = isDisplayAsleep
        self.isLowPower = isLowPower
        self.secondsSinceInput = secondsSinceInput
    }

    public var canLook: Bool {
        !isLocked && !isSecureInput && !isDisplayAsleep && !isLowPower && secondsSinceInput < Self.idleAfter
    }
}

/// The apps never looked at, each named by its bundle id (its helpers' too, `<id>.…`) or its name; the server gives them.
public struct ExcludedApps {
    private let named: [String]

    public init(_ named: [String]) { self.named = named.map { $0.lowercased() } }

    /// An app that says neither who it is nor its name is not looked at.
    public func holds(bundle: String?, name: String?) -> Bool {
        guard let bundle = bundle?.lowercased() else { return true }
        let name = name?.lowercased()
        return named.contains { bundle == $0 || bundle.hasPrefix($0 + ".") || name == $0 }
    }
}

/// Whether a window is worth reading: it changed since it was last read, and has settled. Judged on a small grey picture
/// of it, so a still window costs no text recognition.
public struct SettledWindows {
    /// A pixel this much lighter or darker has changed; a window with this many of them has. Measured on 13-point text
    /// (23 Dec 2026): a letter changes 3 of them, a line of 22 words 90. A count, as a share would miss a line in a large window.
    private static let pixelChange = 24
    private static let changedPixels = 20
    /// A window that never settles (a film, an animation) is read after this many looks all the same.
    private static let longestMoving = 5
    private static let mostWindows = 20

    private var read: [UInt32: [UInt8]] = [:]
    private var last: (window: UInt32, picture: [UInt8])?
    private var moving = 0

    public init() { /* Nothing seen yet. */  }

    /// One look at `window`; true when it is to be read now.
    public mutating func isDue(_ window: UInt32, _ picture: [UInt8]) -> Bool {
        let before = last
        last = (window, picture)
        if let done = read[window], !Self.differs(done, picture) {
            moving = 0
            return false
        }
        let isSettled = before.map { $0.window == window && !Self.differs($0.picture, picture) } ?? false
        moving = before?.window == window ? moving + 1 : 0
        guard isSettled || moving >= Self.longestMoving else { return false }
        moving = 0
        if read.count >= Self.mostWindows { read.removeAll() }
        read[window] = picture
        return true
    }

    static func differs(_ one: [UInt8], _ other: [UInt8]) -> Bool {
        guard one.count == other.count, !one.isEmpty else { return true }
        var changed = 0
        for index in one.indices where abs(Int(one[index]) - Int(other[index])) > pixelChange { changed += 1 }
        return changed >= changedPixels
    }
}

/// One line `life-screen words` writes: a window's words, or that it may not look.
public enum ScreenWordsLine {
    public struct Look: Encodable {
        public var app: String
        public var appName: String
        public var title: String
        public var lines: [String]

        public init(app: String, appName: String, title: String, lines: [String]) {
            self.app = app
            self.appName = appName
            self.title = title
            self.lines = lines
        }
    }
    public enum State: String, Encodable {
        case watching
        case notAllowed = "not-allowed"
    }
    private struct Said: Encodable { var state: State }

    public static func look(_ look: Look) throws -> Data { try line(look) }
    public static func state(_ state: State) throws -> Data { try line(Said(state: state)) }
    private static func line(_ value: some Encodable) throws -> Data {
        try JSONEncoder().encode(value) + Data("\n".utf8)
    }
}
