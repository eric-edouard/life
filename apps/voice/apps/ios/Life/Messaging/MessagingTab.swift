import LifeConnector
import LifeUI
import SwiftUI

/// The Messaging tab: its own `NavigationStack` on the door's `messagingPath`, the chat list at its root. The list's
/// rows come from `ChatListStore` (with the Kit chat wire, piece C3b); until then it shows its first load
/// (`PageLoadingSkeleton`). Out of reach, the app's own notice (`NoticeBlock`, Messaging's words from
/// `OutOfReachNotice`) stands at the top of the content column, never over it (P6). With no list held yet, one line where
/// the rows start says when they come; once C3b holds a list, it stays under the notice, muted, its acts off (§10.2).
struct MessagingTab: View {
    @Environment(OutsideThreadDoor.self) private var door
    @Environment(LifeStore.self) private var life

    var body: some View {
        NavigationStack(path: Bindable(door).messagingPath) {
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    if life.isOutOfReach {
                        let notice = OutOfReachNotice.of(isOffline: life.isOffline)
                        VStack(spacing: Metrics.Spacing.xxl) {
                            NoticeBlock(
                                title: notice.title(since: life.outOfReachSince), message: notice.messagingWords,
                                mark: notice.mark)
                            Text(notice.emptyList).font(.line).foregroundStyle(Palette.muted)
                                .multilineTextAlignment(.center).frame(maxWidth: .infinity)
                        }
                        .transition(Motion.replaces)
                    } else {
                        PageLoadingSkeleton(kind: .chatList).transition(Motion.replaces)
                    }
                }
                .padding(.horizontal, Metrics.Spacing.l)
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
