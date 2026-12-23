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
            // Always in place: the large title, the field and the pills rest at the same height on every visit.
            .safeAreaBar(edge: .top, spacing: Metrics.Spacing.zero) {
                VStack(spacing: Metrics.Spacing.zero) {
                    searchBar
                    if hasFilter { filterRow.appears(Motion.fade) }
                }
                .motion(Motion.standard, value: hasFilter)
                .modifier(MovesWithTitle(pull: pull))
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

/// A chat list (§10.2): Messaging's, or the archived one (`ArchivedChats`). The chats in Life's order, pinned first; the
/// networks' filter and "Archived (N)" on Messaging's alone. Out of reach, the app's `ConnectionToast` says so at the
/// top of the screen: the rows this session holds stay at full contrast, still read and opened, only their swipes and
/// menus off. A network that can't send says so in the same place; its chats keep every
/// mark, each Life's own.

/// One chat row of a list: the row as he sees it, a tap opening its chat page out of it, its swipes and its menu
/// (`ChatListStore.acts`), each a chat mark tap through `ChatListStore.mark` (one `change_local_chat_state`, its `ActionState`
/// in `markRuns`). Out of reach the row reads as ever, at full contrast, and still opens; it doesn't swipe and its
/// menu's entries, Mute's menu included, are off.
