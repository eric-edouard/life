import Foundation
import LifeWire
import Observation

/// His computer's latest screen for Settings > Computer, kept in memory alone: one still at a time while `watch` runs,
/// which is only while that page is in front.
@preconcurrency @MainActor @Observable public final class ComputerStills {
    /// What the page knows of the computer, apart from its stills. Nil is unknown.
    public struct Known: Equatable, Sendable {
        /// False: it sleeps.
        public var isAwake: Bool?
        public var isLocked: Bool?
        /// The phone finds no way to it now.
        public var isOutOfReach: Bool
        /// "Screen on your phone".
        public var isOn: Bool?
        /// A Mac: Windows gives no stills.
        public var givesStills: Bool

        public init(
            isAwake: Bool? = nil, isLocked: Bool? = nil, isOutOfReach: Bool = false, isOn: Bool? = nil,
            givesStills: Bool = false
        ) {
            (self.isAwake, self.isLocked, self.isOutOfReach) = (isAwake, isLocked, isOutOfReach)
            (self.isOn, self.givesStills) = (isOn, givesStills)
        }

        /// Out of reach, it still may: only a switch turned off or sleep ends it.
        public var mayShow: Bool { isOn == true && givesStills && isAwake != false }
    }

    /// What the drawn laptop shows: an old picture always says when, and nothing is guessed.
    public enum Shown: Equatable, Sendable {
        case live
        /// Asked for, nothing yet.
        case first
        /// The link or the last asking failed; nil when nothing came this visit.
        case lost(lastSeen: Date?)
        case locked, asleep, displayOff, off, notAllowed
        /// On, from a computer that gives no stills.
        case drawn
        case unknown
    }

    /// The last still of this visit, a JPEG.
    public private(set) var picture: Data?
    /// The one before it, which a new one fades in over.
    public private(set) var before: Data?
    /// When `picture` came.
    public private(set) var seenAt: Date?
    /// The next one failed: `picture` is older than it should be.
    public private(set) var isOld = false
    /// Why the computer gave none, the last time it was asked.
    public private(set) var why: ComputerScreen.Ending?

    /// From one still's answer to the next one's asking.
    private static let every = Duration.seconds(5)
    /// After a refusal or a failure.
    private static let retryAfter = Duration.seconds(15)

    @ObservationIgnored private let wait: @Sendable (Duration) async throws -> Void
    @ObservationIgnored private let now: @Sendable () -> Date

    @preconcurrency
    public init(
        wait: @escaping @Sendable (Duration) async throws -> Void = { try await Task.sleep(for: $0) },
        now: @escaping @Sendable () -> Date = { Date() }
    ) {
        (self.wait, self.now) = (wait, now)
    }

    public func shown(_ known: Known) -> Shown {
        if known.isAwake == false { return .asleep }
        if known.isOutOfReach { return .lost(lastSeen: seenAt) }
        guard known.isAwake == true else { return .unknown }
        if known.isLocked == true || why == .locked { return .locked }
        guard let isOn = known.isOn else { return .drawn }
        guard isOn, why != .off else { return .off }
        guard known.givesStills else { return .drawn }
        switch why {
        case .permission: return .notAllowed
        case .noDisplay: return .displayOff
        case nil: return isOld ? .lost(lastSeen: seenAt) : picture == nil ? .first : .live
        default: return .drawn
        }
    }

    /// Asks again and again until its task is cancelled, or the computer's answer can't change by asking.
    public func watch(_ api: any ComputerScreenLifeAPI) async {
        while !Task.isCancelled {
            let still = try? await api.readComputerStill()
            guard !Task.isCancelled else { return }
            take(still)
            guard why != .off, why != .unsupported else { return }
            do { try await wait(isOld || why != nil ? Self.retryAfter : Self.every) } catch { return }
        }
    }

    /// Leaving the app: nothing of his screen stays, in its switcher either.
    public func forget() { (picture, before, seenAt, isOld, why) = (nil, nil, nil, false, nil) }

    /// The page learned more: turned off or asleep, what the screen showed goes and never comes back as if it were new.
    public func learn(_ known: Known) {
        if !known.mayShow { forget() }
    }

    private func take(_ still: ComputerScreen.Still?) {
        switch still {
        case .picture(let jpeg): (before, picture, seenAt, isOld, why) = (picture, jpeg, now(), false, nil)
        case nil, .nothing(.failed): (isOld, why) = (true, nil)
        // Locked, asleep, off or not allowed: what it showed before is not what it shows now.
        case .nothing(let ending): (picture, before, seenAt, isOld, why) = (nil, nil, nil, false, ending)
        }
    }
}
