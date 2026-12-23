import LifeMessaging
import LifeWire
import LifeUI
import SwiftUI
import TipKit

/// The Messaging tab: its own `NavigationStack` on the door's `messagingPath`, his chat list at its root under the
/// networks' filters.
struct MessagingTab: View {
    @Environment(OutsideThreadDoor.self) private var door
    @Environment(LifeStore.self) private var life
    @Environment(MessagingStore.self) private var messaging
    /// Chats passing under the bar.
    @State private var isScrolledUnder = false

    var body: some View {
        PageRouter(path: Bindable(door).messagingPath) {
            ChatListScreen(list: messaging.list)
                .onScrollGeometryChange(for: Bool.self) {
                    $0.contentOffset.y + $0.contentInsets.top > Metrics.Spacing.xs
                } action: { _, isUnder in
                    isScrolledUnder = isUnder
                }
                .toastsUnderHeader()
                .environment(\.isTopLayer, door.isTopLayer(nil, in: .messaging))
                // Always in place: the title and the pills rest at the same height on every visit.
                .safeAreaBar(edge: .top, spacing: Metrics.Spacing.zero) {
                    VStack(spacing: Metrics.Spacing.zero) { if hasFilter { filterRow.appears(Motion.fade) } }
                        .motion(Motion.standard, value: hasFilter)
                        // The system's soft edge ends with the bar, so names passed sharp between the filters: they are gone
                        // before they get there (the owner, 23 Dec 2026).
                        .background {
                            EdgeVeil(edge: .top)
                                .padding(.bottom, -Metrics.CompactTab.veilRise)
                                .ignoresSafeArea(edges: .top)
                                .opacity(isScrolledUnder ? 1 : 0)
                                .motion(Motion.standard, value: isScrolledUnder)
                        }
                }
                .navigationTitle(GlanceCopy.messaging)
                // Small in every state. A large one folds, which changes the bar's height over the pills, and the list trembled
                // between the two on a slow stop near its top (iPhone 17, 23 Dec 2026).
                .navigationBarTitleDisplayMode(.inline)
                .modifier(PhoneControls(scope: "messaging"))
                .safeAreaBar(edge: .bottom, spacing: 0) { CompactTabsSlot() }
                .navigationDestination(for: OutsideThreadDoor.Shown.self) { page in
                    // Each page takes the bar itself, as on Life; a chat page hides them (`hidesTabs`).
                    OverlayPage(door: door, page: page).safeAreaBar(edge: .bottom, spacing: 0) { CompactTabsSlot() }
                }
        }
    }

    private var list: ChatListStore { messaging.list }
    private var networks: [ListedReach] { list.read.value?.networkReach ?? [] }

    /// Drawn from the first frame on the list kept from the last launch; still there with one network left while it holds
    /// a filter, so he can take that off.
    private var hasFilter: Bool { networks.count > 1 || list.sources != nil }

    private var filterRow: some View {
        PlatformFilterBar(
            networks: networks.map { ($0.source, $0.unread) },
            selection: Binding(
                get: { Set(list.sources ?? []) },
                set: { picked in
                    let sources = networks.map(\.source).filter(picked.contains)
                    Task { await list.filter(sources.isEmpty ? nil : sources) }
                }),
            rows: ChatRowsToggle(rows: list.rowsBy) { PhoneSettings.pickMessagingRows($0, life: life) },
            isGroupingOff: life.isOutOfReach
        )
        .padding(.vertical, Metrics.Spacing.xs)
    }
}
