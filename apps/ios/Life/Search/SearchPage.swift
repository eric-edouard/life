import FieldDictation
import LifeMessaging
import LifeNavigation
import LifeReadState
import LifeThreadState
import LifeUI
import LifeWire
import SwiftUI

/// Context-aware global search (`OutsideThread.search`, Version A): reuses `AskComposer` in single-line search mode at
/// the bottom, renders 0 ms on-device matches immediately, and appends Mac FTS + spoken transcripts progressively without
/// shifting rows under the user's thumb.
struct SearchPage: View {
    let presentation: SearchPresentation

    @Environment(LifeStore.self) private var life
    @Environment(MessagingStore.self) private var messaging
    @Environment(LifeThread.self) private var thread
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(OutsideThreadDoor.self) private var door
    @Environment(\.pageID) private var pageID
    @Environment(\.systemRailEdge) private var sideBar

    @State private var query = ""
    @State private var store = SearchStore()
    @FocusState private var isFocused: Bool

    private var trimmed: String { query.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var tokens: [String] { GlobalSearch.tokens(of: trimmed) }

    var body: some View {
        VStack(spacing: Metrics.Spacing.zero) {
            ScrollView {
                LazyVStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                    if trimmed.isEmpty {
                        emptyRecents
                    } else {
                        if life.isOutOfReach || store.failedRemote {
                            offlineNotice
                        }
                        resultSections
                        tierStatus
                        askLifeRow
                    }
                }
                .padding(.horizontal, Metrics.Spacing.l)
                .padding(.top, Metrics.Spacing.s)
                .padding(.bottom, Metrics.Spacing.m)
            }
            .scrollDismissesKeyboard(.interactively)

            searchComposer
                .padding(.horizontal, Metrics.Spacing.s)
                .padding(.top, Metrics.Spacing.xs)
                .padding(.bottom, Metrics.Spacing.s)
        }
        // When compact tabs are at the bottom, TabPager already shrinks the NavigationStack by keyboardOverlap;
        // ignore keyboard safe-area here so the search composer isn't lifted twice.
        .ignoresSafeArea(sideBar == nil ? .keyboard : [], edges: .bottom)
        .navigationTitle(presentation.origin == .messaging ? "Search Messaging" : "Search")
        .navigationBarTitleDisplayMode(.inline)
        .toolbarTitleDisplayMode(.inline)
        .stationaryNavigationBar()
        .task {
            try? await Task.sleep(for: .milliseconds(120))
            isFocused = true
        }
        .onDisappear {
            store.cancel()
        }
        .onChange(of: query) { _, newValue in
            store.update(query: newValue, api: life.api, isOutOfReach: life.isOutOfReach)
        }
    }

    private var searchComposer: some View {
        ComposerGlass {
            HStack(spacing: Metrics.Spacing.s) {
                Glyph(.search, size: 18)
                    .foregroundStyle(Palette.muted)
                    .frame(width: Metrics.ratingMark, height: Metrics.ratingMark)
                DictationField(
                    prompt: presentation.origin == .messaging ? "Search chats and Life" : "Search Life",
                    text: $query,
                    axis: .horizontal,
                    focused: $isFocused
                )
                .submitLabel(.search)
                .onSubmit {
                    guard !trimmed.isEmpty else { return }
                    escalateToAskLife(trimmed)
                }
                Button {
                    if !query.isEmpty {
                        query = ""
                    } else {
                        closeSearch()
                    }
                } label: {
                    Glyph(.close, size: 15)
                        .foregroundStyle(Palette.muted)
                        .frame(width: Metrics.ratingMark, height: Metrics.ratingMark)
                        .background(Circle().fill(Palette.tint))
                        .contentShape(.circle)
                }
                .buttonStyle(.plain)
                .accessibilityLabel(query.isEmpty ? "Close search" : "Clear search")
            }
            .composerGlassRow(hasLeadingKey: true)
        }
    }

    // MARK: - Tier 0 (0 ms on-device)

    private var localPeople: [PersonRow] {
        guard !tokens.isEmpty else { return [] }
        return Array(
            (life.people.value?.people ?? []).filter { row in
                GlobalSearch.matches("\(row.party.name) \(row.party.line ?? "")", tokens: tokens)
            }.prefix(5))
    }

    private var localChats: [ChatRow] {
        guard !tokens.isEmpty else { return [] }
        return Array(
            messaging.list.rows.filter { row in
                GlobalSearch.matches("\(row.name) \(row.last.preview)", tokens: tokens)
            }.prefix(5))
    }

    private var localTurns: [ThreadEntry] {
        guard !tokens.isEmpty else { return [] }
        return Array(
            thread.entries.reversed().filter { entry in
                GlobalSearch.matches("\(entry.words) \(entry.answer ?? "")", tokens: tokens)
            }.prefix(4))
    }

    private var localSettings: [SettingsFind] {
        guard !trimmed.isEmpty, presentation.origin == .life else { return [] }
        return Array(SettingsFind.matches(trimmed, in: settings.value).prefix(4))
    }

    private var hasAnyHits: Bool {
        !localPeople.isEmpty || !localChats.isEmpty || !store.chatHits.isEmpty || !localTurns.isEmpty
            || !store.lifeHits.isEmpty || !store.transcriptHits.isEmpty || !localSettings.isEmpty
    }

    // MARK: - Sections

    @ViewBuilder private var emptyRecents: some View {
        let recentChats = Array(messaging.list.rows.prefix(4))
        if !recentChats.isEmpty {
            sectionHeader("Recent chats")
            ForEach(recentChats, id: \.target) { row in
                chatRowButton(row)
            }
        }
        Text("Search people, messages, Life answers, spoken transcripts, or settings.")
            .font(.line)
            .foregroundStyle(Palette.muted)
            .padding(.top, Metrics.Spacing.m)
    }

    @ViewBuilder private var resultSections: some View {
        let order = GlobalSearch.sectionOrder(for: presentation.origin)
        ForEach(order, id: \.self) { kind in
            section(for: kind)
        }
        if !hasAnyHits, !store.isSearchingFast, !store.isSearchingDeep {
            VStack(spacing: Metrics.Spacing.s) {
                Glyph(.search, size: 22).foregroundStyle(Palette.muted)
                Text("No direct matches")
                    .font(.rowTitle)
                    .foregroundStyle(Palette.fg)
                Text("Try another word, or ask Life below.")
                    .font(.line)
                    .foregroundStyle(Palette.muted)
            }
            .frame(maxWidth: .infinity)
            .padding(.vertical, Metrics.Spacing.xl)
        }
    }

    @ViewBuilder private func section(for kind: GlobalSearch.SectionKind) -> some View {
        switch kind {
        case .people:
            peopleSection
        case .chats:
            chatsSection
        case .messages:
            messagesSection
        case .life:
            lifeSection
        case .transcripts:
            transcriptsSection
        case .settings:
            settingsSection
        }
    }

    @ViewBuilder private var peopleSection: some View {
        if !localPeople.isEmpty {
            sectionHeader("People")
            ForEach(localPeople) { row in
                Button {
                    openPerson(row.party)
                } label: {
                    searchRow(
                        title: row.party.name,
                        detail: row.party.line ?? row.standing() ?? "",
                        leading: Face(party: row.party, size: Metrics.Chat.rowFace)
                    )
                }
                .buttonStyle(.plain)
            }
        }
    }

    @ViewBuilder private var chatsSection: some View {
        if !localChats.isEmpty {
            sectionHeader("Chats")
            ForEach(localChats, id: \.target) { row in
                chatRowButton(row)
            }
        }
    }

    @ViewBuilder private var messagesSection: some View {
        if !store.chatHits.isEmpty {
            sectionHeader("Messages")
            ForEach(store.chatHits, id: \.message.id) { hit in
                Button {
                    openMessageHit(hit)
                } label: {
                    searchRow(
                        title: hit.chat.name,
                        detail: GlobalSearch.plainSnippet(hit.message.snippet),
                        meta: hit.chat.source,
                        leading: Face(
                            name: hit.chat.name, kind: hit.chat.partyKind, pictureID: hit.chat.picture?.id,
                            size: Metrics.Chat.rowFace
                        )
                    )
                }
                .buttonStyle(.plain)
            }
        }
    }

    @ViewBuilder private var lifeSection: some View {
        let mergedLife = mergedLifeHits()
        if !mergedLife.isEmpty {
            sectionHeader("Life thread")
            ForEach(mergedLife) { item in
                Button {
                    openLifeHit(item)
                } label: {
                    searchRow(
                        title: item.title,
                        detail: item.snippet,
                        leading: iconWell(.life, tint: Palette.ai)
                    )
                }
                .buttonStyle(.plain)
            }
        }
    }

    @ViewBuilder private var transcriptsSection: some View {
        if !store.transcriptHits.isEmpty {
            sectionHeader("Spoken transcripts")
            ForEach(store.transcriptHits) { hit in
                Button {
                    openTranscriptHit(hit)
                } label: {
                    searchRow(
                        title: hit.title,
                        detail: hit.snippet,
                        leading: iconWell(.wave, tint: Palette.fg)
                    )
                }
                .buttonStyle(.plain)
            }
        }
    }

    @ViewBuilder private var settingsSection: some View {
        if !localSettings.isEmpty {
            sectionHeader("Settings")
            ForEach(localSettings) { item in
                Button {
                    openSetting(item)
                } label: {
                    searchRow(
                        title: item.title,
                        detail: item.detail ?? "Settings",
                        leading: iconWell(.settings, tint: Palette.fg)
                    )
                }
                .buttonStyle(.plain)
            }
        }
    }

    @ViewBuilder private var tierStatus: some View {
        if store.isSearchingFast {
            HStack(spacing: Metrics.Spacing.s) {
                Spinner(size: .small).foregroundStyle(Palette.muted)
                Text("Searching older messages and Life history…")
                    .font(.line)
                    .foregroundStyle(Palette.muted)
            }
            .padding(.vertical, Metrics.Spacing.s)
        } else if store.isSearchingDeep {
            HStack(spacing: Metrics.Spacing.s) {
                Spinner(size: .small).foregroundStyle(Palette.muted)
                Text("Checking spoken transcripts…")
                    .font(.line)
                    .foregroundStyle(Palette.muted)
            }
            .padding(.vertical, Metrics.Spacing.s)
        }
        ForEach(store.notices, id: \.self) { line in
            Text(line)
                .font(.meta)
                .foregroundStyle(Palette.muted)
                .padding(.vertical, Metrics.Spacing.xs)
        }
    }

    private var offlineNotice: some View {
        HStack(spacing: Metrics.Spacing.s) {
            Text("Mac unreachable. Showing on-device matches.")
                .font(.line)
                .foregroundStyle(Palette.flag)
            Spacer(minLength: Metrics.Spacing.s)
            Button("Retry") {
                store.retry(api: life.api, isOutOfReach: life.isOutOfReach)
            }
            .font(.line)
            .foregroundStyle(Palette.fg)
            .padding(.horizontal, Metrics.Spacing.m)
            .padding(.vertical, Metrics.Spacing.xs)
            .background(Capsule().fill(Palette.tint))
            .buttonStyle(.plain)
        }
        .padding(Metrics.Spacing.m)
        .background(RoundedRectangle(cornerRadius: Metrics.Radius.block).fill(Palette.wash))
    }

    private var askLifeRow: some View {
        Button {
            escalateToAskLife(trimmed)
        } label: {
            HStack(spacing: Metrics.Spacing.s) {
                Glyph(.life, size: 16).foregroundStyle(Palette.ai)
                Text("Ask Life about “\(trimmed)”")
                    .font(.body15)
                    .foregroundStyle(Palette.ai)
                    .lineLimit(2)
                Spacer(minLength: Metrics.Spacing.s)
                Text("↗").font(.body15).foregroundStyle(Palette.ai)
            }
            .padding(Metrics.Spacing.m)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(RoundedRectangle(cornerRadius: Metrics.Radius.block).fill(Palette.wash))
        }
        .buttonStyle(.plain)
        .padding(.top, Metrics.Spacing.s)
    }

    // MARK: - Helpers & Navigation

    private struct LifeHitItem: Identifiable {
        let id: String
        let title: String
        let snippet: String
        let localID: UUID?
    }

    private func mergedLifeHits() -> [LifeHitItem] {
        var seen = Set<String>()
        var out: [LifeHitItem] = []
        for entry in localTurns {
            let key = entry.words.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            seen.insert(key)
            out.append(
                LifeHitItem(
                    id: "local:\(entry.id.uuidString)",
                    title: entry.words,
                    snippet: entry.answer ?? "",
                    localID: entry.id
                ))
        }
        for hit in store.lifeHits {
            let key = hit.title.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            guard !seen.contains(key) else { continue }
            out.append(LifeHitItem(id: hit.id, title: hit.title, snippet: hit.snippet, localID: nil))
        }
        return out
    }

    private func sectionHeader(_ title: String) -> some View {
        Text(title)
            .font(.heading)
            .foregroundStyle(Palette.muted)
            .padding(.top, Metrics.Spacing.m)
    }

    private func iconWell(_ name: Glyph.Mark, tint: Color) -> some View {
        Glyph(name, size: 17)
            .foregroundStyle(tint)
            .frame(width: Metrics.Chat.rowFace, height: Metrics.Chat.rowFace)
            .background(RoundedRectangle(cornerRadius: Metrics.Radius.control).fill(Palette.tint))
    }

    private func chatRowButton(_ row: ChatRow) -> some View {
        Button {
            openChat(row)
        } label: {
            searchRow(
                title: row.name,
                detail: row.last.preview,
                meta: row.source,
                leading: Face(
                    name: row.name, kind: row.partyKind, pictureID: nil,
                    size: Metrics.Chat.rowFace, isGroup: row.isGroup
                )
            )
        }
        .buttonStyle(.plain)
    }

    private func searchRow<Leading: View>(
        title: String, detail: String, meta: String? = nil, leading: Leading
    ) -> some View {
        HStack(spacing: Metrics.Spacing.m) {
            leading
            VStack(alignment: .leading, spacing: Metrics.Spacing.tight) {
                HStack(spacing: Metrics.Spacing.s) {
                    Text(title)
                        .font(.rowTitle)
                        .foregroundStyle(Palette.fg)
                        .lineLimit(1)
                    if let meta, !meta.isEmpty {
                        Text(meta)
                            .font(.meta)
                            .foregroundStyle(Palette.muted)
                            .lineLimit(1)
                    }
                }
                if !detail.isEmpty {
                    Text(detail)
                        .font(.line)
                        .foregroundStyle(Palette.muted)
                        .lineLimit(2)
                }
            }
            Spacer(minLength: Metrics.Spacing.zero)
        }
        .padding(.vertical, Metrics.Spacing.xs)
        .contentShape(.rect)
    }

    private func closeSearch() {
        isFocused = false
        door.closeOverlays()
    }

    private func openPerson(_ party: Party) {
        isFocused = false
        door.swap(pageID, for: .profile(ProfilePresentation(ref: party.ref, name: party.name)))
    }

    private func openChat(_ row: ChatRow) {
        isFocused = false
        let target = ChatPagePresentation(target: row.target, name: row.name)
        if presentation.origin == .messaging {
            door.swap(pageID, for: .chatPage(target))
        } else {
            door.closeOverlays(animated: false)
            door.open(.chatPage(target), zoom: .system)
        }
    }

    private func openMessageHit(_ hit: ChatMessageSearchReply.Hit) {
        isFocused = false
        guard let chatRef = ChatRef(hit.chat.ref) else { return }
        let msgRef = MessageRef(hit.message.id)
        let target = ChatPagePresentation(target: .chat(chatRef), name: hit.chat.name, around: msgRef)
        if presentation.origin == .messaging {
            door.swap(pageID, for: .chatPage(target))
        } else {
            door.closeOverlays(animated: false)
            door.open(.chatPage(target), zoom: .system)
        }
    }

    private func openLifeHit(_ item: LifeHitItem) {
        isFocused = false
        door.closeOverlays(animated: false)
        door.closeAll(in: .life, animated: false)
        if let localID = item.localID {
            thread.scroll.go(.entry(localID))
        } else {
            thread.ask(item.title, screen: MainSessionScreen(tab: "life"), input: .typed)
        }
    }

    private func openTranscriptHit(_ hit: PhoneSearchHit) {
        isFocused = false
        door.closeOverlays(animated: false)
        door.closeAll(in: .life, animated: false)
        thread.ask(
            "Show me the spoken transcript from \(hit.title): “\(hit.snippet)”",
            screen: MainSessionScreen(tab: "life"), input: .typed)
    }

    private func openSetting(_ item: SettingsFind) {
        isFocused = false
        switch item.target {
        case .setting(let key):
            door.closeOverlays(animated: false)
            door.open(.settings(.setting(key)), zoom: .system)
        case .path(let path):
            door.swap(pageID, for: .settingsPage(path))
        case .computerScreen:
            door.closeOverlays(animated: false)
            door.open(.computerScreen, zoom: .system)
        }
    }

    private func escalateToAskLife(_ words: String) {
        isFocused = false
        door.closeOverlays(animated: false)
        door.closeAll(in: .life, animated: false)
        thread.ask(words, screen: MainSessionScreen(tab: "life"), input: .typed)
    }
}
