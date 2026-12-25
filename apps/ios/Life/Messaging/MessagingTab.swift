import LifeMessaging
import LifeNavigation
import LifeWire
import LifeUI
import SwiftUI
import TipKit

/// The Messaging tab: its own `NavigationStack` on the door's `messagingPath`, his chat list at its root under the
/// networks' filters.
struct MessagingTab: View {
    var settingsCenterY: Binding<CGFloat?>? = nil
    @Environment(OutsideThreadDoor.self) private var door
    @Environment(\.areCompactTabsShown) private var showsTabs
    @Environment(LifeStore.self) private var life
    @Environment(MessagingStore.self) private var messaging

    var body: some View {
        PageRouter(path: Bindable(door).messagingPath) {
            ZStack(alignment: .bottom) {
                ChatListScreen(list: messaging.list)
                BottomTabBlurOverlay(layer: AppTab.messaging.rawValue, gap: Metrics.Spacing.l, hasComposer: false)
            }
            .toastsUnderHeader()
            .environment(\.isTopLayer, door.isTopLayer(nil, in: .messaging))
            // Always in place: the title and the pills rest at the same height on every visit. Omit the bar view
            // completely when no filter shows so a zero-height bar never cancels the native top `.soft` blur.
            .safeAreaBar(edge: .top, spacing: Metrics.Spacing.zero) {
                if hasFilter {
                    filterRow.appears(Motion.fade)
                }
            }
            .navigationTitle(GlanceCopy.messaging)
            // Small and stationary in every state: never expands into a large title or minimizes on scroll.
            .navigationBarTitleDisplayMode(.inline)
            .toolbarTitleDisplayMode(.inline)
            .stationaryNavigationBar()
            .modifier(PhoneControls(scope: "messaging", centerY: settingsCenterY))
            .compactSearchZoomSource(scope: "messaging")
            .safeAreaBar(edge: .bottom, spacing: Metrics.Spacing.zero) { tabRoom(under: AppTab.messaging.rawValue) }
            .navigationDestination(for: OutsideThreadDoor.Shown.self) { page in
                let destination = OverlayPage(door: door, page: page)
                // A chat already reserves the tabs below its composer; full-screen pages (Search, files) hide tabs.
                if case .chatPage = page.what {
                    destination
                } else if page.what.hidesTabs {
                    destination
                } else {
                    destination.safeAreaBar(edge: .bottom, spacing: Metrics.Spacing.zero) {
                        tabRoom(under: page.id.uuidString)
                    }
                }
            }
        }
    }

    /// A layer under another keeps its room: it stands still while a page zooms out of it and back.
    /// On the Duo's vertical rail (no compact tabs), keep a subtle bottom safe-area bar so iOS still renders
    /// the native `.soft` bottom scroll-edge blur consistently across all device configurations.
    @ViewBuilder private func tabRoom(under layer: String) -> some View {
        if showsTabs || !door.isFrontLayer(layer) {
            CompactTabsSlot(layer: layer, gap: Metrics.Spacing.l)
        } else {
            ScrollEdgePocket(edge: .bottom)
                .frame(height: Metrics.Spacing.xl)
                .frame(maxWidth: .infinity)
                .allowsHitTesting(false)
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
