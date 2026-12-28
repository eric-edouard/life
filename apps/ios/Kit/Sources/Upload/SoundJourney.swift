import Foundation
import ServerAPI

/// Where the owner's recorded sound is now, from the Pendant to words: what each place still holds, and the one thing to
/// say about it. No words here: the app says them. Nothing unknown is ever said as fine.
public struct SoundJourney: Sendable, Equatable {
    public enum Place: Sendable, Hashable, CaseIterable { case pendant, phone, computer }

    public enum Holding: Sendable, Equatable {
        case nothing
        /// How much, `nil` while it can't be measured.
        case some(Duration?)
        /// Not heard from lately.
        case unknown
    }

    public enum Standing: Sendable, Equatable {
        /// No measured backlog. This does not confirm that speech was received or transcribed.
        case caughtUp
        /// Nothing waits, but this much of the last day never got its words.
        case gaveUp(Duration)
        case leavingPendant
        case cooling
        case leavingPhone
        case gettingWords
        /// The oldest has waited past `lateAfter`, whatever holds it; `nil` when the hold has no name here.
        case wordsLate(since: Date?)
        case transcriptionOff
        /// The computer does not answer: the sound waits on the phone.
        case computerAway
        case notPaired
        /// The Pendant is out of reach: it keeps its sound.
        case pendantAway
        case waitingForSync
        case betweenSyncs
        case uploadFailed
        case preparingUpload
        case checking

        /// The owner's to fix.
        public var needsOwner: Bool { [.transcriptionOff, .notPaired, .computerAway].contains(self) }
    }

    public var holdings: [Place: Holding]
    public var standing: Standing

    public func holding(_ place: Place) -> Holding { holdings[place] ?? .unknown }

    /// Whether sound is on its way out of `place` now.
    public func isMoving(from place: Place) -> Bool {
        switch place {
        case .pendant: standing == .leavingPendant
        case .phone: standing == .leavingPhone
        case .computer: standing == .gettingWords
        }
    }

    /// Whether this phone still holds audio waiting to upload or has a failing upload.
    public var hasPhoneUploadsWaiting: Bool {
        if case .some = holding(.phone) { return true }
        return standing == .uploadFailed
    }

    /// Less than this is the passage being spoken, not a backlog.
    public static let passing: Duration = .seconds(5)
    /// Words usually come within a few minutes of the sound.
    public static let lateAfter: TimeInterval = 10 * 60

    public init(
        held: NotOnTheMac, wordless: LatestTurns.Wordless?, isPaired: Bool, isComputerAway: Bool, now: Date,
        isPendantWaiting: Bool = false, betweenSyncs: Bool = false, uploadFailed: Bool = false, cooling: Bool = false
    ) {
        let pendant: Holding =
            if let pages = held.pendantPages {
                pages == 0 || held.pendantDuration.map { $0 <= Self.passing } == true
                    ? .nothing : .some(held.pendantDuration)
            } else {
                .unknown
            }
        let phone: Holding =
            held.phoneDuration > Self.passing
            ? .some(held.phoneDuration) : held.isPhoneUnknown ? .unknown : .nothing
        let computer: Holding =
            if let wordless, !isComputerAway {
                .seconds(wordless.seconds) > Self.passing ? .some(.seconds(wordless.seconds)) : .nothing
            } else {
                .unknown
            }
        holdings = [.pendant: pendant, .phone: phone, .computer: computer]
        standing =
            if !isPaired {
                .notPaired
            } else if isComputerAway {
                .computerAway
            } else if wordless?.blockedBy == .transcriptionOff {
                .transcriptionOff
            } else if wordless?.blockedBy == .unknown {
                .wordsLate(since: wordless?.waitingSince)
            } else if let since = wordless?.waitingSince, now.timeIntervalSince(since) > Self.lateAfter {
                .wordsLate(since: since)
            } else if uploadFailed {
                .uploadFailed
            } else if cooling, held.phoneDuration > .zero {
                .cooling
            } else if case .some = pendant, !betweenSyncs {
                isPendantWaiting ? .waitingForSync : .leavingPendant
            } else if case .some = phone {
                .leavingPhone
            } else if case .some = computer {
                .gettingWords
            } else if betweenSyncs, held.phoneDuration > .zero {
                .leavingPhone
            } else if betweenSyncs, let wordless, wordless.seconds > 0 {
                .gettingWords
            } else if betweenSyncs, phone == .unknown {
                .preparingUpload
            } else if pendant == .unknown && !betweenSyncs {
                .pendantAway
            } else if phone == .unknown || computer == .unknown {
                .checking
            } else if let gaveUp = wordless?.gaveUpSeconds, .seconds(gaveUp) > Self.passing {
                .gaveUp(.seconds(gaveUp))
            } else if betweenSyncs {
                .betweenSyncs
            } else {
                .caughtUp
            }
    }
}
