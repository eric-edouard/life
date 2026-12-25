import LifeMessaging
import LifeNavigation
import LifeReadState
import LifeThreadState
import LifeUI
import LifeWire
import SwiftUI

/// Global search (`OutsideThread.search`): reuses `ComposerGlass` + `DictationField` at the bottom in the exact same
/// frame as `AskField`, so transitioning from Ask Life to Search keeps Liquid Glass intact with zero glitch. What this
/// phone holds shows as he types; his messages, Life's answers and what was said aloud follow from his computer. A
/// result opens over the search, which is as he left it when he comes back; Life's answers open where they stand in
/// the Life chat.
struct SearchPage: View {
    let presentation: SearchPresentation

    @Environment(LifeStore.self) private var life
    @Environment(MessagingStore.self) private var messaging
    @Environment(LifeThread.self) private var thread
    @Environment(PartyBook.self) private var parties
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(OutsideThreadDoor.self) private var door
    @Environment(\.isTopLayer) private var isTopLayer
    @Environment(\.systemRailEdge) private var sideBar
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    @State private var query = ""
    @State private var store = SearchStore()
    @State private var zoomScope = UUID()
    @State private var hintIndex = 0
    @FocusState private var isFocused: Bool

    private static let focusDelay: Duration = .milliseconds(220)
    private static let hintInterval: Duration = .seconds(2.6)
    private static let emptyHints = [
        "People & organizations",
        "Messages across your apps",
        "What you asked Life",
        "Moments said aloud",
        "Any setting",
    ]

    var body: some View {
        let words = query.trimmingCharacters(in: .whitespacesAndNewlines)
        let found = Found(words, on: self)
        Group {
            if words.isEmpty {
                emptyState
            } else {
                List {
                    Group {
                        ForEach(GlobalSearch.sectionOrder(for: presentation.origin), id: \.self) {
                            section($0, of: found)
                        }
                        if found.isEmpty, !store.isSearching {
                            ChatListEmpty(
                                title: "Nothing found", message: "Try another word, or ask Life", mark: .search
                            )
                            .transition(Motion.fade)
                        }
                        askLife(words)
                        status
                    }
                    .listRowInsets(
                        EdgeInsets(top: 0, leading: Metrics.Spacing.l, bottom: 0, trailing: Metrics.Spacing.l)
                    )
                    .listRowSeparator(.hidden)
                    .listRowBackground(Palette.bg)
                }
                .listStyle(.plain)
                .scrollContentBackground(.hidden)
                .scrollEdgeEffectStyle(.soft, for: .vertical)
                .scrollDismissesKeyboard(.interactively)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .navigationTitle("Search")
        .navigationBarTitleDisplayMode(.inline)
        .toolbarTitleDisplayMode(.inline)
        .stationaryNavigationBar()
        .safeAreaBar(edge: .bottom, spacing: Metrics.Spacing.zero) {
            searchComposer
                .padding(.top, Metrics.Spacing.l)
        }
        .task { await focusAfterZoom() }
        .task(id: words.isEmpty && !reduceMotion) {
            await rotateEmptyHints(isActive: words.isEmpty && !reduceMotion)
        }
        .onChange(of: query) { search() }
        .onChange(of: life.isOutOfReach) { _, isOutOfReach in
            if !isOutOfReach, store.hasFailed { search(isRetry: true) }
        }
        .task(id: found.pictureIDs) { await parties.pictures.want(found.pictureIDs) }
        .accessibilityIdentifier(AID.searchPage)
    }

    private var emptyState: some View {
        VStack(spacing: Metrics.Spacing.m) {
            Glyph(.search, size: 28)
                .foregroundStyle(Palette.faint)
            Text("Search your life")
                .font(.header)
                .foregroundStyle(Palette.fg)
            Text(Self.emptyHints[hintIndex])
                .font(.titleLight)
                .foregroundStyle(Palette.muted)
                .contentTransition(.opacity)
                .multilineTextAlignment(.center)
                .id(hintIndex)
                .transition(Motion.fade)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .padding(.horizontal, Metrics.gutter)
        .contentShape(.rect)
        .onTapGesture { isFocused = false }
        .accessibilityAddTraits(.isButton)
    }

    private var searchComposer: some View {
        ComposerGlass {
            AskComposer(
                prompt: presentation.origin == .messaging ? "Search chats and Life" : "Search Life",
                text: $query,
                focused: $isFocused,
                keys: Composer.keys(
                    isWorking: false, isEditingDraft: false, text: query,
                    filesUp: [], takesFiles: false, canSend: !life.isOutOfReach
                ),
                send: { words, input in
                    let trimmed = words.trimmingCharacters(in: .whitespacesAndNewlines)
                    guard !trimmed.isEmpty, !life.isOutOfReach else { return }
                    leaveForLife()
                    thread.ask(trimmed, screen: MainSessionScreen(tab: "life"), input: input)
                },
                stop: {},
                plus: Glyph(.search, size: 18)
                    .foregroundStyle(Palette.muted)
                    .frame(width: Metrics.tapTarget, height: Metrics.tapTarget),
                recoveryTarget: "composer:search",
                textFieldID: "search-composer"
            )
            .composerGlassRow(hasLeadingKey: true)
        }
        .composerBarInsets(sideBar: sideBar, isKeyboardUp: door.keyboardRoom > 0)
    }

    private func search(isRetry: Bool = false) {
        store.update(query: query, api: life.api, isOutOfReach: life.isOutOfReach, isRetry: isRetry)
    }

    private func focusAfterZoom() async {
        do { try await Task.sleep(for: Self.focusDelay) } catch { return }
        if isTopLayer { isFocused = true }
    }

    private func rotateEmptyHints(isActive: Bool) async {
        guard isActive else { return }
        while !Task.isCancelled {
            do { try await Task.sleep(for: Self.hintInterval) } catch { return }
            guard !Task.isCancelled else { break }
            Motion.animate(Motion.standard) { hintIndex = (hintIndex + 1) % Self.emptyHints.count }
        }
    }

    // MARK: Found

    /// One of Life's answers, once, whether this phone holds it or his computer found it.
    private struct Turn: Identifiable {
        let id: String
        let entry: Int?
        let local: UUID?
        let title: String
        let detail: String
        let at: Date?
    }

    /// Everything the words match now, this phone's own first.
    private struct Found {
        let tokens: [String]
        var people: [PersonRow] = []
        var chats: [ChatRow] = []
        var messages: [ChatMessageSearchReply.Hit] = []
        var turns: [Turn] = []
        var transcripts: [PhoneSearchHit] = []
        var settings: [SettingsFind] = []

        @MainActor init(_ words: String, on page: SearchPage) {
            let tokens = GlobalSearch.tokens(of: words)
            self.tokens = tokens
            guard !tokens.isEmpty else { return }
            // Someone he names comes before someone whose line mentions the word.
            let everyone = page.life.people.value?.people ?? []
            let named = everyone.filter { GlobalSearch.matches($0.party.name, tokens: tokens) }
            let mentioned = everyone.filter { row in
                GlobalSearch.matches("\(row.party.name) \(row.party.line ?? "")", tokens: tokens)
                    && !named.contains { $0.id == row.id }
            }
            people = Array((named + mentioned).prefix(5))
            chats = Array(
                page.messaging.list.rows.filter {
                    GlobalSearch.matches("\($0.name) \($0.last.preview)", tokens: tokens)
                }.prefix(5))
            messages = page.store.messages
            transcripts = page.store.transcripts
            if page.presentation.origin == .life {
                // One whose name says it, before one found by its other words.
                let matches = SettingsFind.matches(words, in: page.settings.value)
                let isNamed = { (item: SettingsFind) in GlobalSearch.matches(item.title, tokens: tokens) }
                settings = Array((matches.filter(isNamed) + matches.filter { !isNamed($0) }).prefix(4))
            }
            turns = Self.turns(on: page, tokens: tokens)
        }

        @MainActor private static func turns(on page: SearchPage, tokens: [String]) -> [Turn] {
            let held = page.thread.entries.reversed().lazy.compactMap { entry -> Turn? in
                let answer = AnswerPart.plainText(of: page.thread.parts(of: entry))
                guard GlobalSearch.matches("\(entry.words) \(answer)", tokens: tokens) else { return nil }
                return Turn(
                    id: entry.entry.map { "\($0)" } ?? entry.id.uuidString, entry: entry.entry, local: entry.id,
                    title: entry.words, detail: GlobalSearch.excerpt(of: answer, tokens: tokens), at: entry.at)
            }.prefix(4)
            let shown = Set(held.compactMap(\.entry))
            return held
                + page.store.turns.filter { hit in hit.turnId.map { !shown.contains($0) } ?? false }.map {
                    Turn(
                        id: "\($0.turnId ?? 0)", entry: $0.turnId, local: nil, title: $0.title, detail: $0.snippet,
                        at: SearchPage.instant($0.at))
                }
        }

        var isEmpty: Bool {
            people.isEmpty && chats.isEmpty && messages.isEmpty && turns.isEmpty && transcripts.isEmpty
                && settings.isEmpty
        }
        var pictureIDs: [String] {
            people.compactMap(\.party.picture?.id) + chats.flatMap(\.pictureIDs)
                + messages.compactMap(\.chat.picture?.id)
        }
    }

    private static func instant(_ text: String) -> Date? {
        do {
            return try Date.ISO8601FormatStyle(includingFractionalSeconds: true).parse(text)
        } catch {
            do {
                return try Date.ISO8601FormatStyle().parse(text)
            } catch {
                return nil
            }
        }
    }

    private func time(_ at: Date?) -> String? {
        at.map { chatRowTimeOf($0, now: messaging.list.now, calendar: .autoupdatingCurrent) }
    }

    // MARK: Sections

    @ViewBuilder private func section(_ kind: GlobalSearch.SectionKind, of found: Found) -> some View {
        switch kind {
        case .people:
            if !found.people.isEmpty { title("People") }
            ForEach(found.people) { row in
                let source = zoomID(zoomScope, row.id)
                SearchRow(title: row.party.name, detail: row.party.line, tokens: found.tokens, zoom: source) {
                    door.open(
                        .profile(ProfilePresentation(ref: row.party.ref, name: row.party.name)), zoom: .from(source))
                } leading: {
                    Face(party: row.party, size: Metrics.Chat.rowFace)
                }
            }
        case .chats:
            if !found.chats.isEmpty { title("Chats") }
            ForEach(found.chats, id: \.target, content: chat)
        case .messages:
            if !found.messages.isEmpty { title("Messages") }
            ForEach(found.messages, id: \.message.id) { message($0, tokens: found.tokens) }
        case .life:
            if !found.turns.isEmpty { title("Asked Life") }
            ForEach(found.turns) { turn in
                SearchRow(
                    title: turn.title, time: time(turn.at), detail: turn.detail, tokens: found.tokens,
                    zoom: zoomID(zoomScope, "turn \(turn.id)")
                ) {
                    openTurn(turn)
                } leading: {
                    SearchMark(mark: .life)
                }
            }
        case .transcripts:
            if !found.transcripts.isEmpty { title("Said aloud") }
            ForEach(found.transcripts) { transcript($0, tokens: found.tokens) }
        case .settings:
            if !found.settings.isEmpty { title("Settings") }
            ForEach(found.settings) { item in
                let source = zoomID(zoomScope, "setting \(item.id)")
                SearchRow(
                    title: item.title, detail: item.detail == item.title ? nil : item.detail, tokens: found.tokens,
                    zoom: source
                ) {
                    door.openSettings(item, in: settings.value, zoom: .from(source))
                } leading: {
                    SearchMark(mark: .settings)
                }
            }
        }
    }

    private func title(_ words: String, isFirst: Bool = false) -> some View {
        SettingsGroupTitle(title: words, isFirst: isFirst)
    }

    private func chat(_ row: ChatRow) -> some View {
        ChatRowCell(list: messaging.list, row: row, isFound: true)
    }

    @ViewBuilder private func message(_ hit: ChatMessageSearchReply.Hit, tokens: [String]) -> some View {
        if let ref = ChatRef(hit.chat.ref) {
            let source = zoomID(zoomScope, hit.message.id)
            let who = hit.message.fromMe ? "You" : hit.message.senderName.flatMap { $0 == hit.chat.name ? nil : $0 }
            let words = GlobalSearch.excerpt(of: GlobalSearch.plainSnippet(hit.message.snippet), tokens: tokens)
            SearchRow(
                title: hit.chat.name, time: time(Self.instant(hit.message.at)),
                detail: who.map { "\($0): \(words)" } ?? words, tokens: tokens, zoom: source
            ) {
                let around = MessageRef(hit.message.id)
                door.open(
                    .chatPage(ChatPagePresentation(target: .chat(ref), name: hit.chat.name, around: around)),
                    on: presentation.origin, zoom: .from(source))
            } leading: {
                ChatFace(
                    name: hit.chat.name, kind: hit.chat.partyKind, picture: hit.chat.picture.map { .one($0.id) }
                ).badged(networks: [hit.chat.source])
            }
        }
    }

    @ViewBuilder private func transcript(_ hit: PhoneSearchHit, tokens: [String]) -> some View {
        if let conversation = hit.conversationId {
            let source = zoomID(zoomScope, hit.id)
            SearchRow(
                title: hit.title.replacingOccurrences(of: " · Pendant", with: ""), time: time(Self.instant(hit.at)),
                detail: GlobalSearch.excerpt(of: hit.snippet, tokens: tokens), tokens: tokens, zoom: source
            ) {
                door.open(.ask(.evidence(conversation)), zoom: .from(source))
            } leading: {
                SearchMark(mark: .wave)
            }
        }
    }

    /// Always last, and always there: whatever a word can't find, Life can.
    private func askLife(_ words: String) -> some View {
        Button {
            leaveForLife()
            thread.ask(words, screen: MainSessionScreen(tab: "life"), input: .typed)
        } label: {
            HStack(spacing: Metrics.Spacing.m) {
                SearchMark(mark: .life)
                Text("Ask Life “\(words)” ↗").font(.titleLight).foregroundStyle(Palette.ai)
                    .lineLimit(2).multilineTextAlignment(.leading)
                Spacer(minLength: Metrics.Spacing.zero)
            }
            .padding(.vertical, Metrics.Spacing.s + Metrics.Spacing.optical)
            .contentShape(.rect)
        }
        .buttonStyle(SpringPressStyle(pressedScale: 0.98))
        .disabled(life.isOutOfReach)
        .accessibilityIdentifier(AID.searchAskLife)
    }

    /// Under everything, so its coming and going moves nothing.
    @ViewBuilder private var status: some View {
        if store.isSearching {
            Spinner(size: .small).foregroundStyle(Palette.muted)
                .frame(maxWidth: .infinity, minHeight: Metrics.tapTarget)
                .accessibilityLabel("Searching")
                .transition(Motion.fade)
        }
        let notes = store.hasFailed ? ["Your computer isn’t answering. This is what your iPhone holds."] : store.notices
        ForEach(notes, id: \.self) { SettingsAside(text: $0).transition(Motion.fade) }
    }

    // MARK: Opening

    private func openTurn(_ turn: Turn) {
        leaveForLife()
        if let entry = turn.entry {
            Task { await life.openTurn(entry, askedAt: turn.at) }
        } else if let local = turn.local {
            thread.scroll.go(.entry(local))
        }
    }

    private func leaveForLife() {
        if presentation.origin == .messaging { door.closeSearch() }
        door.closeAll(in: .life, animated: false)
    }
}
