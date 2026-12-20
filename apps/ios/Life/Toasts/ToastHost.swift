import LifeUI
import SwiftUI

/// Where every toast shows: floating at the top of the app, just under the top bars (never over Back or a bar's
/// buttons), newest first, each its own glass capsule. A pure overlay: it pushes no content and masks nothing, and a
/// touch beside a toast reaches the page. `RootView` places it, alone; a sheet covers it.
struct ToastHost: View {
    @Environment(Toasts.self) private var toasts
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?

    /// Inbox and Messaging roots have no top-bar buttons (large title sits below), so toasts float neatly in the
    /// clear band directly below the Dynamic Island instead of covering the large title.
    private var isClearTopBar: Bool {
        guard let door else { return false }
        switch door.selectedTab {
        case .inbox: return door.inboxPath.isEmpty
        case .messaging: return door.messagingPath.isEmpty
        case .life: return false
        }
    }

    var body: some View {
        // One container, so the capsules bend the same light; its spacing is their gap, so at rest none pulls another.
        GlassEffectContainer(spacing: Metrics.Spacing.s) {
            VStack(spacing: Metrics.Spacing.s) {
                ForEach(toasts.stack.shown) { entry in
                    ToastView(entry: entry).appears(AnyTransition(ToastTravel()))
                }
            }
            .frame(maxWidth: .infinity)
        }
        .padding(.top, isClearTopBar ? Metrics.Spacing.xs : Metrics.tapTarget + Metrics.Spacing.s)
        .motion(Motion.toast, value: isClearTopBar)
        // Each toast is felt and, with VoiceOver, heard as it lands.
        .sensoryFeedback(trigger: toasts.arrival) { _, arrival in
            arrival?.toast.isDone == true ? .success : .impact(weight: .light)
        }
        .onChange(of: toasts.arrival) { _, arrival in
            if let arrival { AccessibilityNotification.Announcement(arrival.toast.spoken).post() }
        }
    }
}

/// How a toast comes and goes: its glass forms and dissolves by itself (`glassEffectTransition`), never a faded pane, as
/// it settles the last few points down into place, or lifts off them.
private struct ToastTravel: Transition {
    func body(content: Content, phase: TransitionPhase) -> some View {
        content.offset(y: phase.isIdentity ? 0 : -Metrics.Spacing.l).opacity(phase.isIdentity ? 1 : 0)
    }
}
