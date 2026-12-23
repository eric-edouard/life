import ActivityKit
import Foundation
import Glance

/// Life's one Live Activity: ActivityKit and nothing else. It starts one, moves it, ends it, takes over one his
/// computer pushed, and hands on its push tokens; it knows no ask's rules. Those are Kit's (`HeyLifeOutside`,
/// `AskedOutside`), carried out by the feeders beside this file, which follow `onEvent`.
///
/// - **One at a time, the newest wins.** Each ask or send has its own activity, named by its own id; starting one, or his
///   computer pushing a newer one, puts the others away (`Gone.replaced`).
/// - **One owner of the content.** A feeder changes only `lead`: the agents, what needs him and when his computer spoke
///   stay as last pushed. A pushed state replaces all of it, unless it is older than what shows.
/// - Changes reach ActivityKit in order, one at a time (`changes`).
@MainActor
final class LifeActivityHost {
    enum Gone { case dismissedByHim, ended, replaced }

    enum Event {
        /// One his computer started shows for this ask.
        case appeared(LifeActivityState)
        /// His computer's newest state shows.
        case pushed(LifeActivityState)
        case gone(UUID, Gone)
    }

    /// `adopted`: his computer had already started it, with this content.
    enum Start { case started, adopted(LifeActivityState), refused }

    /// What the app told, in order: each feeder takes the events of its own asks.
    var onEvent: [(Event) -> Void] = []
    /// Hands Life a push token (`LifeStore.setLiveActivityToken`): with an ask, that activity's; with none, the one that
    /// lets his computer start one. What came before it was set goes then.
    var sendToken: (@MainActor (String, UUID?) async -> Void)? {
        didSet {
            for (ask, hex) in unsent { send(hex, ask: ask) }
            unsent = []
        }
    }

    /// The activity that shows, by ActivityKit's id (`Activity` isn't `Sendable`, so each change finds it again off the
    /// main actor), and its content as last written or pushed: ActivityKit's own copy lags.
    private var current: (activity: String, state: LifeActivityState)?
    /// When what shows was asked, or taken up here.
    private var since = Date.distantPast
    private var unsent: [(ask: UUID?, hex: String)] = []
    private var watched: Set<String> = []
    private var logged: String?
    private let changes: AsyncStream<Job>.Continuation

    fileprivate struct Job: Sendable {
        let change: Change
        let id: String
    }

    /// What the app does to an activity, off the main actor.
    fileprivate enum Change: Sendable {
        case update(ActivityContent<LifeActivityState>, alert: AlertConfiguration?)
        case end(ActivityContent<LifeActivityState>?, ActivityUIDismissalPolicy)
    }

    init() {
        let (stream, changes) = AsyncStream<Job>.makeStream()
        self.changes = changes
        Task { await Self.drain(stream) }
        // Left by an earlier run and moved on by no push since. A live one stays: his computer's pushes move it on, and
        // one it just started may be what woke the app.
        for running in Activity<LifeActivityAttributes>.activities
        where running.activityState == .stale || (running.content.staleDate.map { $0 < .now } ?? false) {
            endNow(running.id)
        }
        Task { [weak self] in
            for await data in Activity<LifeActivityAttributes>.pushToStartTokenUpdates {
                self?.send(Self.hex(data), ask: nil)
            }
        }
        for running in Activity<LifeActivityAttributes>.activities { watch(running) }
        Task { [weak self] in
            for await activity in Activity<LifeActivityAttributes>.activityUpdates {
                guard let self else { return }
                appeared(activity.id, state: activity.content.state, isLive: Self.isLive(activity.activityState))
                watch(activity)
            }
        }
    }

    /// The ask or send that shows now.
    var showing: UUID? { current?.state.id }

    /// What runs now, started by an earlier run of the app or by his computer included.
    var live: [LifeActivityState] {
        Activity<LifeActivityAttributes>.activities.filter { $0.activityState == .active }.map(\.content.state)
    }

    /// Shows `lead` for `id`, over anything else, or takes the one his computer already pushed for it. `alert` lights the
    /// screen and sounds once.
    func start(_ id: UUID, _ lead: LifeActivityState.Lead, alert: AlertConfiguration? = nil) -> Start {
        endAll(except: id)
        if let pushed = Activity<LifeActivityAttributes>.activities.first(where: {
            $0.content.state.id == id && Self.isLive($0.activityState)
        }) {
            if current?.activity != pushed.id { take(pushed.id, pushed.content.state, asked: .now) }
            return .adopted(current?.state ?? pushed.content.state)
        }
        let state = LifeActivityState(id: id, lead: lead)
        do {
            let started = try Activity.request(
                attributes: LifeActivityAttributes(), content: content(state), pushType: .token)
            (current, since) = ((started.id, state), .now)
            note("started", state)
            if let alert { changes.yield(Job(change: .update(content(state), alert: alert), id: started.id)) }
            return .started
        } catch {
            appEvent("life_activity", ["outcome": "refused", "error": "\(error)"])
            return .refused
        }
    }

    /// Changes only what leads the activity of `id`, if that is what shows.
    func update(_ id: UUID, _ lead: LifeActivityState.Lead) {
        guard let (activity, shown) = current, shown.id == id else { return }
        var state = shown
        state.lead = lead
        current = (activity, state)
        changes.yield(Job(change: .update(content(state), alert: nil), id: activity))
        if logged != Self.name(state) { note("updated", state) }
    }

    /// Ends the activity of `id`, if that is what shows: with this last state (nil: as it is) kept `stays` on the Lock
    /// Screen (nil: gone now).
    func end(_ id: UUID, _ lead: LifeActivityState.Lead?, stays: TimeInterval?) {
        guard let (activity, shown) = current, shown.id == id else { return }
        current = nil
        let last = lead.map { LifeActivityState(id: id, at: shown.at, lead: $0) }
        let dismissal: ActivityUIDismissalPolicy = stays.map { .after(Date.now.addingTimeInterval($0)) } ?? .immediate
        changes.yield(Job(change: .end(last.map(content), dismissal), id: activity))
        note("ended", last ?? shown)
    }

    /// Puts away every activity but the one of `id` (nil: every one), those iOS still shows after their end included.
    func endAll(except id: UUID?) {
        if let shown = current?.state, shown.id != id {
            current = nil
            tell(.gone(shown.id, .replaced))
        }
        for running in Activity<LifeActivityAttributes>.activities where running.content.state.id != id {
            endNow(running.id)
        }
    }

    // MARK: What iOS says

    /// An activity iOS shows now that this app didn't start: his computer pushed it, for a wake. It takes the place of what
    /// shows, unless it is a second one for the same ask or Apple brought it after he asked something newer: that one goes.
    private func appeared(_ activity: String, state: LifeActivityState, isLive: Bool) {
        guard isLive, activity != current?.activity else { return }
        if state.id == current?.state.id {
            endNow(activity)
            appEvent("life_activity", ["outcome": "duplicate_ended", "state": Self.name(state)])
            return
        }
        var asked = Date.now
        if case .heyLife(let ask) = state.lead, let wake = ask.wakes.last { asked = wake.start }
        if current != nil, asked < since {
            endNow(activity)
            appEvent("life_activity", ["outcome": "late_ended", "state": Self.name(state)])
            return
        }
        endAll(except: state.id)
        take(activity, state, asked: asked)
        tell(.appeared(state))
    }

    private func take(_ activity: String, _ state: LifeActivityState, asked: Date) {
        (current, since) = ((activity, state), asked)
        note("adopted", state)
    }

    /// Follows one activity once, however often it shows up: its tokens, his computer's states, its end.
    private func watch(_ activity: Activity<LifeActivityAttributes>) {
        guard watched.insert(activity.id).inserted else { return }
        let (id, ask) = (activity.id, activity.content.state.id)
        Task { [weak self] in
            for await data in activity.pushTokenUpdates { self?.send(Self.hex(data), ask: ask) }
        }
        Task { [weak self] in
            for await content in activity.contentUpdates { self?.changed(id, to: content.state) }
        }
        Task { [weak self] in
            for await state in activity.activityStateUpdates {
                guard let self, current?.activity == id else { continue }
                switch state {
                case .dismissed: self.gone(ask, .dismissedByHim)
                case .ended: self.gone(ask, .ended)
                default: break
                }
            }
        }
    }

    /// Only his computer writes `at`, later each time: anything else is this app's own change coming back.
    private func changed(_ activity: String, to state: LifeActivityState) {
        guard current?.activity == activity, let at = state.at, at > current?.state.at ?? .distantPast else { return }
        current = (activity, state)
        if logged != Self.name(state) { note("pushed", state) }
        tell(.pushed(state))
    }

    private func gone(_ ask: UUID, _ how: Gone) {
        current = nil
        appEvent("life_activity", ["outcome": how == .ended ? "ended_remotely" : "dismissed_by_user"])
        tell(.gone(ask, how))
    }

    private func tell(_ event: Event) { for follow in onEvent { follow(event) } }

    private func send(_ hex: String, ask: UUID?) {
        guard let sendToken else {
            unsent.removeAll { $0.ask == ask }
            unsent.append((ask, hex))
            return
        }
        Task { await sendToken(hex, ask) }
    }

    // MARK: ActivityKit

    private func endNow(_ activity: String) { changes.yield(Job(change: .end(nil, .immediate), id: activity)) }

    private func content(_ state: LifeActivityState) -> ActivityContent<LifeActivityState> {
        ActivityContent(state: state, staleDate: state.staleAt(now: .now))
    }

    @concurrent nonisolated private static func drain(_ stream: AsyncStream<Job>) async {
        for await job in stream { await job.change.apply(to: job.id) }
    }

    private static func isLive(_ state: ActivityState) -> Bool { state == .active || state == .stale }

    private static func hex(_ data: Data) -> String { data.map { String(format: "%02x", $0) }.joined() }

    private func note(_ outcome: String, _ state: LifeActivityState) {
        logged = Self.name(state)
        var fields = ["outcome": outcome, "state": Self.name(state)]
        // How long a wake took to show.
        if case .heyLife(let ask) = state.lead, outcome == "started" || outcome == "adopted", let wake = ask.wakes.first
        {
            fields["sinceWakeMs"] = String(Int(Date.now.timeIntervalSince(wake.start) * 1000))
        }
        appEvent("life_activity", fields)
    }

    /// The state's name for the event log: no words.
    private static func name(_ state: LifeActivityState) -> String {
        switch state.lead {
        case .heyLife(let ask):
            switch ask.phase {
            case .listening: "listening"
            case .transcribing: "transcribing"
            case .answering: "answering"
            case .answered: "answered"
            case .entryEnded: "entryEnded"
            case .ended(let end): "ended.\(end)"
            }
        case .asked(let ask):
            switch ask.phase {
            case .sending: "asked.sending"
            case .waiting: "asked.waiting"
            case .answering: "asked.answering"
            case .answered: "asked.answered"
            case .entryEnded: "asked.entryEnded"
            }
        case .send(.sending): "send.sending"
        case .send(.sent): "send.sent"
        case .send(.failed): "send.failed"
        }
    }
}

extension LifeActivityHost.Change {
    /// Applies it to the activity with this id, if it still runs.
    nonisolated fileprivate func apply(to id: String) async {
        for activity in Activity<LifeActivityAttributes>.activities where activity.id == id {
            switch self {
            case .update(let content, let alert): await activity.update(content, alertConfiguration: alert)
            case .end(let content, let dismissal): await activity.end(content, dismissalPolicy: dismissal)
            }
        }
    }
}
