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
    @Environment(LifeThread.self) private var thread
    @Environment(ReadStore<PeopleList>.self) private var people
    @Environment(ReadStore<SettingsView>.self) private var settings

    @State private var query = ""
    @State private var kept: SearchKind?
    @State private var finds = HeldFinds()
    @State private var heldSettings: [HeldFinds.Setting] = []
    @FocusState private var isFocused: Bool

    private var words: String { query.trimmingCharacters(in: .whitespacesAndNewlines) }

    var body: some View {
        let isRootTop = door.isTopLayer(nil, in: .search)
        PageRouter(path: Bindable(door).searchPath) {
            ZStack(alignment: .bottom) {
                SearchList(
                    words: life.search.board.words, isTyping: !words.isEmpty, kept: $kept, search: life.search,
                    opened: opened,
                    searched: life.searchRecents.searched,
                    note: { life.noteSearch($0, opening: $1) }, clearHistory: life.forgetSearchHistory,
                    openTurn: { entry, at in Task { await life.openTurn(entry, askedAt: at) } },
                    pick: { query = $0 },
                    retry: { search(isRetry: true) }
                )
                // Its top edge is all Life's (`EdgeBlur`).
                .scrollEdgeEffectHidden(true, for: .top)
                TopScrollBlurOverlay(screen: .chatList)
                BottomTabBlurOverlay(layer: AppTab.search.rawValue)
            }
            .toastsUnderHeader()
            .safeAreaBar(edge: .top, spacing: Metrics.Spacing.zero) {
                let kinds = life.search.board.sections.map(\.kind)
                if !kinds.isEmpty {
                    SearchChips(kinds: kinds, kept: kept.flatMap { kinds.contains($0) ? $0 : nil }) { kept = $0 }
                }
            }
            .environment(\.isTopLayer, isRootTop)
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
            // Someone new since the last time is found too (an unchanged directory answers in one line).
            .task(id: isRootTop) { if isRootTop { await life.refreshPeople() } }
            .onChange(of: isRootTop) { _, top in
                if !top { isFocused = false }
            }
            // A second tap on Search, already there.
            .onChange(of: door.searchFocusAsks) { isFocused = true }
            // The Duo turned: the tabs are built again, his search as it was.
            .onAppear { if query.isEmpty { query = life.search.board.words } }
            .onChange(of: words) { search() }
            .onChange(of: settings.value, initial: true) { readSettings() }
            // The people read join what is found; dropped, all is found again without him typing.
            .onChange(of: people.value == nil) { _, isGone in
                if isGone { search(isRetry: true) } else { life.search.directoryRead(held()) }
            }
            // He hid something, here or on his computer: his words go with what they found.
            .onChange(of: life.search.board.words) { _, asked in
                if asked.isEmpty { query = "" }
            }
            .onChange(of: life.isOutOfReach) { _, isOutOfReach in
                if !isOutOfReach, !life.search.board.failed.isEmpty { search(isRetry: true) }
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
                text: $query,
                focused: $isFocused,
                keys: Composer.keys(
                    isWorking: false, isEditingDraft: false, text: "",
                    filesUp: [], takesFiles: false, canSend: false
                ),
                send: { said, _ in
                    query = said
                    life.noteSearch(said)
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

    private func search(isRetry: Bool = false) {
        let api = life.api
        let awaitsPeople = people.value == nil && !words.isEmpty
        if awaitsPeople, !life.isOutOfReach {
            Task {
                await life.refreshPeople()
                if people.value == nil { life.search.missDirectory() }
            }
        }
        life.search.search(
            query, held: held(), isOutOfReach: life.isOutOfReach, directory: awaitsPeople ? .awaited : .here,
            isRetry: isRetry
        ) { words, tier in
            try await api.searchPhone(query: words, tier: tier, limit: nil)
        }
    }

    /// What he hid since is never named again.
    private var opened: [SearchRecents.Opened] {
        life.searchRecents.opened.filter {
            switch $0.opens {
            case .person(let ref): !life.isPersonHiddenInLife(ref)
            case .matter(let id): !life.isMatterHiddenInLife(id)
            default: true
            }
        }
    }

    // MARK: What this phone holds

    /// Everything to look through as it is now, for `HeldFinds` to go through away from the main thread.
    private func held() -> SearchStore.Held {
        let everyone = (people.value?.people ?? []).map(\.party)
        let hidden = life.showsHiddenInLife ? [] : life.hiddenInLife.personRefs
        let shelf = HeldFinds.Shelf(
            people: hidden.isEmpty ? everyone : everyone.filter { !hidden.contains($0.ref) },
            settings: heldSettings, entries: thread.entries)
        return { [finds] words in await finds.find(words, in: shelf) }
    }

    private func readSettings() {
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
