import LifeConnector
import LifeUI
import SwiftUI

/// The Messaging tab: its own `NavigationStack` on the door's `messagingPath`, the chat list at its root. The list's
/// rows come from `ChatListStore` (with the Kit chat wire, piece C3b); until then it shows its first load
/// (`PageLoadingSkeleton`). Out of reach, the one mark (`OutOfReachLine`) stands at the top of the content column, never
/// over it (P6), and a first load that can't come shows one still line instead of the skeleton.
struct MessagingTab: View {
    @Environment(OutsideThreadDoor.self) private var door
    @Environment(LifeStore.self) private var life

    var body: some View {
        NavigationStack(path: Bindable(door).messagingPath) {
            ScrollView {
                LazyVStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                    if life.isOutOfReach {
                        let notice = OutOfReachNotice.of(isOffline: life.isOffline)
                        OutOfReachLine(
                            notice: notice,
                            line: OutOfReachNotice.line(notice.messagingWords, since: life.outOfReachSince)
                        )
                        .transition(Motion.appears)
                        Text("Your chats show here once Life answers.").font(.line).foregroundStyle(Palette.muted)
                            .padding(.vertical, Metrics.Spacing.s)
                            .transition(Motion.appears)
                    } else {
                        PageLoadingSkeleton(kind: .chatList)
                    }
                }
                .padding(.horizontal, Metrics.Spacing.l)
                .animation(Motion.standard, value: life.isOutOfReach)
            }
            .scrollEdgeEffectStyle(.soft, for: .vertical)
            .background(Palette.bg.ignoresSafeArea())
            .accessibilityIdentifier(AID.messagingList)
            .navigationTitle("Messaging")
            .navigationDestination(for: OutsideThreadDoor.Shown.self) { page in
                OverlayPage(door: door, page: page)
            }
        }
    }
}
