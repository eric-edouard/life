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
    /// Tells Life to clear this phone's Live Activity push tokens when Live Activities are turned off in iPhone Settings.
    var clearTokens: (@MainActor () async -> Void)? {
        didSet {
            if pendingClear {
                pendingClear = false
                requestClearTokens()
            }
        }
    }

    /// The activity that shows, by ActivityKit's id (`Activity` isn't `Sendable`, so each change finds it again off the
    /// main actor), and its content as last written or pushed: ActivityKit's own copy lags.
    private var current: (activity: String, state: LifeActivityState)?
    /// Activity.request synchronously talks to the system. Keep the latest lead or terminal change
    /// while a typed ask starts off the main actor, without blocking its bubble or keyboard animation.
    private final class StartingAsk {
        var state: LifeActivityState
        var end: Change?
        init(_ state: LifeActivityState) { self.state = state }
    }
    private var starting: StartingAsk?
    /// When what shows was asked, or taken up here.
    private var since = Date.distantPast
    private var unsent: [(ask: UUID?, hex: String)] = []
    private var pendingClear = false
    private var watched: Set<String> = []
    private var logged: String?
    private let changes: AsyncStream<Job>.Continuation

    fileprivate struct Job: Sendable {
        let change: Change
        let id: String
    }

    /// What the app does to an activity, off the main actor.
    fileprivate enum Change: Sendable {
        case update(ActivityContent<LifeActivityAttributes.ContentState>, alert: AlertConfiguration?)
        case end(ActivityContent<LifeActivityAttributes.ContentState>?, ActivityUIDismissalPolicy)
    }

    init() {
        let (stream, changes) = AsyncStream<Job>.makeStream()
        self.changes = changes
        Task { await Self.drain(stream) }
        // Left by an earlier run and moved on by no push since. A live one stays: his computer's pushes move it on, and
        // one it just started may be what woke the app. A dictation died with the run that recorded it.
        for running in Activity<LifeActivityAttributes>.activities
        where running.activityState == .stale || (running.content.staleDate.map { $0 < .now } ?? false)
            || running.content.state.value.isDictation
        {
            endNow(running.id)
        }
        let authInfo = ActivityAuthorizationInfo()
        if !authInfo.areActivitiesEnabled {
            requestClearTokens()
        }
        Task { [weak self] in
            for await enabled in ActivityAuthorizationInfo().activityEnablementUpdates {
                guard let self else { return }
                if enabled {
                    for (ask, hex) in registrationTokens() ?? [] { send(hex, ask: ask) }
                } else {
                    endAll(except: nil)
                    unsent = []
                    requestClearTokens()
                }
            }
        }
        Task { [weak self] in
            for await data in Activity<LifeActivityAttributes>.pushToStartTokenUpdates {
                self?.pendingClear = false
                self?.send(Self.hex(data), ask: nil)
            }
            if !ActivityAuthorizationInfo().areActivitiesEnabled {
                self?.requestClearTokens()
            }
        }
        for running in Activity<LifeActivityAttributes>.activities { watch(running) }
        Task { [weak self] in
            for await activity in Activity<LifeActivityAttributes>.activityUpdates {
                guard let self else { return }
                appeared(activity.id, state: activity.content.state.value, isLive: Self.isLive(activity.activityState))
                watch(activity)
            }
        }
    }

    /// The system owns these tokens across restarts. A disabled phone must clear the binding even after an offline launch.
    func registrationTokens() -> [(askId: UUID?, hex: String)]? {
        guard ActivityAuthorizationInfo().areActivitiesEnabled else { return nil }
        var result: [(UUID?, String)] = []
        if let start = Activity<LifeActivityAttributes>.pushToStartToken { result.append((nil, Self.hex(start))) }
        for running in Activity<LifeActivityAttributes>.activities where Self.isLive(running.activityState) {
            if let token = running.pushToken { result.append((running.content.state.value.id, Self.hex(token))) }
        }
        return result
    }

    /// The ask or send that shows now.
    var showing: UUID? { pendingAsk?.state.id ?? current?.state.id }

    private var pendingAsk: StartingAsk? { starting?.end == nil ? starting : nil }

    /// What runs now, started by an earlier run of the app or by his computer included.
    var live: [LifeActivityState] {
        let active = Activity<LifeActivityAttributes>.activities.filter { $0.activityState == .active }.map(
            \.content.state.value)
        guard let pendingAsk, !active.contains(where: { $0.id == pendingAsk.state.id }) else { return active }
        return active + [pendingAsk.state]
    }

    /// Shows `lead` for `id`, over anything else, or takes the one his computer already pushed for it. `alert` lights the
    /// screen and sounds once.
    func start(_ id: UUID, _ lead: LifeActivityState.Lead, alert: AlertConfiguration? = nil) -> Start {
        if let pendingAsk, pendingAsk.state.id == id { return .adopted(pendingAsk.state) }
        if let pushed = endAll(except: id) {
            if current?.activity != pushed.id { take(pushed.id, pushed.content.state.value, asked: .now) }
            return .adopted(current?.state ?? pushed.content.state.value)
        }
        let state = LifeActivityState(id: id, lead: lead)
        if case .asked = lead, alert == nil {
            let ask = StartingAsk(state)
            starting = ask
            since = .now
            Task { await startAsk(ask, initial: state) }
            return .started
        }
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

    private func startAsk(_ ask: StartingAsk, initial: LifeActivityState) async {
        guard starting === ask else { return }
        do {
            let activity = try await Self.requestAsk(content(initial))
            // A newer ask or a push may have taken its place while ActivityKit was busy.
            guard starting === ask else {
                endNow(activity)
                return
            }
            starting = nil
            if let end = ask.end {
                changes.yield(Job(change: end, id: activity))
                return
            }
            current = (activity, initial)
            note("started", initial)
            if ask.state != initial { update(initial.id, ask.state.lead) }
        } catch {
            appEvent("life_activity", ["outcome": "refused", "error": "\(error)"])
            guard starting === ask else { return }
            starting = nil
            tell(.gone(initial.id, .ended))
        }
    }

    @concurrent nonisolated private static func requestAsk(
        _ initial: ActivityContent<LifeActivityAttributes.ContentState>
    ) async throws -> String {
        try Activity.request(attributes: LifeActivityAttributes(), content: initial, pushType: .token).id
    }

    /// Changes only what leads the activity of `id`, if that is what shows.
    func update(_ id: UUID, _ lead: LifeActivityState.Lead) {
        if let pendingAsk, pendingAsk.state.id == id {
            pendingAsk.state.lead = lead
            return
        }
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
        let dismissal: ActivityUIDismissalPolicy = stays.map { .after(Date.now.addingTimeInterval($0)) } ?? .immediate
        if let ask = pendingAsk, ask.state.id == id {
            ask.end = .end(lead.map { content(LifeActivityState(id: id, lead: $0)) }, dismissal)
            return
        }
        guard let (activity, shown) = current, shown.id == id else { return }
        current = nil
        let last = lead.map { LifeActivityState(id: id, at: shown.at, lead: $0) }
        changes.yield(Job(change: .end(last.map(content), dismissal), id: activity))
        note("ended", last ?? shown)
    }

    /// Puts away every activity but the one of `id` (nil: every one), those iOS still shows after their end included.
    /// Return the live match from the same ActivityKit snapshot so a send needs only one lookup.
    @discardableResult
    func endAll(except id: UUID?) -> Activity<LifeActivityAttributes>? {
        if let ask = starting, ask.state.id != id {
            starting = nil
            if ask.end == nil { tell(.gone(ask.state.id, .replaced)) }
        }
        if let shown = current?.state, shown.id != id {
            current = nil
            tell(.gone(shown.id, .replaced))
        }
        var kept: Activity<LifeActivityAttributes>?
        for running in Activity<LifeActivityAttributes>.activities {
            if running.content.state.value.id != id {
                endNow(running.id)
            } else if kept == nil, Self.isLive(running.activityState) {
                kept = running
            }
        }
        return kept
    }

    private func requestClearTokens() {
        guard let clearTokens else {
            pendingClear = true
            return
        }
        Task { await clearTokens() }
    }

    // MARK: What iOS says

    /// An activity iOS shows now that this app didn't start: his computer pushed it, for a wake. It takes the place of what
    /// shows, unless it is a second one for the same ask or Apple brought it after he asked something newer: that one goes.
    private func appeared(_ activity: String, state: LifeActivityState, isLive: Bool) {
        guard isLive, activity != current?.activity else { return }
        // The local request can reach activityUpdates before its id returns. Only a computer
        // push carries a timestamp and can supersede an in-flight local start.
        if case .asked = state.lead, state.at == nil { return }
        if state.id == current?.state.id {
            endNow(activity)
            appEvent("life_activity", ["outcome": "duplicate_ended", "state": Self.name(state)])
            return
        }
        var asked = Date.now
        if case .heyLife(let ask) = state.lead, let wake = ask.wakes.last { asked = wake.start }
        if showing != nil, asked < since {
            endNow(activity)
            appEvent("life_activity", ["outcome": "late_ended", "state": Self.name(state)])
            return
        }
        endAll(except: state.id)
        take(activity, state, asked: asked)
        tell(.appeared(state))
    }

    private func take(_ activity: String, _ state: LifeActivityState, asked: Date) {
        starting = nil
        (current, since) = ((activity, state), asked)
        note("adopted", state)
    }

    /// Follows one activity once, however often it shows up: its tokens, his computer's states, its end.
    private func watch(_ activity: Activity<LifeActivityAttributes>) {
        guard watched.insert(activity.id).inserted else { return }
        let (id, ask) = (activity.id, activity.content.state.value.id)
        Task { [weak self] in
            for await data in activity.pushTokenUpdates { self?.send(Self.hex(data), ask: ask) }
        }
        Task { [weak self] in
            for await content in activity.contentUpdates { self?.changed(id, to: content.state.value) }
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
        guard ActivityAuthorizationInfo().areActivitiesEnabled else { return }
        guard let sendToken else {
            unsent.removeAll { $0.ask == ask }
            unsent.append((ask, hex))
            return
        }
        Task { await sendToken(hex, ask) }
    }

    // MARK: ActivityKit

    private func endNow(_ activity: String) { changes.yield(Job(change: .end(nil, .immediate), id: activity)) }

    private func content(_ state: LifeActivityState) -> ActivityContent<LifeActivityAttributes.ContentState> {
        ActivityContent(state: .init(local: state), staleDate: state.staleAt(now: .now))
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
        case .dictating(.recording): "dictating.recording"
        case .dictating(.stopped): "dictating.stopped"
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
