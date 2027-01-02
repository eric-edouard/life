import LifeMessaging
import LifeNavigation
import LifeReadState
import LifeThreadState
import LifeUI
import LifeWire
import SwiftUI

/// The Search tab: anything in his life but his chats, on the same bottom bar as Life and Messaging. What this phone holds
/// shows as he types and his computer's answers join it (`SearchBoard`); his words and results stay until he clears them.
struct SearchTab: View {
    var settingsCenterY: Binding<CGFloat?>? = nil
    @Environment(OutsideThreadDoor.self) private var door
    @Environment(\.areCompactTabsShown) private var showsTabs
    @Environment(\.systemRailEdge) private var sideBar
    @Environment(LifeStore.self) private var life
    @Environment(SearchHistoryStore.self) private var searchHistory
    @Environment(HiddenContentController.self) private var hidden
    @Environment(LifeThread.self) private var thread
    @Environment(ReadStore<PeopleList>.self) private var people
    @Environment(ReadStore<SettingsView>.self) private var settings

    @State private var kept: SearchKind?
    @State private var finds = HeldFinds()
    @State private var heldSettings: [HeldFinds.Setting] = []
    @State private var settingsRead: SettingsView?
    @FocusState private var isFocused: Bool

    private var words: String { searchHistory.search.query.trimmingCharacters(in: .whitespacesAndNewlines) }

    var body: some View {
        PageRouter(path: Bindable(door).searchPath.rootStack) {
            ZStack(alignment: .bottom) {
                SearchList(
                    words: searchHistory.search.board.words, isTyping: !words.isEmpty, kept: $kept,
                    search: searchHistory.search,
                    opened: opened,
                    searched: searchHistory.recents.searched,
                    note: { searchHistory.note($0, opening: $1) }, clearHistory: searchHistory.forgetHistory,
                    openTurn: { openTurn($0, askedAt: $1) },
                    pick: { searchHistory.search.query = $0 },
                    retry: { search(isRetry: true) }
                )
                // Its top edge is all Life's (`EdgeBlur`).
                .scrollEdgeEffectHidden(true, for: .top)
                TopScrollBlurOverlay(screen: .chatList)
                BottomTabBlurOverlay(layer: AppTab.search.rawValue)
            }
            .searchPageBackground()
            .toastsUnderHeader()
            .safeAreaBar(edge: .top, spacing: Metrics.Spacing.zero) {
                let kinds = searchHistory.search.board.sections.map(\.kind)
                // Their room from his first letter: what is found on the phone first never slides down under them.
                if !searchHistory.search.query.isEmpty {
                    SearchChips(kinds: kinds, kept: kept.flatMap { kinds.contains($0) ? $0 : nil }) { kept = $0 }
                        .readingWidth()
                        .heldOutOfSight(kinds.isEmpty)
                }
            }
            .navigationTitle(GlanceCopy.search)
            .navigationBarTitleDisplayMode(.inline)
            .toolbarTitleDisplayMode(.inline)
            .stationaryNavigationBar()
            .modifier(PhoneControls(scope: AppTab.search.rawValue, centerY: settingsCenterY))
            .safeAreaBar(edge: .bottom, spacing: Metrics.Spacing.zero) {
                VStack(spacing: Metrics.Spacing.zero) {
                    field
                    CompactTabsSlot(layer: AppTab.search.rawValue)
                }
                .padding(.top, Metrics.Spacing.l)
            }
            .preference(key: ChatInteraction.self, value: isFocused ? .typing : .idle)
            .tabRoot(.search) { isTop in
                guard isTop else {
                    isFocused = false
                    return
                }
                // Someone new since the last time is found too (an unchanged directory answers in one line).
                refreshPeople()
            }
            // A second tap on Search, already there.
            .onChange(of: door.searchFocusAsks, initial: RootView.showsDetailBesideRoot) {
                if door.searchFocusAsks > 0 && door.selectedTab == .search { isFocused = true }
            }
            .onChange(of: words) { search() }
            .onChange(of: settings.value, initial: true) { readSettings() }
            // The people read join what is found; dropped, all is found again without him typing.
            .onChange(of: people.value == nil) { _, isGone in
                if isGone { search(isRetry: true) } else { searchHistory.search.directoryRead(held()) }
            }
            .onChange(of: life.isOutOfReach) { _, isOutOfReach in
                if !isOutOfReach, !searchHistory.search.board.failed.isEmpty { search(isRetry: true) }
            }
            .navigationDestination(for: OutsideThreadDoor.Shown.self) { page in
                let destination = OverlayPage(door: door, page: page)
                if page.what.hidesTabs {
                    destination
                } else {
                    destination.safeAreaBar(edge: .bottom, spacing: Metrics.Spacing.zero) {
                        CompactTabsSlot(layer: page.id.uuidString, gap: Metrics.Spacing.l)
                    }
                }
            }
        }
    }

    /// The same field in the same place as Ask Life's and Messaging's.
    private var field: some View {
        ComposerGlass {
            AskComposer(
                prompt: "Search your life",
                text: Bindable(searchHistory.search).query,
                focused: $isFocused,
                keys: Composer.keys(
                    isWorking: false, isEditingDraft: false, text: "",
                    filesUp: [], takesFiles: false, canSend: false
                ),
                send: { said, _ in
                    searchHistory.search.query = said
                    searchHistory.note(said)
                    isFocused = false
                },
                stop: {},
                plus: Glyph(.search, size: 18)
                    .foregroundStyle(Palette.muted)
                    .frame(width: Metrics.tapTarget, height: Metrics.tapTarget),
                act: .save,
                isSearch: true,
                recoveryTarget: "composer:search",
                textFieldID: "search-composer"
            )
            .composerGlassRow(hasLeadingKey: true)
        }
        .composerBarInsets(sideBar: sideBar, isKeyboardUp: isFocused)
    }

    private func openTurn(_ entry: Int, askedAt at: Date?) {
        Task { await life.openTurn(entry, askedAt: at) }
    }

    private func refreshPeople() {
        Task { await life.refreshPeople() }
    }

    private func search(isRetry: Bool = false) {
        let api = life.api
        let awaitsPeople = people.value == nil && !words.isEmpty
        if awaitsPeople, !life.isOutOfReach {
            searchHistory.search.readDirectory {
                await life.refreshPeople()
                return people.value != nil
            }
        }
        searchHistory.search.search(
            searchHistory.search.query, held: held(), isOutOfReach: life.isOutOfReach,
            directory: awaitsPeople ? .awaited : .here,
            isRetry: isRetry
        ) { words, tier in
            try await api.searchPhone(query: words, tier: tier, limit: nil)
        }
    }

    /// What he hid since is never named again.
    private var opened: [SearchRecents.Opened] {
        searchHistory.recents.opened.filter {
            switch $0.opens {
            case .person(let ref): !hidden.isPersonHidden(ref)
            case .matter(let id): !hidden.isMatterHidden(id)
            default: true
            }
        }
    }

    // MARK: What this phone holds

    /// Everything to look through as it is now, for `HeldFinds` to go through away from the main thread.
    private func held() -> SearchStore.Held {
        let everyone = (people.value?.people ?? []).map(\.party)
        let hiddenPeople = hidden.showsHiddenInLife ? [] : hidden.hiddenInLife.personRefs
        let shelf = HeldFinds.Shelf(
            people: hiddenPeople.isEmpty ? everyone : everyone.filter { !hiddenPeople.contains($0.ref) },
            settings: heldSettings, entries: thread.entries)
        return { [finds] words in await finds.find(words, in: shelf) }
    }

    private func readSettings() {
        // Coming back from a page asks again: the same settings are never laid out twice.
        guard heldSettings.isEmpty || settings.value != settingsRead else { return }
        settingsRead = settings.value
        heldSettings = SettingsFind.all(in: settings.value, includesDeveloper: true).map { item in
            HeldFinds.Setting(
                find: SearchFind(
                    id: item.searchID, kind: .settings, title: item.title,
                    detail: item.detail.flatMap { $0 == item.title ? nil : $0 } ?? "", opens: .setting(item.searchID)),
                names: item.names(in: settings.value))
        }
    }
}

extension SettingsFind {
    /// The same setting, found again another day (`SearchFind.Opens.setting`).
    var searchID: String { String(describing: target) }
}
