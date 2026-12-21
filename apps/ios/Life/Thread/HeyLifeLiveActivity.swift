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

    private var activity: Activity<HeyLifeActivityAttributes>?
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
        endActivity(dismissal: .immediate)
        followed = ask.id
        sent = (ask, .now)
        if UIApplication.shared.applicationState == .active {
            UIImpactFeedbackGenerator(style: .medium).impactOccurred()
        }
        do {
            let started = try Activity.request(
                attributes: HeyLifeActivityAttributes(), content: content(ask), pushType: nil)
            activity = started
            isByNotification = false
            appEvent("hey_life.activity", ["outcome": "started", "state": Self.name(ask)])
            // The start draws silently: the alert lights the screen and sounds once, as the wake's notification did.
            let alert = AlertConfiguration(
                title: "Hey Life", body: LocalizedStringResource(stringLiteral: HeyLifePresentation(ask).title),
                sound: .default)
            Task { await started.update(content(ask), alertConfiguration: alert) }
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
            Task { await activity.update(content(ask)) }
        case .answered:
            end(activity, with: ask, stays: Self.answerStays)
        case .entryEnded, .ended:
            end(activity, with: ask, stays: Self.endStays)
        }
        if !isSamePhase { appEvent("hey_life.activity", ["outcome": "updated", "state": Self.name(ask)]) }
    }

    private func end(_ activity: Activity<HeyLifeActivityAttributes>, with ask: HeyLifeState, stays: TimeInterval) {
        self.activity = nil
        let until = Date.now.addingTimeInterval(stays)
        Task { await activity.end(content(ask), dismissalPolicy: .after(until)) }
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
        Task { await activity.end(nil, dismissalPolicy: dismissal) }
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
