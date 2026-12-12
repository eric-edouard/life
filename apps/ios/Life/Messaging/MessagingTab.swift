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
            Group {
                if life.messaging.search.query.isEmpty {
                    ChatListScreen(list: life.messaging.list)
                } else {
                    ChatSearchResults(search: life.messaging.search)
                }
            }
            // Always in place: the large title and the pills rest at the same height on every visit.
            .searchable(
                text: $words, placement: .navigationBarDrawer(displayMode: .always), prompt: "Search chats and messages"
            )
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
}

/// A chat list (§10.2): Messaging's, or the archived one (`ArchivedChats`). The chats in Life's order, pinned first; the
/// networks' filter and "Archived (N)" on Messaging's alone. Out of reach, the app's own notice (`NoticeBlock`,
/// Messaging's words from `OutOfReachNotice`) stands at the top of the content column, never over it (P6): the rows
/// this session holds stay under it at full contrast, still read and opened, only their swipes and menus off; with
/// none held, the notice alone says it. A network that can't send says so in the same place; its chats keep every
/// mark, each Life's own.

/// One chat row of a list: the row as he sees it, a tap opening its chat page out of it, its swipes and its menu
/// (`ChatListStore.acts`), each a chat mark tap through `ChatListStore.mark` (one `change_local_chat_state`, its `ActionState`
/// in `markRuns`). Out of reach the row reads as ever, at full contrast, and still opens; it doesn't swipe and its
/// menu's entries, Mute's menu included, are off.
