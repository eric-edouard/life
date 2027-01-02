import CaptureTypes
import Foundation
import PendantProtocol

/// One light a pendant shows, in its maker's words: its colours and how they show, what it means, what to do. Each
/// model's table is the one source the light guide and every hint read.
///
/// Limitless: its help centre (`docs/voice/pendant.md`, "Button and lights"). Omi CV1: firmware 3.0.26's source
/// (`set_led_state` in `main.c`, ticking once a second; `safe_mode.c`; `feedback.c`), not yet checked on a device.
public struct PendantLight: Sendable, Equatable, Identifiable {
    /// A light's colour, named: every place it shows also says it in words.
    public enum Colour: String, Sendable, CaseIterable {
        case white, orange, green, blue, purple, red
    }

    /// How the light shows over time: steps that repeat, each one colour (an index in `colours`) or dark (`nil`), or
    /// a red that breathes.
    public enum Pattern: Sendable, Equatable {
        case steps([Step])
        case breathing(period: TimeInterval)

        public struct Step: Sendable, Equatable {
            public var colour: Int?
            public var seconds: TimeInterval
        }

        static let steady = Pattern.steps([Step(colour: 0, seconds: 1)])
        static let dark = Pattern.steps([Step(colour: nil, seconds: 1)])
        static func alternating(every seconds: TimeInterval) -> Pattern {
            .steps([Step(colour: 0, seconds: seconds), Step(colour: 1, seconds: seconds)])
        }
        /// `count` blinks of `on` seconds every `every`, then dark until the cycle ends.
        static func blinks(_ count: Int, on: TimeInterval, every: TimeInterval, cycle: TimeInterval) -> Pattern {
            let blinks = (0..<count).flatMap { _ in
                [Step(colour: 0, seconds: on), Step(colour: nil, seconds: every - on)]
            }
            return .steps(blinks + [Step(colour: nil, seconds: cycle - every * Double(count))])
        }
    }

    public let id: String
    public let colours: [Colour]
    public let pattern: Pattern
    /// Its colours and rhythm in two or three words, so it is told apart without watching it.
    public let name: String
    /// What it looks like, colours in words.
    public let looks: String
    public let means: String
    /// What to do about it; nil when nothing needs doing.
    public let todo: String?
    /// Shown under "When something’s wrong".
    public let isProblem: Bool

    /// What is lit at `time` (seconds), and how brightly, 0...1; nil is dark. A nil `time` is a still frame: the
    /// first colour fully on (Reduce Motion).
    public func lit(at time: TimeInterval?) -> (colour: Colour, level: Double)? {
        guard let first = colours.first else { return nil }
        guard let time else { return (first, 1) }
        switch pattern {
        case .breathing(let period):
            return (first, 0.08 + 0.92 * (0.5 - 0.5 * cos(time * 2 * .pi / period)))
        case .steps(let steps):
            let cycle = steps.reduce(0) { $0 + $1.seconds }
            var phase = time.truncatingRemainder(dividingBy: cycle)
            for step in steps {
                if phase < step.seconds { return step.colour.map { (colours[$0], 1) } }
                phase -= step.seconds
            }
            return nil
        }
    }
}

extension PendantLight {
    /// The rhythm held still, for Reduce Motion: one mark for each blink.
    public enum StillMark: Equatable, Sendable {
        case none, steady
        /// One short flash, then a long wait.
        case spark
        case blinks(Int)
        /// Blinks too fast to count.
        case fast
        /// Two colours, half and half.
        case halves
        case breath
    }

    public var stillMark: StillMark {
        if colours.isEmpty { return .none }
        if colours.count > 1 { return .halves }
        guard case .steps(let steps) = pattern else { return .breath }
        let lit = steps.filter { $0.colour != nil }
        if lit.count > 1 { return .blinks(lit.count) }
        if steps.reduce(0, { $0 + $1.seconds }) < 0.2 { return .fast }
        if (lit.first?.seconds ?? 1) < 0.5 { return .spark }
        return lit.count == steps.count ? .steady : .blinks(1)
    }
}

// MARK: The tables

extension PendantLight {
    /// Every light of one model, the usual ones first.
    public static func all(_ kind: DeviceKind) -> [PendantLight] {
        switch kind {
        case .limitless: limitless
        case .omi: omi
        }
    }

    static let limitless: [PendantLight] = [
        PendantLight(
            id: "recording", colours: [.white], pattern: .steady, name: "White", looks: "Steady white",
            means: "Recording",
            todo: nil, isProblem: false),
        PendantLight(
            id: "charging", colours: [.white, .orange], pattern: .alternating(every: 1.2), name: "White, orange",
            looks: "White, then orange",
            means: "Recording while charging", todo: nil, isProblem: false),
        PendantLight(
            id: "charged", colours: [.white, .green], pattern: .alternating(every: 1.2), name: "White, green",
            looks: "White, then green",
            means: "Recording, fully charged", todo: nil, isProblem: false),
        PendantLight(
            id: "readyToPair", colours: [.blue], pattern: .steady, name: "Blue", looks: "Steady blue",
            means: "Ready to pair",
            todo: nil, isProblem: false),
        PendantLight(
            id: "clock", colours: [.red], pattern: .blinks(3, on: 0.25, every: 0.5, cycle: 3.2),
            name: "3 red blinks", looks: "3 red blinks, repeating", means: "Its clock needs setting",
            todo: "Connect it to this phone: Life sets it.", isProblem: true),
        PendantLight(
            id: "storageFull", colours: [.red], pattern: .blinks(10, on: 0.15, every: 0.3, cycle: 4.6),
            name: "10 red blinks", looks: "10 red blinks, repeating", means: "Storage full, not recording",
            todo: "Keep it near this phone until it syncs fully.", isProblem: true),
        PendantLight(
            id: "temperature", colours: [.red], pattern: .blinks(4, on: 0.18, every: 0.36, cycle: 5),
            name: "4 red blinks", looks: "4 red blinks every 5 seconds", means: "Too hot or too cold",
            todo: "Bring it back to room temperature.", isProblem: true),
        PendantLight(
            id: "microphone", colours: [.red], pattern: .breathing(period: 3), name: "Breathing red",
            looks: "Breathing red",
            means: "Its microphone didn’t start", todo: "Restart it.", isProblem: true),
        PendantLight(
            id: "startUp", colours: [.red], pattern: .blinks(1, on: 0.06, every: 0.12, cycle: 0.12),
            name: "Very fast red", looks: "Very fast red", means: "It failed to start",
            todo: "Hold its button until red, release, then hold again until it goes off.", isProblem: true),
        PendantLight(
            id: "recovery", colours: [.red], pattern: .steady, name: "Red", looks: "Steady red off the charger",
            means: "Recovery mode",
            todo: "Hold its button 10 seconds or more, until the light goes off. Then press it once.", isProblem: true),
        PendantLight(
            id: "factoryReset", colours: [.purple], pattern: .steady, name: "Purple", looks: "Steady purple",
            means: "Factory reset", todo: "It erases audio not synced yet.", isProblem: true),
    ]

    /// The firmware ticks once a second: a blink is one second on, one off.
    static let omi: [PendantLight] = [
        PendantLight(
            id: "connected", colours: [.blue], pattern: .steady, name: "Blue", looks: "Steady blue",
            means: "Connected to a phone",
            todo: nil, isProblem: false),
        PendantLight(
            id: "notConnected", colours: [.red], pattern: .steady, name: "Red", looks: "Steady red",
            means: "On, not connected",
            todo:
                "Normal between syncs. Steady red on its dock with no green means it isn’t detecting power; check the dock or restart it.",
            isProblem: false),
        PendantLight(
            id: "clock", colours: [.red], pattern: .blinks(1, on: 1, every: 2, cycle: 2),
            name: "Slow red blink", looks: "Red for a second, then dark or blue for a second",
            means: "Waiting for its clock",
            todo: "Keep it near your phone. Life sets the clock when it connects.", isProblem: false),
        PendantLight(
            id: "charging", colours: [.green, .red], pattern: .alternating(every: 1),
            name: "Green, red", looks: "Green, then red or blue, each second", means: "Charging", todo: nil,
            isProblem: false),
        PendantLight(
            id: "charged", colours: [.green], pattern: .steady, name: "Green", looks: "Steady green",
            means: "Nearly full, on its charger", todo: nil, isProblem: false),
        PendantLight(
            id: "off", colours: [], pattern: .dark, name: "No light", looks: "No light", means: "Off, or empty",
            todo: "Charge it, then press its button.", isProblem: false),
        PendantLight(
            id: "safeMode", colours: [.red], pattern: .blinks(1, on: 0.05, every: 1, cycle: 1),
            name: "Short red flash", looks: "A short red flash each second", means: "Safe mode, after a crash",
            todo: "Hold its button 3 seconds to switch it off, then turn it on.", isProblem: true),
        PendantLight(
            id: "startUp", colours: [.red, .purple],
            pattern: .steps([
                .init(colour: 0, seconds: 0.3), .init(colour: nil, seconds: 0.5), .init(colour: 1, seconds: 0.3),
                .init(colour: nil, seconds: 0.2), .init(colour: 1, seconds: 0.3), .init(colour: nil, seconds: 1.2),
            ]),
            name: "Red, purple", looks: "As it starts, a red flash, then blinks in another colour, like purple",
            means: "A part of it failed to start",
            todo: "Contact Omi support.", isProblem: true),
    ]
}

// MARK: Hints

extension PendantLight {
    /// Where the light decides the next step, so a one-line hint shows: while pairing, and on the Pendant screen's
    /// problems. Never on a healthy pendant.
    public enum Moment: Sendable, CaseIterable {
        /// Pairing, looking: what it should show to be found.
        case looking
        /// Several heard: how its light tells his from another.
        case choosing
        /// Found one, waiting for it to pair.
        case found
        case notConnected
        case notAnswering
        case busyElsewhere
        case storageFull

        public init?(_ pairing: PendantPairing) {
            switch pairing {
            case .looking: self = .looking
            case .choosing: self = .choosing
            case .pairing: self = .found
            case .paired, .failed: return nil
            }
        }

        public init?(_ condition: CaptureCondition) {
            switch condition {
            case .noPendantFound, .outOfReach: self = .notConnected
            case .noReply, .notReady, .staleTelemetry: self = .notAnswering
            case .busyElsewhere: self = .busyElsewhere
            case .pendantStorageFull: self = .storageFull
            default: return nil
            }
        }
    }

    /// The one line its light says at `moment`; nil where this model's light says nothing about it.
    public static func hint(_ moment: Moment, kind: DeviceKind?) -> String? {
        switch kind {
        case nil: nil
        case .omi: omiHint(moment)
        case .limitless: limitlessHint(moment)
        }
    }

    private static func omiHint(_ moment: Moment) -> String? {
        switch moment {
        case .looking:
            "Steady red or flashing green on its dock means Omi is ready. Blinking red slowly? Keep it close. Life sets its clock when it connects. No light? Press its button or set it on its dock."
        case .choosing: "They all show red until one connects. Pick one: if it’s yours, its light turns blue."
        case .found:
            "Blue means Omi has a connection. If this iPhone is still waiting, turn off Bluetooth in Settings on your old phone. Red is normal between syncs."
        case .notConnected: "Red on it: on, not connected. Blue: another phone holds it. No light: it’s off or flat."
        case .notAnswering:
            "A short red flash each second means safe mode: hold its button 3 seconds, then turn it on."
        case .busyElsewhere:
            "Steady red is normal between syncs. If it stays blue while Life is disconnected, another app may be connected."
        case .storageFull: nil
        }
    }

    private static func limitlessHint(_ moment: Moment) -> String? {
        switch moment {
        case .looking:
            "Its light should be steady blue: ready to pair. Steady red off the charger? Hold its button until it goes off."
        case .choosing: "Only one showing steady blue is ready to pair."
        case .found: "Steady blue means it’s waiting to pair. It turns white once it records."
        case .notConnected:
            "White on it means it records. Steady red off the charger? Hold its button until it goes off."
        case .notAnswering:
            "Breathing red on it: restart it. Very fast red: it failed to start. Steady red off the charger? Hold its button until it goes off."
        case .busyElsewhere: "White on it means it keeps recording meanwhile."
        case .storageFull: "10 red blinks, repeating: storage full. It records again once synced."
        }
    }
}
