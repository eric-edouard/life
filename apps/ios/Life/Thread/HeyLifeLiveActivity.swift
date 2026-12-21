import ActivityKit
import Glance
import UIKit

/// The newest "Hey Life" ask outside Life (`LifeThread.onHeyLifeChange`): a Live Activity on the Lock Screen and the
/// Dynamic Island when iOS lets the app start one, else the one local notification replaced in place
/// (`HeyLifeLocalFeedback`). Both say only what `HeyLifePresentation` says, the thread's bubble's words.
///
/// - Started here alone, locally, with no push token: nothing about it leaves the phone. iOS starts one only while Life
///   is in front (`Activity.request` throws `visibility` in the background, `hey_life.activity` `refused`): the
///   notification then carries the ask to its end.
/// - One at a time: a newer ask ends the older one at once, and a launch ends any an earlier run left.
/// - What it does with each state is `HeyLifeState.activityStep`: a delay (`HeyLifeEnd.isFinal` false) only updates
///   it, so a later entry moves it on; an answer or a final end ends it, kept a while on the Lock Screen.
/// - A state with no news by `HeyLifeState.staleAt(now:)` turns stale, which its views show as no news, with no timer
///   of the app's.
/// - Changes reach ActivityKit in order, one at a time (`changes`).
@MainActor
final class HeyLifeLiveActivity {
    /// The running activity's id: `Activity` isn't `Sendable`, so each change finds it again off the main actor.
    private var activity: String?
    private var followed: UUID?
    private var sent: (state: HeyLifeState, at: Date)?
    private var isByNotification = false
    /// Ends an activity left on a delay that nothing moved on (`HeyLifeActivityStep.endStays`).
    private var delayEnds: Task<Void, Never>?
    private let changes: AsyncStream<Job>.Continuation

    fileprivate struct Job: Sendable {
        let change: Change
        let id: String
    }

    init() {
        let (stream, changes) = AsyncStream<Job>.makeStream()
        self.changes = changes
        Task.detached {
            for await job in stream { await job.change.apply(to: job.id) }
        }
        // A run before this one may have left an ask outside Life that no one follows now.
        endAll()
        HeyLifeLocalFeedback.clear()
    }

    func follow(_ ask: HeyLifeState?) {
        guard let ask else {
            stop()
            return
        }
        if ask.id != followed { start(ask) } else { update(ask) }
    }

    private func start(_ ask: HeyLifeState) {
        delayEnds?.cancel()
        activity = nil
        // Every one still running goes, whatever started it: by id, read now, so the new one is never among them.
        endAll()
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
            changes.yield(Job(change: .update(content(ask), alert: alert), id: started.id))
        } catch {
            activity = nil
            isByNotification = true
            appEvent("hey_life.activity", ["outcome": "refused", "error": "\(error)"])
            HeyLifeLocalFeedback.show(ask, isFirst: true)
        }
    }

    private func update(_ ask: HeyLifeState) {
        let step = ask.activityStep(after: sent?.state, at: sent?.at, now: .now)
        guard step != .skip else { return }
        let isNewPhase = sent?.state.phase != ask.phase
        sent = (ask, .now)
        if isByNotification {
            if isNewPhase { HeyLifeLocalFeedback.show(ask, isFirst: false) }
            return
        }
        guard let activity else { return }
        delayEnds?.cancel()
        switch step {
        case .skip: return
        case .update:
            changes.yield(Job(change: .update(content(ask), alert: nil), id: activity))
            if case .ended = ask.phase { endLater(activity, with: ask) }
        case .end(let stays):
            self.activity = nil
            let until = Date.now.addingTimeInterval(stays)
            changes.yield(Job(change: .end(content(ask), .after(until)), id: activity))
        }
        if isNewPhase { appEvent("hey_life.activity", ["outcome": "updated", "state": Self.name(ask)]) }
    }

    /// A delay nothing moved on in `endStays` ends: late if the app was suspended, on its next wake.
    private func endLater(_ activity: String, with ask: HeyLifeState) {
        delayEnds = Task { [weak self] in
            try? await Task.sleep(for: .seconds(HeyLifeActivityStep.endStays))
            guard !Task.isCancelled, let self, self.activity == activity else { return }
            self.activity = nil
            self.changes.yield(Job(change: .end(self.content(ask), .immediate), id: activity))
        }
    }

    private func endAll() {
        for id in Activity<HeyLifeActivityAttributes>.activities.map(\.id) {
            changes.yield(Job(change: .end(nil, .immediate), id: id))
        }
    }

    /// The thread started over (another pairing): nothing of the old one stays.
    private func stop() {
        delayEnds?.cancel()
        if let activity { changes.yield(Job(change: .end(nil, .immediate), id: activity)) }
        if isByNotification { HeyLifeLocalFeedback.clear() }
        (activity, followed, sent, isByNotification) = (nil, nil, nil, false)
    }

    /// What the app does to an activity, off the main actor (`Activity` isn't `Sendable`).
    fileprivate enum Change: Sendable {
        case update(ActivityContent<HeyLifeState>, alert: AlertConfiguration?)
        case end(ActivityContent<HeyLifeState>?, ActivityUIDismissalPolicy)
    }

    private func content(_ ask: HeyLifeState) -> ActivityContent<HeyLifeState> {
        ActivityContent(state: ask, staleDate: ask.staleAt(now: .now))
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
    /// Applies it to the activity with this id, if it still runs.
    nonisolated fileprivate func apply(to id: String) async {
        for activity in Activity<HeyLifeActivityAttributes>.activities where activity.id == id {
            switch self {
            case .update(let content, let alert): await activity.update(content, alertConfiguration: alert)
            case .end(let content, let dismissal): await activity.end(content, dismissalPolicy: dismissal)
            }
        }
    }
}
