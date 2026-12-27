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
    @FocusState private var isFocused: Bool

    private var words: String { query.trimmingCharacters(in: .whitespacesAndNewlines) }

    var body: some View {
        let isRootTop = door.isTopLayer(nil, in: .search)
        PageRouter(path: Bindable(door).searchPath) {
            ZStack(alignment: .bottom) {
                SearchList(
                    words: words, kept: $kept, search: life.search, opened: opened,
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
                let kinds = words.isEmpty ? [] : life.search.board.sections.map(\.kind)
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
            .onChange(of: words) { search() }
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
                if people.value == nil { life.search.directoryRead(nil) }
            }
        }
        life.search.search(
            query, local: held(), isOutOfReach: life.isOutOfReach, directory: awaitsPeople ? .awaited : .here,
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

    private func held() -> [SearchFind] {
        let tokens = GlobalSearch.tokens(of: words)
        guard !tokens.isEmpty else { return [] }
        return heldPeople(tokens) + heldSettings(tokens) + heldTurns(tokens)
    }

    /// Someone he names comes before someone whose line mentions the word.
    private func heldPeople(_ tokens: [String]) -> [SearchFind] {
        let everyone = (people.value?.people ?? []).map(\.party)
            .filter { life.showsHiddenInLife || !life.isPersonHiddenInLife($0.ref) }
        let named = everyone.filter { GlobalSearch.matches($0.name, tokens: tokens) }
        let refs = Set(named.map(\.ref))
        let mentioned = everyone.filter {
            !refs.contains($0.ref) && GlobalSearch.matches("\($0.name) \($0.line ?? "")", tokens: tokens)
        }
        return (named + mentioned).map {
            SearchFind(
                id: $0.ref, kind: .people, title: $0.name, detail: $0.line ?? "", opens: .person($0.ref),
                personRef: $0.ref)
        }
    }

    private func heldSettings(_ tokens: [String]) -> [SearchFind] {
        let found = SettingsFind.matches(words, in: settings.value)
        let isNamed = { (item: SettingsFind) in GlobalSearch.matches(item.title, tokens: tokens) }
        return (found.filter(isNamed) + found.filter { !isNamed($0) }).map { item in
            SearchFind(
                id: item.searchID, kind: .settings, title: item.title,
                detail: item.detail.flatMap { $0 == item.title ? nil : $0 } ?? "", opens: .setting(item.searchID))
        }
    }

    private func heldTurns(_ tokens: [String]) -> [SearchFind] {
        thread.entries.reversed().compactMap { entry in
            let answer = AnswerPart.plainText(of: thread.parts(of: entry))
            guard GlobalSearch.matches("\(entry.words) \(answer)", tokens: tokens) else { return nil }
            return SearchFind(
                id: entry.entry.map(SearchFind.turnID) ?? entry.id.uuidString, kind: .askedLife, title: entry.words,
                detail: GlobalSearch.excerpt(of: answer, tokens: tokens), at: entry.at,
                opens: .turn(entry: entry.entry, local: entry.id))
        }
    }
}

extension SettingsFind {
    /// The same setting, found again another day (`SearchFind.Opens.setting`).
    var searchID: String { String(describing: target) }
}
