import LifeConnector
import LifeUI
import SwiftUI

/// The Messaging tab: its own `NavigationStack` on the door's `messagingPath`, the chat list at its root. The list's
/// rows come from `ChatListStore` (with the Kit chat wire, piece C3b); until then it shows its first load. Out of
/// reach, the one mark (`OutOfReachNotice`) stands at the top of the content column, never over it (P6).
struct MessagingTab: View {
    @Environment(OutsideThreadDoor.self) private var door
    @Environment(LifeStore.self) private var life

    var body: some View {
        NavigationStack(path: Bindable(door).messagingPath) {
            ScrollView {
                LazyVStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                    if life.isOutOfReach {
                        let notice = OutOfReachNotice.of(isOffline: life.isOffline)
                        NoticeBlock(title: notice.title, message: notice.messagingLine, mark: notice.mark)
                            .padding(.bottom, Metrics.Spacing.m)
                            .transition(Motion.appears)
                    }
                    firstLoad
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

    /// The list's first load: 8 rows' shapes while its first page is read.
    private var firstLoad: some View {
        ForEach(0..<8, id: \.self) { _ in
            ChatListRow(faces: [], name: "A chat's name", time: "08:12", preview: "The newest message, two lines")
        }
        .redacted(reason: .placeholder)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Opening")
    }
}
