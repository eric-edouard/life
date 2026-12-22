import ActivityKit
import Glance
import LifeUI
import UIKit

/// The newest "Hey Life" ask outside Life (`LifeThread.onHeyLifeChange`): a Live Activity on the Lock Screen and the
/// Dynamic Island, else the one local notification replaced in place (`HeyLifeLocalFeedback`). Both say only what
/// `HeyLifePresentation` says, the thread's bubble's words.
///
/// Every rule is Kit's `HeyLifeOutside`; this carries out its commands:
/// - In front, it starts the activity itself, at once. In the background iOS refuses (`Activity.request` throws
///   `visibility`), so the notification stands in until the Mac's push-to-start shows one (the owner's decision of
///   21 Dec 2026): iOS then wakes the app with that activity's token, it takes the activity over (`adopted`) and the
///   notification goes. Asleep, the notification and the pushed activity both stay until the app next runs.
/// - The Mac pushes every later state to the activity's token, whichever started it, keyed by the ask's id
///   (`followTokens`): the app need not be awake for it to move on or end. One ask, one activity: the Mac and the phone
///   name an ask alike, the wake's post names the ask it opened or joined, and a second activity for the same ask is
///   ended at once.
/// - Changes reach ActivityKit in order, one at a time (`changes`).
/// - Its one timer (`expireAt`) runs late if the app is suspended: on its next wake, the soonest anything of the app's
///   can.
/// - `hey_life.activity` logs each step with `sinceWakeMs`, the wake → visible time.
@MainActor
final class HeyLifeLiveActivity {
    private var outside = HeyLifeOutside()
    /// The running activity's id: `Activity` isn't `Sendable`, so each change finds it again off the main actor.
    private var activity: String?
    private var expiring: Task<Void, Never>?
    /// The last state the event log named: a level's update is no event.
    private var logged: String?
    private let changes: AsyncStream<Job>.Continuation
    /// Sends a Live Activity token through Life's OAuth gateway (`LifeStore.setLiveActivityToken`): nil until the app wires it,
    /// then whatever came before goes.
    var sendToken: (@MainActor (String, UUID?) async -> Void)? {
        didSet {
            if let startToken { Task { await sendToken?(startToken, nil) } }
            for (hex, ask) in unsent { Task { await sendToken?(hex, ask) } }
            unsent = []
        }
    }
    /// The app's push-to-start token, latest first.
    private var startToken: String?
    /// Activity tokens that came before `sendToken` was wired, with their ask.
    private var unsent: [(String, UUID)] = []
    /// The activities whose tokens are followed: one watcher each.
    private var watched: Set<String> = []
    /// The newest ask as last followed: which wakes it holds.
    private var followed: HeyLifeState?

    fileprivate struct Job: Sendable {
        let change: Change
        let id: String
    }

    init() {
        let (stream, changes) = AsyncStream<Job>.makeStream()
        self.changes = changes
        Task { await Self.drain(stream) }
        run(outside.launched())
        Task { [weak self] in
            for await data in Activity<HeyLifeActivityAttributes>.pushToStartTokenUpdates {
                self?.startToken = Self.hex(data)
                await self?.sendToken?(Self.hex(data), nil)
            }
        }
        // Those already running (a push started one before the app ran), then each new one.
        for activity in Activity<HeyLifeActivityAttributes>.activities { followTokens(of: activity) }
        Task { [weak self] in
            for await activity in Activity<HeyLifeActivityAttributes>.activityUpdates {
                self?.appeared(id: activity.id, state: activity.content.state)
                self?.followTokens(of: activity)
            }
        }
    }

    func follow(_ ask: HeyLifeState?) {
        followed = ask
        run(outside.follow(ask, now: .now))
    }

    /// Whether a live activity, of this run or an earlier one, still waits for an answer to the ask `wake` opened. One Life
    /// answered or ended meanwhile doesn't: its ask is never brought back.
    func isWaiting(for wake: Date) -> Bool {
        let id = HeyLifeState.id(wakeStart: wake)
        return Activity<HeyLifeActivityAttributes>.activities.contains {
            $0.activityState == .active && $0.content.state.id == id && $0.content.state.isBeforeEntry
                && $0.content.state.sent == nil
        }
    }

    /// The followed ask this wake opened or joined, and whether its activity shows now: the wake's post names the ask,
    /// and says the Mac need start none. Read from the ask itself, never from ActivityKit's content, which lags.
    func ask(holding wakeStart: Date) -> (id: UUID, isShowing: Bool)? {
        guard let followed, followed.wakes.contains(where: { abs($0.start.timeIntervalSince(wakeStart)) < 1 })
        else { return nil }
        return (followed.id, outside.mode == .activity)
    }

    /// An activity iOS shows now, one this app started or the Mac's push did: the followed ask's carries it, a second
    /// one for the same ask goes.
    private func appeared(id: String, state: HeyLifeState) {
        guard id != activity, state.id == outside.followed else { return }
        if activity != nil {
            changes.yield(Job(change: .end(nil, .immediate), id: id))
            appEvent("hey_life.activity", ["outcome": "duplicate_ended", "state": Self.name(state)])
            return
        }
        activity = id
        logged = Self.name(state)
        appEvent(
            "hey_life.activity",
            ["outcome": "adopted", "state": Self.name(state), "sinceWakeMs": Self.sinceWake(state)])
        run(outside.adopted(now: .now))
        run(outside.pushed(state, now: .now))
    }

    /// Sends each token iOS gives this activity, keyed by its ask, and merges his live words into each state pushed to
    /// it: one watcher per activity, however often it shows up.
    private func followTokens(of activity: Activity<HeyLifeActivityAttributes>) {
        guard watched.insert(activity.id).inserted else { return }
        let ask = activity.content.state.id
        Task { [weak self] in
            for await data in activity.pushTokenUpdates {
                self?.tokenArrived(Self.hex(data), ask: ask)
            }
        }
        // Each state the Mac pushes to it: his live words are merged back in (`HeyLifeOutside.pushed`).
        let id = activity.id
        Task { [weak self] in
            for await content in activity.contentUpdates {
                guard let self, self.activity == id else { continue }
                self.run(self.outside.pushed(content.state, now: .now))
            }
        }
        // Distinguish deliberate user dismissal (never revive) from an unexpected remote end.
        Task { [weak self] in
            for await state in activity.activityStateUpdates {
                guard let self, self.activity == id else { continue }
                switch state {
                case .dismissed:
                    self.activity = nil
                    appEvent("hey_life.activity", ["outcome": "dismissed_by_user"])
                    self.run(self.outside.activityDismissed(id: ask))
                case .ended:
                    self.activity = nil
                    appEvent("hey_life.activity", ["outcome": "ended_remotely"])
                    self.run(self.outside.activityEnded(id: ask, now: .now))
                default:
                    break
                }
            }
        }
    }

    private func tokenArrived(_ hex: String, ask: UUID) {
        guard let sendToken else {
            unsent.append((hex, ask))
            return
        }
        Task { await sendToken(hex, ask) }
    }

    private func run(_ commands: [HeyLifeOutside.Command]) {
        for command in commands {
            switch command {
            case .endAll(let except):
                if let activity, Self.state(of: activity)?.id != except { self.activity = nil }
                // By id, read now, so an activity started after this is never among them.
                for running in Activity<HeyLifeActivityAttributes>.activities
                where running.content.state.id != except {
                    changes.yield(Job(change: .end(nil, .immediate), id: running.id))
                }
            case .endStale:
                for running in Activity<HeyLifeActivityAttributes>.activities
                where running.activityState == .stale || (running.content.staleDate.map { $0 < .now } ?? false) {
                    changes.yield(Job(change: .end(nil, .immediate), id: running.id))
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
                if let ask, let current = Self.state(of: activity), current.id != ask.id { continue }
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
                    do {
                        try await Task.sleep(for: .seconds(max(0, at.timeIntervalSinceNow)))
                    } catch {
                        return
                    }
                    guard !Task.isCancelled, let self else { return }
                    self.run(self.outside.expire(now: .now))
                }
            }
        }
    }

    private func start(_ ask: HeyLifeState) {
        expiring?.cancel()
        if UIApplication.shared.applicationState == .active {
            Haptics.play(.medium)
        }
        // The Mac's push started it first: take it over only if it is still live (never a remotely ended activity).
        if let pushed = Activity<HeyLifeActivityAttributes>.activities.first(where: {
            $0.content.state.id == ask.id && ($0.activityState == .active || $0.activityState == .stale)
        }) {
            appeared(id: pushed.id, state: pushed.content.state)
            return
        }
        do {
            let started = try Activity.request(
                attributes: HeyLifeActivityAttributes(), content: content(ask), pushType: .token)
            activity = started.id
            logged = Self.name(ask)
            appEvent(
                "hey_life.activity",
                ["outcome": "started", "state": Self.name(ask), "sinceWakeMs": Self.sinceWake(ask)])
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

    @concurrent nonisolated private static func drain(_ stream: AsyncStream<Job>) async {
        for await job in stream { await job.change.apply(to: job.id) }
    }

    private static func state(of id: String) -> HeyLifeState? {
        Activity<HeyLifeActivityAttributes>.activities.first { $0.id == id }?.content.state
    }

    private static func hex(_ data: Data) -> String { data.map { String(format: "%02x", $0) }.joined() }

    /// Milliseconds from his wake's start to now: how long the ask took to show.
    private static func sinceWake(_ ask: HeyLifeState) -> String {
        ask.wakes.first.map { String(Int(Date.now.timeIntervalSince($0.start) * 1000)) } ?? "none"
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
