import Glance
import LifeNavigation
import LifeReadState
import LifeThreadState
import LifeUI
import SwiftUI

/// Life out of reach, said once for the whole app (owner, 16 Dec 2026), as a toast: "You're offline" (no network on the
/// phone) or "Your computer isn't answering" (a network, but no answer from Life), with since when; a tap shows what
/// that means where he is (the thread: what waits; Messaging: chat changes wait for the computer). Once Life answers
/// again the same toast says "Back online" for a few seconds, with how many of his waiting answers went ("1 sent") or
/// that the waiting ones were dropped ("caught up").
///
/// `ToastHost` draws it. A sheet covers it, so a sheet keeps its own inline mark (`MessagingOutOfReach`).
private struct ConnectionToast: ViewModifier {
    private struct Posted: Equatable {
        let subject: Toast.Subject
        let toast: Toast
        let stay: Toasts.Stack.Stay
        let failureKey: String?
    }

    @Environment(LifeReachability.self) private var reachability
    @Environment(HostMoveState.self) private var hostMove: HostMoveState?
    @Environment(HostUpdates.self) private var hostUpdates: HostUpdates?
    @Environment(ThreadRequests.self) private var cards
    @Environment(Toasts.self) private var toasts
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?
    /// The pairing the toast said was out of reach, until "Back" was said too. Kept through the moment Life answers
    /// again, so the same toast turns from one into the other.
    @State private var outOfReachPairing: Int?

    func body(content: Content) -> some View {
        content
            .onChange(of: reachability.isOutOfReach, initial: true) { _, isOut in
                guard isOut else { return }
                outOfReachPairing = cards.pairing
                // A count from an earlier time back never stands for this one.
                cards.caughtUp = nil
            }
            // Another Life, or none: nothing said of the last one stays, nor that he put it away.
            .onChange(of: cards.pairing) { _, pairing in
                outOfReachPairing = reachability.isOutOfReach ? pairing : nil
                toasts.withdraw(.connection)
                toasts.withdraw(.updateFailure)
                say(posted)
            }
            .onChange(of: posted, initial: true) { _, posted in say(posted) }
            // "Back" was said. Asked of the stack now: a "Back" just posted is still being said.
            .onChange(of: toasts.stack.holds(.connection)) {
                guard !toasts.stack.holds(.connection), isBackShown || isUpdateCompletedShown else { return }
                outOfReachPairing = nil
                cards.caughtUp = nil
                hostUpdates?.consumeCompletedCapsule()
            }
            .onDisappear {
                toasts.withdraw(.connection)
                toasts.withdraw(.updateFailure)
            }
    }

    private func say(_ posted: Posted?) {
        if let posted {
            let conflicting: Toast.Subject = posted.subject == .updateFailure ? .connection : .updateFailure
            toasts.withdraw(conflicting)
            toasts.post(posted.toast, about: posted.subject, stay: posted.stay)
        } else {
            toasts.withdraw(.connection)
            toasts.withdraw(.updateFailure)
        }
    }

    /// Hide the updating capsule while the Updates page itself is open on screen.
    private var isViewingUpdatesPage: Bool {
        door?.isHostUpdatesInFront == true
    }

    private var isUpdateCompletedShown: Bool {
        !reachability.isOutOfReach && hostUpdates?.completedCapsuleVersion != nil && !isViewingUpdatesPage
    }

    private var posted: Posted? {
        if hostMove?.isMoving == true { return nil }
        if reachability.isOffline {
            guard toasts.outOfReachCards == 0 else { return nil }
            let notice = OutOfReachNotice.of(.offline)
            let toast = Toast(
                mark: notice.mark, title: notice.title, detail: notice.since(reachability.outOfReachSince),
                more: more(notice), action: nil, accessibilityID: AID.noticeOutOfReach)
            return Posted(subject: .connection, toast: toast, stay: .untilWithdrawn, failureKey: nil)
        }
        if let updates = hostUpdates, updates.isUpdatingComputer {
            guard !isViewingUpdatesPage else { return nil }
            if updates.status?.phase == .downloading, let progress = updates.status?.progress,
                progress.unit == .bytes, let fraction = progress.fraction
            {
                let pct = Int((fraction * 100).rounded())
                let toast = Toast(
                    mark: .mac, title: "Updating your computer, \(pct)%",
                    action: Toast.Action(label: "Open") { door?.openSettingsFromToast(.updates) },
                    accessibilityID: AID.noticeOutOfReach)
                return Posted(subject: .connection, toast: toast, stay: .untilWithdrawn, failureKey: nil)
            }
            if updates.isSilentThreeMinutes() {
                let toast = Toast(
                    mark: .mac, title: "Still updating",
                    action: Toast.Action(label: "Open") { door?.openSettingsFromToast(.updates) },
                    accessibilityID: AID.noticeOutOfReach)
                return Posted(subject: .connection, toast: toast, stay: .untilWithdrawn, failureKey: nil)
            }
            let since = OutOfReachNotice.of(.computerNotAnswering).since(
                updates.updatingSince ?? reachability.outOfReachSince)
            let title = since.map { "Your computer is updating, \($0)" } ?? "Your computer is updating"
            let toast = Toast(
                mark: .mac, title: title,
                more:
                    "Life restarts there and comes back by itself. What you ask Life waits, then goes. Messages to other people can go once it’s back.",
                action: nil, accessibilityID: AID.noticeOutOfReach)
            return Posted(subject: .connection, toast: toast, stay: .untilWithdrawn, failureKey: nil)
        }
        if let updates = hostUpdates, updates.isSilentTenMinutes() {
            guard !isViewingUpdatesPage else { return nil }
            let recoveryAction: Toast.Action? =
                RootView.showsDetailBesideRoot
                ? nil
                : Toast.Action(label: "I see a code") {
                    door?.open(.settings(.root(.phone(.pair))), zoom: .system)
                }
            let toast = Toast(
                mark: .mac, isProblem: true, title: "Your computer hasn’t come back",
                more: "Is your computer on and awake?\nIs it online?\nIs Life open there?",
                action: recoveryAction,
                accessibilityID: AID.noticeOutOfReach)
            return Posted(subject: .connection, toast: toast, stay: .untilWithdrawn, failureKey: nil)
        }
        if reachability.isOutOfReach {
            guard toasts.outOfReachCards == 0 else { return nil }
            let notice = OutOfReachNotice.of(reachability.reach)
            let recoveryAction: Toast.Action? =
                if reachability.reach == .unknownPhone {
                    Toast.Action(label: "Open Connection") {
                        door?.openSettingsFromToast(.phone(.connection))
                    }
                } else if !reachability.isOffline && !RootView.showsDetailBesideRoot {
                    // Offline missed-push recovery: when the computer isn't answering (not phone-offline), offer a direct
                    // explicit recovery tap without falsely inferring a move from an outage.
                    Toast.Action(label: "I see a code") {
                        door?.open(.settings(.root(.phone(.pair))), zoom: .system)
                    }
                } else {
                    nil
                }
            let toast = Toast(
                mark: notice.mark, title: notice.title, detail: notice.since(reachability.outOfReachSince),
                more: more(notice), action: recoveryAction, accessibilityID: AID.noticeOutOfReach)
            return Posted(subject: .connection, toast: toast, stay: .untilWithdrawn, failureKey: nil)
        }
        if let updates = hostUpdates, let failureKey = updates.unseenFailureKey,
            let failureTitle = updates.unseenFailureTitle
        {
            guard !isViewingUpdatesPage else { return nil }
            var toast = Toast(
                mark: .mac, isProblem: true, title: failureTitle,
                action: Toast.Action(label: "Open") { door?.openSettingsFromToast(.updates) },
                accessibilityID: AID.noticeUpdateFailure)
            toast.onDismiss = Toast.Dismiss { updates.markFailureSeen(failureKey) }
            return Posted(subject: .updateFailure, toast: toast, stay: .untilWithdrawn, failureKey: failureKey)
        }
        if isUpdateCompletedShown {
            let caughtUp = cards.caughtUp
            let detail = caughtUp.flatMap { $0.sent > 0 ? "\($0.sent) sent" : nil }
            let toast = Toast(
                mark: .tick, isDone: true, title: "Life is updated", detail: detail,
                accessibilityID: AID.noticeBack)
            return Posted(subject: .connection, toast: toast, stay: .seconds(4), failureKey: nil)
        }
        return isBackShown
            ? Posted(subject: .connection, toast: back, stay: .seconds(4), failureKey: nil) : nil
    }

    /// Back in reach, said once his waiting answers have gone (their count, `caughtUp`, comes after the flush that
    /// follows reach), or at once when none waited.
    private var isBackShown: Bool {
        !reachability.isOutOfReach && outOfReachPairing == cards.pairing
            && (cards.caughtUp != nil || cards.queued.entries.isEmpty)
    }

    private var back: Toast {
        let caughtUp = cards.caughtUp
        let hasSent = caughtUp.map { $0.sent > 0 } ?? true
        return Toast(
            mark: .tick, isDone: true, title: hasSent ? "Back online" : "Back",
            detail: caughtUp.map { $0.sent > 0 ? "\($0.sent) sent" : "caught up" },
            accessibilityID: AID.noticeBack)
    }

    /// What being out of reach means where he is: on Messaging, chat changes wait for the computer; elsewhere that
    /// nothing goes out in his name, how many of his answers wait, and that nothing is lost (SHARED-RULES §5, 18 Dec).
    private func more(_ notice: OutOfReachNotice) -> String {
        if door?.selectedTab == .messaging { return notice.messagingWords }
        let waiting = cards.queued.entries.count
        let answers = waiting == 1 ? "1 answer waits" : "\(waiting) answers wait"
        if reachability.reach == .unknownPhone {
            let lines: [String?] = [
                "Life keeps trying. Nothing is sent until your computer knows this \(DestinationCopy.phone) again. If this stays, or you removed this \(DestinationCopy.phone), open Connection.",
                waiting > 0 ? "\(answers) for your computer." : nil,
            ]
            return lines.compactMap(\.self).joined(separator: "\n")
        }
        let lines: [String?] = [
            UICopy.offlineNoSend,
            waiting > 0 ? "\(answers) for your computer. \(PhoneCopy.offlineChangedNote)" : nil,
            "Nothing is lost.",
        ]
        return lines.compactMap(\.self).joined(separator: "\n")
    }
}

extension View {
    /// Posts Life out of reach, and back, as a toast (`ConnectionToast`).
    func connectionToast() -> some View { modifier(ConnectionToast()) }

    /// Posts a cross-screen listening toast while "Hey Life" is active and he is away from the thread.
    func spokenListeningToast() -> some View { modifier(SpokenListeningToast()) }
}

/// Cross-screen visibility for an active "Hey Life" wake when he is on Messaging or an overlay page.
/// `ToastHost` draws it; tapping Open jumps straight back to the Life thread.
private struct SpokenListeningToast: ViewModifier {
    private enum Status: Equatable {
        case idle
        /// A "Hey Life" ask with no entry yet, as its bubble says it: its level left out, which the toast doesn't draw.
        case heyLife(HeyLifePresentation, id: UUID)
        /// Its end, said once already: the toast it posted goes by itself.
        case heyLifeEndSaid
    }

    @Environment(LifeThread.self) private var thread
    @Environment(ThreadRequests.self) private var cards
    @Environment(Toasts.self) private var toasts
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?
    @Environment(\.openURL) private var openURL

    private var isAwayFromThread: Bool {
        door?.isTopLayer(nil, in: .life) == false
    }

    private var status: Status {
        guard isAwayFromThread else { return .idle }
        if var ask = thread.heyLifeBubble {
            guard ask.isToasted(endToasted: thread.heyLifeEndToasted) else { return .heyLifeEndSaid }
            ask.level = nil
            ask.words = nil
            return .heyLife(HeyLifePresentation(ask), id: ask.id)
        }
        return .idle
    }

    func body(content: Content) -> some View {
        content
            .onChange(of: cards.pairing) { toasts.withdraw(.spokenListening) }
            .onChange(of: status, initial: true) { _, next in sync(next) }
            .onDisappear { toasts.withdraw(.spokenListening) }
    }

    private func sync(_ next: Status) {
        switch next {
        case .idle:
            toasts.withdraw(.spokenListening)
        case .heyLifeEndSaid:
            break
        case .heyLife(let shown, let id):
            // Its own action does what the bubble's does, by the same link; with none, Open goes to the thread.
            let action =
                shown.action.map { action in Toast.Action(label: action.label) { openURL(shown.link) } }
                ?? Toast.Action(label: "Open") { door?.closeAll(in: .life) }
            var toast = Toast(
                mark: .wave,
                title: shown.title,
                detail: shown.glyph == .ended ? nil : shown.subline ?? "Hey Life",
                action: action,
                accessibilityID: "toast.spokenListening")
            toast.heyLife = shown
            toast.isActionPill = shown.action != nil
            // An end is news: said once, then gone; the thread's bubble keeps it.
            toasts.post(toast, about: .spokenListening, stay: shown.glyph == .ended ? .seconds(8) : .untilWithdrawn)
            if shown.glyph == .ended { thread.heyLifeEndWasToasted(id) }
        }
    }
}
