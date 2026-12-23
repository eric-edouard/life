import LifeMessaging
import LifeWire
import LifeUI
import SwiftUI
import TipKit

/// The Messaging tab: its own `NavigationStack` on the door's `messagingPath`, his chat list at its root, and search
/// across every chat in its bar: while he has typed words, their answers stand in for the list (`ChatSearchResults`).
struct MessagingTab: View {
    @Environment(OutsideThreadDoor.self) private var door
    @Environment(LifeStore.self) private var life
    @State private var words = ""

    var body: some View {
        PageRouter(path: Bindable(door).messagingPath) {
            // One container, not a `Group`: the search field keeps the keyboard as its answers replace the list.
            ZStack {
                if life.messaging.search.query.isEmpty {
                    ChatListScreen(list: life.messaging.list)
                } else {
                    ChatSearchResults(search: life.messaging.search)
                }
            }
            .scrollDismissesKeyboard(.immediately)
            // Always in place: the large title and the pills rest at the same height on every visit.
            .safeAreaBar(edge: .top, spacing: Metrics.Spacing.zero) { searchBar }
            .onChange(of: words) { _, words in life.messaging.search.type(words) }
            .navigationTitle(GlanceCopy.messaging)
            // Large in every state: the title never jumps as the list fills or empties.
            .navigationBarTitleDisplayMode(.large)
            .safeAreaBar(edge: .bottom, spacing: 0) { CompactTabsSlot() }
            .navigationDestination(for: OutsideThreadDoor.Shown.self) { page in
                // Each page takes the bar itself, as on Life; a chat page hides them (`hidesTabs`).
                OverlayPage(door: door, page: page).safeAreaBar(edge: .bottom, spacing: 0) { CompactTabsSlot() }
            }
        }
    }

    private var searchBar: some View {
        BarSearchField(prompt: "Search chats and messages", words: $words)
            .padding(.horizontal, Metrics.Spacing.l).padding(.vertical, Metrics.Spacing.xs)
    }
}
