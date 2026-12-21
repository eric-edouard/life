import ActivityKit
import Glance
import UIKit

/// The newest "Hey Life" ask outside Life (`LifeThread.onHeyLifeChange`): a Live Activity on the Lock Screen and the
/// Dynamic Island when iOS lets the app start one, else the one local notification replaced in place
/// (`HeyLifeLocalFeedback`). Both say only what `HeyLifePresentation` says, the thread's bubble's words.
///
/// Every rule is Kit's `HeyLifeOutside`; this carries out its commands:
/// - Started here, locally, with no push token: nothing about it leaves the phone. iOS starts one only while Life is in
///   front (`Activity.request` throws `visibility` in the background, `hey_life.activity` `refused`).
/// - Changes reach ActivityKit in order, one at a time (`changes`).
/// - Its one timer (`expireAt`) runs late if the app is suspended: on its next wake, the soonest anything of the app's
///   can.
@MainActor
final class HeyLifeLiveActivity {
    private var outside = HeyLifeOutside()
    /// The running activity's id: `Activity` isn't `Sendable`, so each change finds it again off the main actor.
    private var activity: String?
    private var expiring: Task<Void, Never>?
    /// The last state the event log named: a level's update is no event.
    private var logged: String?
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
        run(outside.launched())
    }

    func follow(_ ask: HeyLifeState?) {
        run(outside.follow(ask, now: .now))
    }

    private func run(_ commands: [HeyLifeOutside.Command]) {
        for command in commands {
            switch command {
            case .endAll:
                activity = nil
                // By id, read now, so an activity started after this is never among them.
                for id in Activity<HeyLifeActivityAttributes>.activities.map(\.id) {
                    changes.yield(Job(change: .end(nil, .immediate), id: id))
                }
            case .start(let ask): start(ask)
            case .update(let ask):
                guard let activity else { continue }
                changes.yield(Job(change: .update(content(ask), alert: nil), id: activity))
                if logged != Self.name(ask) {
                    logged = Self.name(ask)
                    appEvent("hey_life.activity", ["outcome": "updated", "state": Self.name(ask)])
                }
            case .end(let ask, let stays):
                guard let activity else { continue }
                self.activity = nil
                let dismissal: ActivityUIDismissalPolicy =
                    stays.map { .after(Date.now.addingTimeInterval($0)) } ?? .immediate
                changes.yield(Job(change: .end(ask.map(content), dismissal), id: activity))
                appEvent("hey_life.activity", ["outcome": "ended", "state": ask.map(Self.name) ?? "none"])
            case .notify(let ask, let isFirst): HeyLifeLocalFeedback.show(ask, isFirst: isFirst)
            case .clearNotification: HeyLifeLocalFeedback.clear()
            case .expireAt(let at):
                expiring?.cancel()
                expiring = Task { [weak self] in
                    try? await Task.sleep(for: .seconds(max(0, at.timeIntervalSinceNow)))
                    guard !Task.isCancelled, let self else { return }
                    self.run(self.outside.expire(now: .now))
                }
            }
        }
    }

    private func start(_ ask: HeyLifeState) {
        expiring?.cancel()
        if UIApplication.shared.applicationState == .active {
            UIImpactFeedbackGenerator(style: .medium).impactOccurred()
        }
        do {
            let started = try Activity.request(
                attributes: HeyLifeActivityAttributes(), content: content(ask), pushType: nil)
            activity = started.id
            logged = Self.name(ask)
            appEvent("hey_life.activity", ["outcome": "started", "state": Self.name(ask)])
            // The start draws silently: the alert lights the screen and sounds once, as the wake's notification did.
            let alert = AlertConfiguration(
                title: LocalizedStringResource(stringLiteral: HeyLifePresentation.heard),
                body: LocalizedStringResource(stringLiteral: HeyLifePresentation(ask).title), sound: .default)
            changes.yield(Job(change: .update(content(ask), alert: alert), id: started.id))
            run(outside.started(now: .now))
        } catch {
            appEvent("hey_life.activity", ["outcome": "refused", "error": "\(error)"])
            run(outside.refused())
        }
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
