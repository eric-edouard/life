import LifeMessaging
import LifeNavigation
import LifeThreadState
import LifeTransport
import LifeWire
import LifeUI
import Observation
import SwiftUI
import TipKit

/// The Messaging tab: its own `NavigationStack` on the door's `messagingPath`, his chat list at its root under the
/// networks' filters, with an inline search composer above `CompactTabs` filtering chats and messages in place.
struct MessagingTab: View {
    var settingsCenterY: Binding<CGFloat?>? = nil
    @Environment(OutsideThreadDoor.self) private var door
    @Environment(\.areCompactTabsShown) private var showsTabs
    @Environment(\.systemRailEdge) private var sideBar
    @Environment(LifeStore.self) private var life
    @Environment(MessagingStore.self) private var messaging

    @State private var searchQuery = ""
    @State private var messageSearch = ChatMessageSearchStore()
    @FocusState private var isSearchFocused: Bool

    var body: some View {
        let isRootTop = door.isTopLayer(nil, in: .messaging)
        PageRouter(path: Bindable(door).messagingPath) {
            ZStack(alignment: .bottom) {
                ChatListScreen(list: messaging.list, searchQuery: searchQuery, messageSearch: messageSearch)
                    // Its top edge is all Life's (`EdgeBlur`).
                    .scrollEdgeEffectHidden(true, for: .top)
                TopScrollBlurOverlay(screen: .chatList)
                BottomTabBlurOverlay(layer: AppTab.messaging.rawValue)
            }
            .toastsUnderHeader()
            .environment(\.isTopLayer, isRootTop)
            // Always in place: the title and the pills rest at the same height on every visit. Omit the bar view
            // completely when no filter shows so a zero-height bar never cancels the native top `.soft` blur.
            .safeAreaBar(edge: .top, spacing: Metrics.Spacing.zero) {
                if hasFilter { filterRow.appears(Motion.fade) }
            }
            .navigationTitle(GlanceCopy.messaging)
            // Small and stationary in every state: never expands into a large title or minimizes on scroll.
            .navigationBarTitleDisplayMode(.inline)
            .toolbarTitleDisplayMode(.inline)
            .stationaryNavigationBar()
            .modifier(PhoneControls(scope: "messaging", centerY: settingsCenterY))
            .safeAreaBar(edge: .bottom, spacing: Metrics.Spacing.zero) {
                VStack(spacing: Metrics.Spacing.zero) {
                    ChatListSearchBar(query: $searchQuery, focused: $isSearchFocused, sideBar: sideBar)
                    CompactTabsSlot(layer: AppTab.messaging.rawValue)
                }
                .padding(.top, Metrics.Spacing.l)
            }
            .preference(key: ChatInteraction.self, value: isSearchFocused ? .typing : .idle)
            .onChange(of: isRootTop) { _, top in
                if !top { isSearchFocused = false }
            }
            // "Search your chats" on the Search tab.
            .onChange(of: door.chatSearchWords, initial: true) { _, words in
                guard let words else { return }
                door.chatSearchWords = nil
                searchQuery = words
            }
            .onChange(of: searchQuery) { _, next in
                messageSearch.update(query: next, api: life.api, isOutOfReach: life.isOutOfReach)
            }
            .onChange(of: life.isOutOfReach) { _, isOutOfReach in
                if !isOutOfReach, messageSearch.hasFailed {
                    messageSearch.update(query: searchQuery, api: life.api, isOutOfReach: false, isRetry: true)
                }
            }
            .navigationDestination(for: OutsideThreadDoor.Shown.self) { page in
                let destination = OverlayPage(door: door, page: page)
                // A chat already reserves the tabs below its composer; full-screen pages (files) hide tabs.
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

/// Bottom Liquid Glass search composer for the Messaging chat list: reuses `ComposerGlass` + `AskComposer` in the exact
/// same frame as Ask Life and `ChatComposer`, with a leading search icon instead of `+` and live filtering (no Send).
private struct ChatListSearchBar: View {
    @Binding var query: String
    var focused: FocusState<Bool>.Binding
    let sideBar: HorizontalEdge?

    var body: some View {
        ComposerGlass {
            AskComposer(
                prompt: "Search chats or messages",
                text: $query,
                focused: focused,
                keys: Composer.keys(
                    isWorking: false, isEditingDraft: false, text: "",
                    filesUp: [], takesFiles: false, canSend: false
                ),
                send: { words, _ in
                    query = words
                    focused.wrappedValue = false
                },
                stop: {},
                plus: Glyph(.search, size: 18)
                    .foregroundStyle(Palette.muted)
                    .frame(width: Metrics.tapTarget, height: Metrics.tapTarget),
                act: .save,
                isSearch: true,
                recoveryTarget: "composer:messaging-search",
                textFieldID: "messaging-search-composer"
            )
            .composerGlassRow(hasLeadingKey: true)
        }
        .composerBarInsets(sideBar: sideBar, isKeyboardUp: focused.wrappedValue)
    }
}

/// Live message search for the Messaging tab (`search_chat_messages` alone), debounced and keeping still-matching hits
/// while typing so results never blink.
@MainActor @Observable
final class ChatMessageSearchStore {
    private static let debounce: Duration = .milliseconds(180)
    private static let limit = 20
    private static let maxQueryLength = 500

    private(set) var chats: [ChatMessageSearchReply.ChatHead] = []
    private(set) var hits: [ChatMessageSearchReply.Hit] = []
    private(set) var isSearching = false
    private(set) var hasFailed = false

    private var activeQuery = ""
    private var task: Task<Void, Never>?

    func update(query raw: String, api: any LifeAPI, isOutOfReach: Bool, isRetry: Bool = false) {
        let query = String(raw.trimmingCharacters(in: .whitespacesAndNewlines).prefix(Self.maxQueryLength))
        guard query != activeQuery || isRetry else { return }
        activeQuery = query
        task?.cancel()
        hasFailed = !query.isEmpty && isOutOfReach
        isSearching = !query.isEmpty && !isOutOfReach
        if query.isEmpty || hasFailed {
            chats = []
            hits = []
        } else {
            let tokens = GlobalSearch.tokens(of: query)
            chats.removeAll { !GlobalSearch.matches($0.name, tokens: tokens) }
            hits.removeAll {
                !GlobalSearch.matches(
                    "\($0.chat.name) \(GlobalSearch.plainSnippet($0.message.snippet))", tokens: tokens
                )
            }
        }
        guard isSearching else { return }
        task = Task { [weak self] in
            do { try await Task.sleep(for: Self.debounce) } catch { return }
            await self?.run(query: query, api: api)
        }
    }

    private func run(query: String, api: any LifeAPI) async {
        do {
            let reply = try await api.searchChatMessages(q: query, limit: Self.limit)
            guard !Task.isCancelled else { return }
            Motion.animate {
                chats = reply.chats
                hits = reply.hits
                hasFailed = false
                isSearching = false
            }
        } catch {
            guard !Task.isCancelled else { return }
            Motion.animate {
                chats = []
                hits = []
                hasFailed = true
                isSearching = false
            }
        }
    }
}
