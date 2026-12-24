import Glance
import LifeNavigation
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
        let toast: Toast
        let stay: Toasts.Stack.Stay
    }

    @Environment(LifeStore.self) private var life
    @Environment(ThreadRequests.self) private var cards
    @Environment(Toasts.self) private var toasts
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?
    /// The pairing the toast said was out of reach, until "Back" was said too. Kept through the moment Life answers
    /// again, so the same toast turns from one into the other.
    @State private var outOfReachPairing: Int?

    func body(content: Content) -> some View {
        content
            .onChange(of: life.isOutOfReach, initial: true) { _, isOut in
                guard isOut else { return }
                outOfReachPairing = cards.pairing
                // A count from an earlier time back never stands for this one.
                cards.caughtUp = nil
            }
            // Another Life, or none: nothing said of the last one stays, nor that he put it away.
            .onChange(of: cards.pairing) { _, pairing in
                outOfReachPairing = life.isOutOfReach ? pairing : nil
                toasts.withdraw(.connection)
                say(posted)
            }
            .onChange(of: posted, initial: true) { _, posted in say(posted) }
            // "Back" was said. Asked of the stack now: a "Back" just posted is still being said.
            .onChange(of: toasts.stack.holds(.connection)) {
                guard !toasts.stack.holds(.connection), isBackShown else { return }
                outOfReachPairing = nil
                cards.caughtUp = nil
            }
            .onDisappear { toasts.withdraw(.connection) }
    }

    private func say(_ posted: Posted?) {
        if let posted {
            toasts.post(posted.toast, about: .connection, stay: posted.stay)
        } else {
            toasts.withdraw(.connection)
        }
    }

    private var posted: Posted? {
        if life.isOutOfReach {
            guard toasts.outOfReachCards == 0 else { return nil }
            let notice = OutOfReachNotice.of(isOffline: life.isOffline)
            let toast = Toast(
                mark: notice.mark, title: notice.title, detail: notice.since(life.outOfReachSince),
                more: more(notice), accessibilityID: AID.noticeOutOfReach)
            return Posted(toast: toast, stay: .untilWithdrawn)
        }
        return isBackShown ? Posted(toast: back, stay: .seconds(4)) : nil
    }

    /// Back in reach, said once his waiting answers have gone (their count, `caughtUp`, comes after the flush that
    /// follows reach), or at once when none waited.
    private var isBackShown: Bool {
        !life.isOutOfReach && outOfReachPairing == cards.pairing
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

    /// Posts a cross-screen listening/working toast while "Hey Life" is active and he is away from the thread.
    func spokenListeningToast() -> some View { modifier(SpokenListeningToast()) }
}

/// Cross-screen visibility for an active "Hey Life" wake or in-flight ask when he is on Messaging or an overlay page.
/// `ToastHost` draws it; tapping Open jumps straight back to the Life thread.
private struct SpokenListeningToast: ViewModifier {
    private enum Status: Equatable {
        case idle
        /// A "Hey Life" ask with no entry yet, as its bubble says it: its level left out, which the toast doesn't draw.
        case heyLife(HeyLifePresentation, id: UUID)
        /// Its end, said once already: the toast it posted goes by itself.
        case heyLifeEndSaid
        case working(String?)
    }

    @Environment(LifeStore.self) private var life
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
        if let id = thread.activityID,
            let entry = thread.entries.first(where: { $0.id == id })
        {
            // The chat in front shows this very ask in its draft's bubble.
            if let chat = door?.chatInFront, DraftReply(life: life, target: chat).entry?.id == id { return .idle }
            let step = thread.live[id]?.step
            let verb = step?.verb ?? entry.progress?.verb
            let what = step?.what ?? entry.progress?.what
            let detail = [verb, what].compactMap { $0?.isEmpty == false ? $0 : nil }.joined(separator: " ")
            return .working(detail.isEmpty ? nil : detail)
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
        case .working(let detail):
            let toast = Toast(
                mark: .wave,
                title: "Working…",
                detail: detail,
                action: Toast.Action(label: "Open") { door?.closeAll(in: .life) },
                accessibilityID: "toast.spokenWorking")
            toasts.post(toast, about: .spokenListening, stay: .untilWithdrawn)
        }
    }
}
