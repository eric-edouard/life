import Foundation
import LifeWire

/// "Move to a new phone": this phone shows the code that pairs the new one, and notices when it is used.
public struct NewPhoneStage: Hashable, Sendable {
    public enum State: Hashable, Sendable {
        case start, code, ranOut
        /// A newer code was made somewhere else, so this one no longer works.
        case replaced
        /// Too many wrong tries: this one no longer works.
        case wrongTries
        /// His computer says this very code was used.
        case paired
    }

    public static let name = "Move to a new phone"

    public let state: State

    /// - Parameters:
    ///   - codeEnds: when the code this phone asked for runs out; nil when it asked for none.
    ///   - isShowing: the code itself is still here. Once he left the app it is gone, and only its end is known.
    public init(view: SettingsView?, codeEnds: Date?, isShowing: Bool, now: Date) {
        guard let codeEnds else {
            state = .start
            return
        }
        // A code works before anything of Settings was read: then only its own end is known.
        let code = view.map { ConnectAppStage(view: $0, codeEnds: codeEnds, now: now).state }
        state =
            switch code ?? (now >= codeEnds ? .ranOut : .code) {
            case .connected: .paired
            case .code: isShowing ? .code : .start
            case .ranOut: .ranOut
            case .replaced: .replaced
            case .wrongTries: .wrongTries
            case .noAddress, .start: .start
            }
    }

    public var title: String {
        switch state {
        case .start: "Bring Life to your new phone"
        case .code: "Scan this with your new phone"
        case .ranOut: "The code ran out"
        case .replaced: "A newer code was made"
        case .wrongTries: "Too many wrong tries"
        case .paired: "Your new phone is paired"
        }
    }

    public var lead: String {
        switch state {
        case .start: "Install Life on it first. This phone then shows the code that pairs it."
        case .code: "Open Life there and scan. Works once, for 5 minutes."
        case .ranOut: "Codes work for 5 minutes."
        case .replaced: "Only the newest one works."
        case .wrongTries: "This code no longer works. Get a new one."
        case .paired: "Saved logins, cards and your computer’s password stay on this phone."
        }
    }

    /// Nil: there is nothing to tap while the code shows.
    public var button: String? {
        switch state {
        case .start: "Show the code"
        case .code: nil
        case .ranOut, .replaced, .wrongTries: "Show a new code"
        case .paired: "Done"
        }
    }
}

/// The code its page holds. Leaving the app ends it, one still on its way included: coming back never brings it, only
/// asking again.
public struct NewPhoneCodeHeld: Equatable, Sendable {
    public private(set) var link: String?
    private var hasLeft = false

    public init() {}

    public mutating func ask() { (link, hasLeft) = (nil, false) }
    public mutating func leave() { (link, hasLeft) = (nil, true) }
    public mutating func receive(_ made: String) { link = hasLeft ? nil : made }
    public mutating func drop() { link = nil }
}
