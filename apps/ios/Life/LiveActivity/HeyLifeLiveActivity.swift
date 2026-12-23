import ActivityKit
import Glance
import LifeUI
import UIKit

/// The newest "Hey Life" ask outside Life (`LifeThread.onHeyLifeChange`): it leads Life's Live Activity
/// (`LifeActivityHost`), else the one local notification replaced in place (`HeyLifeLocalFeedback`).
///
/// Every rule is Kit's `HeyLifeOutside`; this carries out its commands:
/// - In front, it starts the activity itself, at once. In the background iOS refuses, so the notification stands in until
///   the Mac's push-to-start shows one (the owner's decision of 21 Dec 2026): iOS then wakes the app with that
///   activity's token, this follows it (`adopted`) and the notification goes. Asleep, both stay until the app next runs.
/// - The Mac and the phone name an ask alike, so a pushed activity and the phone's own are one; the wake's post names the
///   ask it opened or joined.
/// - Its one timer (`expireAt`) runs late if the app is suspended: on its next wake, the soonest anything of the app's
///   can.
@MainActor
final class HeyLifeLiveActivity {
    private let host: LifeActivityHost
    /// Whether what this entry handed over is still to be done (`LifeThread.isWorkRunning`).
    private let isWorkRunning: @MainActor (Int?) -> Bool?
    private var outside = HeyLifeOutside()
    private var expiring: Task<Void, Never>?
    /// The newest ask as last followed: which wakes it holds.
    private var followed: HeyLifeState?

    init(host: LifeActivityHost, isWorkRunning: @escaping @MainActor (Int?) -> Bool?) {
        (self.host, self.isWorkRunning) = (host, isWorkRunning)
        // One an earlier run left.
        HeyLifeLocalFeedback.clear()
        host.onEvent.append { [weak self] in self?.happened($0) }
    }

    func follow(_ ask: HeyLifeState?) {
        followed = ask
        run(outside.follow(ask, sight: sight(of: ask), now: .now))
    }

    private func sight(of ask: HeyLifeState?) -> HeyLifeOutside.Sight {
        .init(
            isWorkRunning: ask?.entry == nil ? false : isWorkRunning(ask?.entry),
            isInFront: UIApplication.shared.applicationState == .active)
    }

    /// Whether a live activity, of this run or an earlier one, still waits for an answer to the ask `wake` opened. One Life
    /// answered or ended meanwhile doesn't: its ask is never brought back.
    func isWaiting(for wake: Date) -> Bool {
        let id = HeyLifeState.id(wakeStart: wake)
        return host.live.contains {
            guard $0.id == id, case .heyLife(let ask) = $0.lead else { return false }
            return ask.isBeforeEntry && ask.sent == nil
        }
    }

    /// The followed ask this wake opened or joined, and whether its activity shows now: the wake's post names the ask,
    /// and says the Mac need start none. Read from the ask itself, never from ActivityKit's content, which lags.
    func ask(holding wakeStart: Date) -> (id: UUID, isShowing: Bool)? {
        guard let followed, followed.wakes.contains(where: { abs($0.start.timeIntervalSince(wakeStart)) < 1 })
        else { return nil }
        return (followed.id, outside.mode == .activity)
    }

    private func happened(_ event: LifeActivityHost.Event) {
        switch event {
        case .appeared(let state):
            guard state.id == outside.followed else { return }
            run(outside.adopted(now: .now))
            pushed(state)
        case .pushed(let state): pushed(state)
        // A newer ask in its place is as final as his own swipe.
        case .gone(let id, .dismissedByHim), .gone(let id, .replaced): run(outside.activityDismissed(id: id))
        case .gone(let id, .ended): run(outside.activityEnded(id: id, now: .now))
        }
    }

    /// Told when his computer pushed that it is writing an ask's recording down.
    var onComputerTranscribing: ((UUID) -> Void)?

    /// His live words are merged back into each state his computer pushes (`HeyLifeOutside.pushed`).
    private func pushed(_ state: LifeActivityState) {
        guard case .heyLife(let ask) = state.lead else { return }
        run(outside.pushed(ask, now: .now))
        if ask.phase == .transcribing { onComputerTranscribing?(ask.id) }
    }

    private func run(_ commands: [HeyLifeOutside.Command]) {
        for command in commands {
            switch command {
            case .endAll(let except): host.endAll(except: except)
            case .start(let ask): start(ask)
            case .update(let ask): host.update(ask.id, .heyLife(state: ask))
            case .end(let ask, let stays):
                guard let id = ask?.id ?? host.showing else { continue }
                host.end(id, ask.map { .heyLife(state: $0) }, stays: stays)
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
                    run(outside.expire(sight: sight(of: followed), now: .now))
                }
            }
        }
    }

    private func start(_ ask: HeyLifeState) {
        expiring?.cancel()
        if UIApplication.shared.applicationState == .active { Haptics.play(.medium) }
        // The start draws silently: the alert lights the screen and sounds once, as the wake's notification did.
        let alert = AlertConfiguration(
            title: LocalizedStringResource(stringLiteral: HeyLifePresentation.heard),
            body: LocalizedStringResource(stringLiteral: HeyLifePresentation(ask).title), sound: .default)
        switch host.start(ask.id, .heyLife(state: ask), alert: alert) {
        case .started: run(outside.started(now: .now))
        case .adopted(let state):
            run(outside.adopted(now: .now))
            pushed(state)
        case .refused: run(outside.refused())
        }
    }
}
