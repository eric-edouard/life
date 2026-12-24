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

    var body: some View {
        PageRouter(path: Bindable(door).messagingPath) {
            ChatListScreen(list: messaging.list)
                .toastsUnderHeader()
                .environment(\.isTopLayer, door.isTopLayer(nil, in: .messaging))
                // Always in place: the title and the pills rest at the same height on every visit.
                .safeAreaBar(edge: .top, spacing: Metrics.Spacing.zero) {
                    VStack(spacing: Metrics.Spacing.zero) { if hasFilter { filterRow.appears(Motion.fade) } }
                        .motion(Motion.standard, value: hasFilter)
                }
                .navigationTitle(GlanceCopy.messaging)
                // Small in every state. A large one folds, which changes the bar's height over the pills, and the list trembled
                // between the two on a slow stop near its top (iPhone 17, 23 Dec 2026).
                .navigationBarTitleDisplayMode(.inline)
                .modifier(PhoneControls(scope: "messaging"))
                .safeAreaBar(edge: .bottom, spacing: 0) { CompactTabsSlot() }
                .navigationDestination(for: OutsideThreadDoor.Shown.self) { page in
                    // Each page takes the bar itself, as on Life; pages that hide tabs (`ChatPage`, `DraftLandingPage`)
                    // own their own bottom `safeAreaBar` so an outer zero-height bar never cancels the native `.soft`
                    // bottom scroll edge blur on compact iPhones.
                    if page.what.hidesTabs {
                        OverlayPage(door: door, page: page)
                    } else {
                        OverlayPage(door: door, page: page).safeAreaBar(edge: .bottom, spacing: 0) { CompactTabsSlot() }
                    }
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
        .padding(.top, Metrics.Spacing.xs)
        .padding(.bottom, Metrics.Spacing.s)
    }
}
