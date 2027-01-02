import CaptureTypes
import PendantProtocol

/// Pairing a pendant as its page draws it: one light, one sentence, three steps and one button. Settings and the first
/// setup can both draw it.
public struct PendantPairStage: Equatable, Sendable {
    public enum State: Equatable, Sendable {
        /// He hasn't asked to pair yet.
        case start
        case looking
        /// Several heard: he picks his.
        case choosing([DiscoveredPendant])
        /// `isAsked`: this iPhone is showing its pairing request now.
        case found(isAsked: Bool)
        case paired
        case noneFound, bluetoothOff, notAllowed, restricted, noAnswer
        /// What no picture shows, in the words of `PendantPairing.Failure`.
        case failed(String)
    }

    public let state: State
    /// Nil: nothing says yet which model it is.
    public let kind: DeviceKind?

    public init(_ state: State, kind: DeviceKind? = nil) { (self.state, self.kind) = (state, kind) }

    public init(phase: PendantPairing, failure: PendantPairing.Failure?, isAsked: Bool, kind: DeviceKind?) {
        self.kind = kind
        state =
            switch phase {
            case .looking: .looking
            case .choosing(let heard): .choosing(heard)
            case .pairing: .found(isAsked: isAsked)
            case .paired: .paired
            case .failed(let words):
                switch failure {
                case .scanTimedOut, .nothingAnswered: .noneFound
                case .bluetoothOff: .bluetoothOff
                case .bluetoothUnauthorized: .notAllowed
                case .bluetoothRestricted: .restricted
                case .busyElsewhere: .noAnswer
                case .bluetoothUnsupported, .didNotPair, .firmwareTooOld, nil: .failed(words)
                }
            }
    }

    public var title: String {
        switch state {
        case .start: "Pair your pendant"
        case .looking: "Looking nearby"
        case .choosing: "Which one is yours?"
        case .found: "Found one"
        case .paired: "Your pendant is paired"
        case .noneFound: "No pendant found"
        case .bluetoothOff: "Bluetooth is off"
        case .notAllowed, .restricted: "Life can’t use Bluetooth"
        case .noAnswer: "It didn’t answer"
        case .failed: "Not paired"
        }
    }

    public var lead: String {
        switch state {
        case .start: "It records, and Life remembers what was said around you."
        case .looking: "Keep it close."
        case .choosing: "Hold yours next to the phone."
        case .found(let isAsked):
            // Not every pendant makes the iPhone ask.
            isAsked ? "Your iPhone asks to pair. Is it yours?" : "Your iPhone may ask to pair. Is it yours?"
        case .paired: "It syncs by itself whenever it’s near."
        case .noneFound: "Is it charged and close? Its light says if it’s ready."
        case .bluetoothOff: "Turn on Bluetooth on this iPhone. Life then looks by itself."
        case .notAllowed: "Allow Bluetooth for Life in your iPhone’s settings."
        case .restricted: PendantPairing.Failure.bluetoothRestricted.words
        case .noAnswer: "Another app may hold it. Close that connection and try again."
        case .failed(let words): words
        }
    }

    /// Nil: his pick is the way on, or nothing here can mend it.
    public var button: String? {
        switch state {
        case .start: "Pair a pendant"
        case .looking: "Looking"
        case .choosing, .restricted: nil
        case .found: "Pairing"
        case .paired: "Done"
        case .noneFound: "Look again"
        case .bluetoothOff: "Waiting for Bluetooth"
        case .notAllowed: "Open phone settings"
        case .noAnswer, .failed: "Try again"
        }
    }

    public var isBusy: Bool {
        switch state {
        case .looking, .found, .bluetoothOff: true
        default: false
        }
    }

    /// Whether another look could end otherwise.
    public var canRetry: Bool {
        switch state {
        case .noneFound, .noAnswer, .failed: true
        default: false
        }
    }

    /// How many of the three steps are behind him; nil: no steps to show.
    public var stepsDone: Int? {
        switch state {
        case .start, .looking: 0
        case .found: 1
        default: nil
        }
    }

    public static let steps = [
        "Hold it close to this iPhone", "Tap Pair when your iPhone asks", "The first recordings come in",
    ]

    /// What its light says once it can be paired. With no model known, both are named: neither is guessed.
    public var readyLight: String {
        switch kind {
        case .limitless: "Its light is steady blue when it’s ready"
        case .omi: "Its light is steady red when it’s ready"
        case nil: "Ready when its light is steady blue on a Limitless, steady red on an Omi"
        }
    }

    /// The drawn pendant's light: what his would show at this point; nil: dark.
    public var light: PendantLight.Colour? {
        switch state {
        case .start, .looking, .choosing: kind == .omi ? .red : .blue
        case .found, .paired: kind == .omi ? .blue : .white
        case .noneFound, .bluetoothOff, .notAllowed, .restricted, .noAnswer, .failed: nil
        }
    }
}
