import ActivityKit
import Glance
import UIKit

/// The newest "Hey Life" ask outside Life (`LifeThread.onHeyLifeChange`): a Live Activity on the Lock Screen and the
/// Dynamic Island when iOS lets the app start one, else the one local notification replaced in place
/// (`HeyLifeLocalFeedback`). Both say only what `HeyLifePresentation` says, the thread's bubble's words.
///
/// - Started here alone, locally, in the wake's callback, with no push token: nothing about it leaves the phone. iOS
///   may refuse a start while the app runs in the background (`hey_life.activity` `refused`): the notification then
///   carries the ask to its end.
/// - One at a time: a newer ask ends the older one at once.
/// - A state with no news by `HeyLifeState.staleAt` turns stale, which its views show as no news (`noNews`), with no
///   timer of the app's.
/// - An end stays a while after it: an answer 5 minutes, a reason 15, or until he swipes it away.
@MainActor
final class HeyLifeLiveActivity {
    static let answerStays: TimeInterval = 5 * 60
    static let endStays: TimeInterval = 15 * 60
    /// The least time between two updates of one state that only its level or window moved: about the pendant's pace.
    static let levelEvery: TimeInterval = 0.8

    /// The running activity's id: `Activity` isn't `Sendable`, so each update finds it again off the main actor.
    private var activity: String?
    private var followed: UUID?
    private var sent: (state: HeyLifeState, at: Date)?
    private var isByNotification = false

    func follow(_ ask: HeyLifeState?) {
        guard let ask else {
            stop()
            return
        }
        if ask.id != followed { start(ask) } else { update(ask) }
    }

    private func start(_ ask: HeyLifeState) {
        // Every one still running goes, this launch's or an earlier one's (the app relaunched, or crashed).
        activity = nil
        for id in Activity<HeyLifeActivityAttributes>.activities.map(\.id) {
            Self.apply(.end(nil, .immediate), to: id)
        }
        followed = ask.id
        sent = (ask, .now)
        if UIApplication.shared.applicationState == .active {
            UIImpactFeedbackGenerator(style: .medium).impactOccurred()
        }
        do {
            let started = try Activity.request(
                attributes: HeyLifeActivityAttributes(), content: content(ask), pushType: nil)
            activity = started.id
            isByNotification = false
            appEvent("hey_life.activity", ["outcome": "started", "state": Self.name(ask)])
            // The start draws silently: the alert lights the screen and sounds once, as the wake's notification did.
            let alert = AlertConfiguration(
                title: LocalizedStringResource(stringLiteral: HeyLifePresentation.heard),
                body: LocalizedStringResource(stringLiteral: HeyLifePresentation(ask).title), sound: .default)
            let first = content(ask)
            Self.apply(.update(first, alert: alert), to: started.id)
        } catch {
            // `visibility`: started in the background. The spike's question, answered on his phone.
            activity = nil
            isByNotification = true
            appEvent("hey_life.activity", ["outcome": "refused", "error": "\(error)"])
            HeyLifeLocalFeedback.show(ask, isFirst: true)
        }
    }

    private func update(_ ask: HeyLifeState) {
        guard let last = sent, last.state != ask else { return }
        let isSamePhase = last.state.phase == ask.phase
        if isSamePhase, Date.now.timeIntervalSince(last.at) < Self.levelEvery { return }
        sent = (ask, .now)
        if isByNotification {
            if !isSamePhase { HeyLifeLocalFeedback.show(ask, isFirst: false) }
            return
        }
        guard let activity else { return }
        switch ask.phase {
        case .listening, .transcribing, .answering:
            let next = content(ask)
            Self.apply(.update(next, alert: nil), to: activity)
        case .answered:
            end(activity, with: ask, stays: Self.answerStays)
        case .entryEnded, .ended:
            end(activity, with: ask, stays: Self.endStays)
        }
        if !isSamePhase { appEvent("hey_life.activity", ["outcome": "updated", "state": Self.name(ask)]) }
    }

    private func end(_ activity: String, with ask: HeyLifeState, stays: TimeInterval) {
        self.activity = nil
        let (last, until) = (content(ask), Date.now.addingTimeInterval(stays))
        Self.apply(.end(last, .after(until)), to: activity)
    }

    /// The thread started over (another pairing): nothing of the old one stays.
    private func stop() {
        endActivity(dismissal: .immediate)
        if isByNotification { HeyLifeLocalFeedback.clear() }
        (followed, sent, isByNotification) = (nil, nil, false)
    }

    private func endActivity(dismissal: ActivityUIDismissalPolicy) {
        guard let activity else { return }
        self.activity = nil
        Self.apply(.end(nil, dismissal), to: activity)
    }

    /// What the app does to its activity, off the main actor (`Activity` isn't `Sendable`).
    fileprivate enum Change: Sendable {
        case update(ActivityContent<HeyLifeState>, alert: AlertConfiguration?)
        case end(ActivityContent<HeyLifeState>?, ActivityUIDismissalPolicy)
    }

    /// Applies `change` to the activity with this id, if it still runs.
    private static func apply(_ change: Change, to id: String) {
        Task.detached { await change.apply(to: id) }
    }

    private func content(_ ask: HeyLifeState) -> ActivityContent<HeyLifeState> {
        ActivityContent(state: ask, staleDate: ask.staleAt)
    }

    /// The state's name for the event log: no words.
    private static func name(_ ask: HeyLifeState) -> String {
        switch ask.phase {
        case .listening: "listening"
        case .transcribing: "transcribing"
        case .answering: "answering"
        case .answered: "answered"
        case .entryEnded: "entryEnded"
        case .ended(let end): "ended.\(end)"
        }
    }
}

extension HeyLifeLiveActivity.Change {
    nonisolated fileprivate func apply(to id: String) async {
        guard let activity = Activity<HeyLifeActivityAttributes>.activities.first(where: { $0.id == id }) else {
            return
        }
        switch self {
        case .update(let content, let alert): await activity.update(content, alertConfiguration: alert)
        case .end(let content, let dismissal): await activity.end(content, dismissalPolicy: dismissal)
        }
    }
}
