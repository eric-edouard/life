import Foundation

/// What the phone does outside Life for its newest "Hey Life" ask, as commands its owner carries out (ActivityKit, the
/// local notification, a timer): pure, so every rule is a test. One ask at a time, by Live Activity while iOS lets the
/// app start one, else by the one notification replaced in place until the Mac's push starts one (`adopted`). The Mac
/// and the phone name an ask alike (`SpokenAskState.id(wakeStart:)`), so a pushed activity and the phone's own are one.
public struct HeyLifeOutside: Equatable, Sendable {
    public enum Command: Equatable, Sendable {
        /// End every activity running now but the one showing this ask (nil: every one), at once.
        case endAll(except: UUID?)
        /// Start an activity for it, or take the one the Mac pushed for it; the owner answers `started`, `adopted` or
        /// `refused`.
        case start(SpokenAskState)
        case update(SpokenAskState)
        /// End the running activity showing this last (nil: as it is), kept `stays` on the Lock Screen (nil: gone now).
        case end(SpokenAskState?, stays: TimeInterval?)
        case notify(SpokenAskState, isFirst: Bool)
        case clearNotification
        /// Call `expire(now:)` at this instant (replaces any earlier one).
        case expireAt(Date)
    }

    public enum Mode: Equatable, Sendable { case idle, starting, activity, notification }

    public private(set) var mode = Mode.idle
    public private(set) var followed: UUID?
    /// The ask whose Live Activity the owner deliberately dismissed: never revived for this ask.
    private var dismissed: UUID?
    /// The ask already revived once after a remote end: never loop on repeated Mac `end` pushes.
    private var revived: UUID?
    private var sent: SpokenAskState?
    private var sentAt: Date?
    private var endsAt: Date?
    /// The newest state his computer pushed of an entry of the followed ask.
    private var computers: SpokenAskState?

    public init() {}

    /// What the phone can tell of an answer now. `isWorkRunning`: what its entry handed over is still to be done (nil: no
    /// read says). `isInFront`: he looks at Life, so its thread is up to date.
    public struct Sight: Equatable, Sendable {
        public var isWorkRunning: Bool?
        public var isInFront: Bool

        public init(isWorkRunning: Bool? = false, isInFront: Bool = true) {
            (self.isWorkRunning, self.isInFront) = (isWorkRunning, isInFront)
        }
    }

    /// Whether his computer ends the activity of an answered ask, never the phone: its work goes on, or his computer has
    /// the entry and the phone, away or without a read of it, can't know whether any does.
    private func isComputersToEnd(_ ask: SpokenAskState, _ sight: Sight) -> Bool {
        guard let entry = ask.entry else { return false }
        if sight.isWorkRunning == true { return true }
        guard !sight.isInFront || sight.isWorkRunning == nil, let known = computers?.entry else { return false }
        return entry <= known
    }

    /// His computer's last state shows again, and leads from here: what the phone alone made of speech that came to
    /// nothing never stands over an answer, nor ends it.
    private mutating func handBack(to state: SpokenAskState, now: Date) -> [Command] {
        endsAt = nil
        guard sent != state else { return [] }
        (sent, sentAt) = (state, now)
        return [.update(state)]
    }

    /// The newest ask moved (nil: the thread started over).
    public mutating func follow(_ ask: SpokenAskState?, sight: Sight = Sight(), now: Date) -> [Command] {
        guard let ask else { return stop() }
        guard ask.id == followed else {
            // An older ask shows again once he cancels a newer one: its outcome is no news, unless work goes on for it.
            let isOldNews = followed != nil && ask.isFinal && sight.isWorkRunning == false
            let standsIn = mode == .notification
            (followed, dismissed, revived, sent, sentAt, endsAt, mode) = (ask.id, nil, nil, ask, now, nil, .starting)
            computers = nil
            if isOldNews {
                mode = .idle
                return (standsIn ? [.clearNotification] : []) + [.endAll(except: ask.id)]
            }
            return [.endAll(except: ask.id), .start(ask)]
        }
        if dismissed == ask.id {
            (sent, sentAt) = (ask, now)
            return []
        }
        // Active speech resumed under the same wake after an earlier answer ended its activity: start a fresh one.
        if mode == .idle, ask != sent, ask.isBeforeEntry, ask.sent == nil {
            (sent, sentAt, endsAt, computers, mode) = (ask, now, nil, nil, .starting)
            return [.endAll(except: nil), .start(ask)]
        }
        let step = ask.activityStep(after: sent, at: sentAt, now: now)
        guard step != .skip else { return [] }
        if case .ended = ask.phase, mode == .activity, let computers { return handBack(to: computers, now: now) }
        if mode == .activity, !sight.isInFront, let computers, let known = computers.entry {
            // Away, the phone's word on an entry is old: his computer's outcome, or its newer entry, stands.
            if let entry = ask.entry, entry < known || (entry == known && computers.isFinal) {
                return handBack(to: computers, now: now)
            }
            // A join window that merely closed says nothing new, unless the phone is ahead of his computer.
            var last = sent
            last?.acceptsContinuation = ask.acceptsContinuation
            if (ask.entry ?? known) == known, last == ask, !ask.isFinal {
                sent = ask
                return []
            }
        }
        // Its title too: a check that ended or words held change what is said within one phase.
        let isNews =
            sent?.phase != ask.phase
            || sent.map { HeyLifePresentation($0).title } != HeyLifePresentation(ask).title
        (sent, sentAt) = (ask, now)
        switch mode {
        case .idle, .starting: return []
        case .notification: return isNews ? [.notify(ask, isFirst: false)] : []
        case .activity:
            switch step {
            case .skip: return []
            case .update:
                let at =
                    ask.isFinal && ask.isHearing(at: now)
                    ? ask.joinsUntil
                    : ask.activityEndsAt(now: now)
                endsAt = at
                return [.update(ask), .expireAt(at)]
            case .end(let stays):
                endsAt = nil
                if isComputersToEnd(ask, sight) { return [.update(ask)] }
                mode = .idle
                return [.end(ask, stays: stays)]
            }
        }
    }

    /// The activity for the followed ask started.
    public mutating func started(now: Date) -> [Command] {
        mode = .activity
        guard let sent else { return [] }
        let at =
            sent.isFinal && sent.isHearing(at: now)
            ? sent.joinsUntil
            : sent.activityEndsAt(now: now)
        endsAt = at
        return [.expireAt(at)]
    }

    /// The activity the Mac pushed for the followed ask showed: it carries the ask from now on, and the notification
    /// standing in for it goes.
    public mutating func adopted(now: Date) -> [Command] {
        let wasNotified = mode == .notification
        return (wasNotified ? [.clearNotification] : []) + started(now: now)
    }

    /// The owner deliberately dismissed the Live Activity for `id`, or a newer ask took its place: stay idle and never
    /// revive it for this ask.
    public mutating func activityDismissed(id: UUID) -> [Command] {
        guard followed == id else { return [] }
        dismissed = id
        (mode, endsAt) = (.idle, nil)
        return []
    }

    /// The OS ended (not user-dismissed) the currently tracked activity for `id`: if the ask is not final and was not
    /// deliberately dismissed, recover at once by starting a fresh activity (or falling back to a local notification if
    /// in the background).
    public mutating func activityEnded(id: UUID, now: Date) -> [Command] {
        guard mode == .activity, followed == id, dismissed != id else { return [] }
        guard let current = sent, !current.isFinal else {
            (mode, endsAt) = (.idle, nil)
            return []
        }
        guard revived != id, current.isContinuation == true else {
            // Stop retrying after one revive (or on a non-continuation) so meter/preview updates cannot restart a loop.
            (mode, endsAt, dismissed) = (.idle, nil, id)
            return []
        }
        revived = id
        (mode, endsAt, sentAt, computers) = (.starting, nil, now, nil)
        return [.start(current)]
    }

    /// A state the Mac pushed to the followed ask's activity, as the app sees it (adopted, or a later content update).
    /// A push alone never settles coverage or overwrites active speech or a newer entry; otherwise his phone-local live
    /// words are merged back in so they never blank.
    public mutating func pushed(_ state: SpokenAskState, now: Date) -> [Command] {
        guard mode == .activity, state.id == followed, let current = sent else { return [] }
        if let entry = state.entry, entry >= computers?.entry ?? 0 { computers = state }
        // Never let a push for an earlier entry overwrite active listening, an active continuation, or a newer entry.
        let isActiveContinuation = current.isContinuation == true && current.isBeforeEntry
        let isActivelyListening = current.phase == .listening && current.sent == nil
        let isOlderEntryPush: Bool = {
            guard let pushedEntry = state.entry, let currentEntry = current.entry
            else { return false }
            return pushedEntry < currentEntry
        }()
        if ((isActiveContinuation || isActivelyListening) && !state.isBeforeEntry) || isOlderEntryPush {
            guard HeyLifePresentation(current) != HeyLifePresentation(state) else { return [] }
            sentAt = now
            return [.update(current)]
        }
        // A wait is only ever this app's own word, perhaps from before a relaunch: what it knows now stands whole.
        var merged = state.waitingOn == nil ? state : current
        merged.words = state.words ?? current.words
        // The computer knows the audio arrived, but only the phone knows the live verdict.
        if state.phase == .transcribing, current.waitingOn != .sending {
            (merged.waitingOn, merged.waitLine) = (current.waitingOn, current.waitLine)
        }
        guard HeyLifePresentation(merged) != HeyLifePresentation(state) else { return [] }
        (sent, sentAt) = (merged, now)
        return [.update(merged)]
    }

    /// iOS refused it an activity (the app in the background): the notification carries it.
    public mutating func refused() -> [Command] {
        mode = .notification
        return sent.map { [.notify($0, isFirst: true)] } ?? []
    }

    /// Its time came (`expireAt`): an answered activity whose join window closed ends with its normal Lock Screen stay;
    /// an activity nothing moved on goes, as it shows when stale. One his computer is to end stays.
    public mutating func expire(sight: Sight = Sight(), now: Date) -> [Command] {
        guard mode == .activity, let endsAt, now >= endsAt, let sent else { return [] }
        if isComputersToEnd(sent, sight) {
            self.endsAt = nil
            return []
        }
        if !sent.hasEntry, let computers { return handBack(to: computers, now: now) }
        (mode, self.endsAt) = (.idle, nil)
        switch sent.phase {
        case .answered: return [.end(sent, stays: HeyLifeActivityStep.answerStays)]
        case .entryEnded: return [.end(sent, stays: HeyLifeActivityStep.endStays)]
        default: return [.end(sent.shown(isStale: true), stays: nil)]
        }
    }

    private mutating func stop() -> [Command] {
        let commands: [Command] =
            switch mode {
            case .activity: [.end(nil, stays: nil)]
            case .notification: [.clearNotification]
            case .idle, .starting: []
            }
        (mode, followed, dismissed, sent, sentAt, endsAt) = (.idle, nil, nil, nil, nil, nil)
        computers = nil
        return commands
    }
}
