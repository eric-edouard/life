import Foundation

/// What the phone does outside Life for its newest "Hey Life" ask, as commands its owner carries out (ActivityKit, the
/// local notification, a timer): pure, so every rule is a test. One ask at a time, by Live Activity while iOS lets the
/// app start one, else by the one notification replaced in place until the Mac's push starts one (`adopted`). The Mac
/// and the phone name an ask alike (`HeyLifeState.id(wakeStart:)`), so a pushed activity and the phone's own are one.
public struct HeyLifeOutside: Equatable, Sendable {
    public enum Command: Equatable, Sendable {
        /// End every activity running now but the one showing this ask (nil: every one), at once.
        case endAll(except: UUID?)
        /// End every activity past its stale date: one an earlier run left, that no push moved on.
        case endStale
        /// Start an activity for it, or take the one the Mac pushed for it; the owner answers `started`, `adopted` or
        /// `refused`.
        case start(HeyLifeState)
        case update(HeyLifeState)
        /// End the running activity showing this last (nil: as it is), kept `stays` on the Lock Screen (nil: gone now).
        case end(HeyLifeState?, stays: TimeInterval?)
        case notify(HeyLifeState, isFirst: Bool)
        case clearNotification
        /// Call `expire(now:)` at this instant (replaces any earlier one).
        case expireAt(Date)
    }

    public enum Mode: Equatable, Sendable { case idle, activity, notification }

    public private(set) var mode = Mode.idle
    public private(set) var followed: UUID?
    private var sent: HeyLifeState?
    private var sentAt: Date?
    private var endsAt: Date?

    public init() {}

    /// The app launched: the notification and the stale activities an earlier run left go. A live activity stays: the
    /// Mac's pushes move it on and end it, and one it just started may be what woke the app.
    public func launched() -> [Command] { [.endStale, .clearNotification] }

    /// The newest ask moved (nil: the thread started over).
    public mutating func follow(_ ask: HeyLifeState?, now: Date) -> [Command] {
        guard let ask else { return stop() }
        guard ask.id == followed else {
            (followed, sent, sentAt, endsAt, mode) = (ask.id, ask, now, nil, .idle)
            return [.endAll(except: ask.id), .start(ask)]
        }
        let step = ask.activityStep(after: sent, at: sentAt, now: now)
        guard step != .skip else { return [] }
        let isNewPhase = sent?.phase != ask.phase
        (sent, sentAt) = (ask, now)
        switch mode {
        case .idle: return []
        case .notification: return isNewPhase ? [.notify(ask, isFirst: false)] : []
        case .activity:
            switch step {
            case .skip: return []
            case .update:
                let at = ask.activityEndsAt(now: now)
                endsAt = at
                return [.update(ask), .expireAt(at)]
            case .end(let stays):
                (mode, endsAt) = (.idle, nil)
                return [.end(ask, stays: stays)]
            }
        }
    }

    /// The activity for the followed ask started.
    public mutating func started(now: Date) -> [Command] {
        mode = .activity
        guard let sent else { return [] }
        let at = sent.activityEndsAt(now: now)
        endsAt = at
        return [.expireAt(at)]
    }

    /// The activity the Mac pushed for the followed ask showed: it carries the ask from now on, and the notification
    /// standing in for it goes.
    public mutating func adopted(now: Date) -> [Command] {
        let wasNotified = mode == .notification
        return (wasNotified ? [.clearNotification] : []) + started(now: now)
    }

    /// A state the Mac pushed to the followed ask's activity, as the app sees it (adopted, or a later content update).
    /// It never has his live words (they never leave the phone), so where the phone's would still show, they go back
    /// at once: merged, never replaced. Anything else of the pushed state stands.
    public mutating func pushed(_ state: HeyLifeState, now: Date) -> [Command] {
        guard mode == .activity, state.id == followed, state.words == nil, let words = sent?.words else { return [] }
        var merged = state
        merged.words = words
        guard HeyLifePresentation(merged) != HeyLifePresentation(state) else { return [] }
        (sent, sentAt) = (merged, now)
        return [.update(merged)]
    }

    /// iOS refused it an activity (the app in the background): the notification carries it.
    public mutating func refused() -> [Command] {
        mode = .notification
        return sent.map { [.notify($0, isFirst: true)] } ?? []
    }

    /// Its time came (`expireAt`): an activity nothing moved on goes, as it shows when stale.
    public mutating func expire(now: Date) -> [Command] {
        guard mode == .activity, let endsAt, now >= endsAt, let sent else { return [] }
        (mode, self.endsAt) = (.idle, nil)
        return [.end(sent.shown(isStale: true), stays: nil)]
    }

    private mutating func stop() -> [Command] {
        let commands: [Command] =
            switch mode {
            case .activity: [.end(nil, stays: nil)]
            case .notification: [.clearNotification]
            case .idle: []
            }
        (mode, followed, sent, sentAt, endsAt) = (.idle, nil, nil, nil, nil)
        return commands
    }
}
