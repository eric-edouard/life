import LifeMessaging
import LifeWire
import LifeUI
import SwiftUI
import TipKit

/// The Messaging tab: its own `NavigationStack` on the door's `messagingPath`, his chat list at its root, and search
/// across every chat in its bar, the networks' filter under it: while he has typed words, their answers stand in for the
/// list (`ChatSearchResults`).
struct MessagingTab: View {
    @Environment(OutsideThreadDoor.self) private var door
    @Environment(LifeStore.self) private var life
    @Environment(MessagingStore.self) private var messaging
    @State private var words = ""
    @State private var pull = ListPull()
    /// Chats passing under the bar.
    @State private var isScrolledUnder = false

    var body: some View {
        PageRouter(path: Bindable(door).messagingPath) {
            // One container, not a `Group`: the search field keeps the keyboard as its answers replace the list.
            ZStack {
                if messaging.search.query.isEmpty {
                    ChatListScreen(list: messaging.list)
                } else {
                    ChatSearchResults(search: messaging.search)
                }
            }
            .scrollDismissesKeyboard(.immediately)
            .onScrollGeometryChange(for: CGFloat.self) {
                max(0, -($0.contentOffset.y + $0.contentInsets.top))
            } action: { [pull] _, y in
                pull.y = y
            }
            .onScrollGeometryChange(for: Bool.self) {
                $0.contentOffset.y + $0.contentInsets.top > Metrics.Spacing.xs
            } action: { _, isUnder in
                isScrolledUnder = isUnder
            }
            .toastsUnderHeader()
            .environment(\.isTopLayer, door.isTopLayer(nil, in: .messaging))
            // Always in place: the large title, the field and the pills rest at the same height on every visit.
            .safeAreaBar(edge: .top, spacing: Metrics.Spacing.zero) {
                VStack(spacing: Metrics.Spacing.zero) {
                    searchBar
                    if hasFilter { filterRow.appears(Motion.fade) }
                }
                .motion(Motion.standard, value: hasFilter)
                .modifier(MovesWithTitle(pull: pull))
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
            .onChange(of: words) { _, words in messaging.search.type(words) }
            .navigationTitle(GlanceCopy.messaging)
            // Large in every state: the title never jumps as the list fills or empties.
            .navigationBarTitleDisplayMode(.large)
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

    /// Drawn from the first frame on the list kept from the last launch. Never over search answers, which are every
    /// network's; still there with one network left while it holds a filter, so he can take that off.
    private var hasFilter: Bool {
        messaging.search.query.isEmpty && (networks.count > 1 || list.sources != nil)
    }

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
        .padding(.bottom, Metrics.Spacing.xs)
    }

    private var searchBar: some View {
        BarSearchField(prompt: "Search chats and messages", words: $words)
            .padding(.horizontal, Metrics.Spacing.l).padding(.vertical, Metrics.Spacing.xs)
    }
}

/// How far he pulls the list past its top: new every frame, so only what moves with it reads it.
@Observable private final class ListPull { var y: CGFloat = 0 }

/// The large title comes down with a pulled list: what stands under it goes along, never crossed by it.
private struct MovesWithTitle: ViewModifier {
    let pull: ListPull

    func body(content: Content) -> some View { content.offset(y: pull.y) }
}
