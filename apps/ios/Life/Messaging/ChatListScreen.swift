import LifeThreadState
import LifeMessaging
import LifeNavigation
import LifeReadState
import LifeSettingsMeta
import LifeWire
import LifeUI
import SwiftUI
import TipKit

/// A chat list (§10.2): Messaging's, or the archived one (`ArchivedChats`). The chats in Life's order, pinned first; the
/// networks' filter and "Archived (N)" on Messaging's alone. Out of reach, the app's `ConnectionToast` says so at the
/// top of the screen: the rows this session holds stay at full contrast, still read and opened, only their swipes and
/// menus off. A network that can't send says so in the same place; its chats keep every
/// mark, each Life's own.
struct ChatListScreen: View {
    let list: ChatListStore
    var searchQuery: String = ""
    var messageSearch: ChatMessageSearchStore? = nil
    @Environment(OutsideThreadDoor.self) private var door
    @State private var zoomScope = UUID()
    @Environment(LifeStore.self) private var life
    @Environment(HostUpdates.self) private var hostUpdates
    @Environment(PartyBook.self) private var parties
    /// Scrolled past its top: a filter picked down there starts its chats from their first. Held outside SwiftUI state
    /// so crossing the threshold while scrolling never invalidates the list body.
    @State private var scrollState = ScrollFlag()

    @MainActor private final class ScrollFlag {
        var isScrolled = false
    }

    private var held: ChatList? { list.read.value }
    private var trimmedQuery: String { searchQuery.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var isFiltering: Bool { !trimmedQuery.isEmpty }
    private var searchTokens: [String] { GlobalSearch.tokens(of: trimmedQuery) }
    private var filteredRows: [ChatRow] {
        guard isFiltering else { return list.rows }
        let tokens = searchTokens
        return list.rows.filter {
            GlobalSearch.matches("\($0.name) \($0.last.preview)", tokens: tokens)
        }
    }
    private var extraServerChats: [ChatMessageSearchReply.ChatHead] {
        guard isFiltering, let serverChats = messageSearch?.chats else { return [] }
        let localNames = Set(filteredRows.map { $0.name.lowercased() })
        let localChatRefs = Set(
            filteredRows.compactMap { row -> String? in
                if case .chat(let ref) = row.target { return ref.description }
                return nil
            })
        let allowed = list.sources.flatMap { $0.isEmpty ? nil : Set($0) }
        var seen = Set<String>()
        return serverChats.filter { chat in
            if let allowed, !allowed.contains(chat.source) { return false }
            if localChatRefs.contains(chat.ref) || localNames.contains(chat.name.lowercased()) { return false }
            return seen.insert(chat.ref).inserted
        }
    }
    private var filteredMessageHits: [ChatMessageSearchReply.Hit] {
        guard isFiltering, let hits = messageSearch?.hits else { return [] }
        guard let sources = list.sources, !sources.isEmpty else { return hits }
        let allowed = Set(sources)
        return hits.filter { allowed.contains($0.chat.source) }
    }
    private var wantedPictureIDs: [String] {
        list.pictureIDs
            + extraServerChats.flatMap { $0.picture?.ids ?? [] }
            + filteredMessageHits.flatMap { $0.chat.picture?.ids ?? [] }
    }

    var body: some View {
        ScrollViewReader { reader in
            rows.onChange(of: list.sources) {
                guard scrollState.isScrolled, let first = list.rows.first else { return }
                Motion.animate(Motion.standard) { reader.scrollTo(first.target, anchor: .top) }
            }
        }
    }

    private var rows: some View {
        List {
            Group {
                notices
                content
            }
            .listRowInsets(EdgeInsets(top: 0, leading: Metrics.Spacing.l, bottom: 0, trailing: Metrics.Spacing.l))
            .listRowSeparator(.hidden)
            .listRowBackground(Palette.bg)
        }
        .listStyle(.plain)
        .contentMargins(.top, Metrics.Spacing.s, for: .scrollContent)
        .scrollContentBackground(.hidden)
        .scrollEdgeEffectStyle(.soft, for: .vertical)
        .scrollDismissesKeyboard(.immediately)
        .pageLoading(list.read.isAwaitingFirstValue && !life.isOutOfReach)
        .background(Palette.bg.ignoresSafeArea())
        .onScrollGeometryChange(for: Bool.self) { scroll in
            scroll.contentOffset.y + scroll.contentInsets.top > Metrics.tapTarget
        } action: { _, isPast in
            scrollState.isScrolled = isPast
        }
        .motion(Motion.standard, value: life.isOutOfReach)
        // Chats a filter, a mode or a new message moves slide or fade, each one the same row throughout.
        .motion(Motion.standard, value: filteredRows.map(\.target))
        .refreshes {
            await list.refresh()
            if held?.networkReach.contains(where: { $0.notice != nil }) == true {
                await life.refreshIntegrations()
            }
        }
        // Each time the page shows: `ifNot` the version held, so the archived list (no poll keeps it) is never stale.
        .task { await list.refresh() }
        .task(id: wantedPictureIDs) {
            await parties.pictures.want(wantedPictureIDs)
        }
        .timesFirstRender(list.isArchived ? "archivedChats" : "chatList", ready: held != nil, rows: list.rows.count)
        .accessibilityIdentifier(AID.messagingList)
    }

    // MARK: Notices

    /// Each network that can't send, at the top of the content column (Life out of reach is the app's `ConnectionToast`).
    @ViewBuilder private var notices: some View {
        ForEach(held?.networkReach.filter { $0.notice != nil } ?? [], id: \.source) { network in
            ChatNetworkNotice(
                title: network.notice ?? "",
                message: life.isOutOfReach
                    ? PhoneCopy.connectToChangeChats
                    : network.reach.reads ? "You can still read your chats" : "Pin, mute and archive still work here",
                source: network.source, reach: network.reach
            )
            .padding(.vertical, Metrics.Spacing.s)
            .transition(Motion.appears)
        }
    }

    // MARK: Content

    @ViewBuilder private var content: some View {
        if isFiltering {
            filteredContent
        } else if let held {
            // Life refused what he picked: the chats held stay, and it says so (out of reach is the app's own toast).
            if !list.isShapeRead, case .failed(let why) = list.read.phase {
                PageLoadNotice.failed(why) { Task { await list.refresh() } }
                    .padding(.bottom, Metrics.Spacing.l)
                    .transition(Motion.appears)
            }
            if list.hasNoSource {
                ChatListEmpty(
                    title: "Connect your chats",
                    message: "Read and answer them here",
                    action: ("Choose an app", { door.openSettings(.messagingNetworks, zoom: .from($0)) }))
            } else if list.rows.isEmpty, list.isShapeRead {
                ChatListEmpty(title: empty.title, message: empty.message).transition(Motion.replaces)
            } else if list.rows.isEmpty, life.isOutOfReach {
                notLoaded.transition(Motion.replaces)
            }
            if !list.isArchived, !list.rows.isEmpty { TipView(ChatMarksTip()) }
            ForEach(list.rows, id: \.target) { row in
                ChatRowCell(list: list, row: row)
                    .onAppear { Task { await list.appeared(row) } }
            }
            if list.isReadingEarlier {
                Spinner(size: .small).frame(maxWidth: .infinity).padding(.vertical, Metrics.Spacing.l)
            }
            if !list.isArchived, held.archivedCount > 0 {
                let archivedSource = zoomID(zoomScope, "archived")
                Button {
                    door.prepareListSelection()
                    door.open(.messaging(.archivedChats), zoom: .from(archivedSource))
                } label: {
                    HStack(spacing: Metrics.Spacing.m) {
                        Text("Archived (\(held.archivedCount))").font(.line).foregroundStyle(Palette.muted)
                        Spacer(minLength: 0)
                        RowValue()
                    }
                    .frame(minHeight: Metrics.tapTarget)
                    .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .pageZoomSource(archivedSource)
                .padding(.vertical, Metrics.Spacing.s)
            }
        } else if life.isOutOfReach {
            notLoaded
        } else if case .failed(let why) = list.read.phase {
            PageLoadNotice.failed(why) { Task { await list.refresh() } }
        }
    }

    @ViewBuilder private var filteredContent: some View {
        let chats = filteredRows
        let moreChats = extraServerChats
        let hits = filteredMessageHits
        let tokens = searchTokens
        let isSearching = messageSearch?.isSearching == true
        let hasAnyChats = !chats.isEmpty || !moreChats.isEmpty
        if hasAnyChats {
            // There before any message is found: the chats he aims at never move down under it.
            SettingsGroupTitle(title: "Chats", isFirst: true)
            ForEach(chats, id: \.target) { row in
                ChatRowCell(list: list, row: row, isFound: true)
            }
            ForEach(moreChats, id: \.ref) { chat in
                serverChatRow(chat, tokens: tokens)
            }
        }
        if !hits.isEmpty {
            SettingsGroupTitle(title: "Messages", isFirst: !hasAnyChats)
            ForEach(hits, id: \.message.id) { hit in
                messageHitRow(hit, tokens: tokens)
            }
        }
        if !hasAnyChats, hits.isEmpty, !isSearching {
            ChatListEmpty(title: "Nothing found", message: "Try another name or word", mark: .search)
                .transition(Motion.fade)
        }
        if isSearching {
            Spinner(size: .small).foregroundStyle(Palette.muted)
                .frame(maxWidth: .infinity, minHeight: Metrics.tapTarget)
                .accessibilityLabel("Searching messages")
                .transition(Motion.fade)
        }
        if messageSearch?.hasFailed == true {
            SettingsAside(
                text: hostUpdates.isUpdatingComputer
                    ? "Your computer is updating. Showing chats on your \(DestinationCopy.device)."
                    : life.isUnknownPhone
                        ? "Your computer doesn’t know this \(DestinationCopy.phone) right now. Showing chats on your \(DestinationCopy.device)."
                        : "Your computer isn’t answering. Showing chats on your \(DestinationCopy.device)."
            )
            .transition(Motion.fade)
        }
    }

    @ViewBuilder private func serverChatRow(_ chat: ChatMessageSearchReply.ChatHead, tokens: [String]) -> some View {
        if let ref = ChatRef(chat.ref) {
            let source = zoomID(zoomScope, "chat-\(chat.ref)")
            SearchRow(
                title: chat.name,
                detail: NetworkName.name(chat.source),
                tokens: tokens,
                zoom: source
            ) {
                door.prepareListSelection()
                door.open(
                    .messaging(.chatPage(ChatPagePresentation(target: .chat(ref), name: chat.name))),
                    zoom: .from(source)
                )
            } leading: {
                ChatFace(
                    name: chat.name, kind: chat.partyKind, picture: chat.picture
                ).badged(networks: [chat.source])
            }
        }
    }

    @ViewBuilder private func messageHitRow(_ hit: ChatMessageSearchReply.Hit, tokens: [String]) -> some View {
        if let ref = ChatRef(hit.chat.ref) {
            let source = zoomID(zoomScope, "msg-\(hit.message.id)")
            let who = hit.message.fromMe ? "You" : hit.message.senderName.flatMap { $0 == hit.chat.name ? nil : $0 }
            let words = GlobalSearch.excerpt(of: GlobalSearch.plainSnippet(hit.message.snippet), tokens: tokens)
            SearchRow(
                title: hit.chat.name,
                time: Self.parseInstant(hit.message.at).map {
                    chatRowTimeOf($0, now: list.now, calendar: .autoupdatingCurrent)
                },
                detail: who.map { "\($0): \(words)" } ?? words,
                tokens: tokens,
                zoom: source
            ) {
                let around = MessageRef(hit.message.id)
                door.prepareListSelection()
                door.open(
                    .messaging(
                        .chatPage(ChatPagePresentation(target: .chat(ref), name: hit.chat.name, around: around))),
                    zoom: .from(source)
                )
            } leading: {
                ChatFace(
                    name: hit.chat.name, kind: hit.chat.partyKind, picture: hit.chat.picture
                ).badged(networks: [hit.chat.source])
            }
        }
    }

    private static func parseInstant(_ text: String) -> Date? {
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

    private var notLoaded: some View {
        ChatListEmpty(title: "Chats haven’t loaded", message: "Pull down to try again")
    }

    /// What an empty list says: the archive, one network, or the networks picked.
    private var empty: (title: String, message: String) {
        if list.isArchived { return ("Nothing archived", "Swipe a chat to archive it") }
        if let only = list.sources, only.count == 1, let network = only.first {
            return ("No chats on \(NetworkName.name(network)) yet", "Chats from \(NetworkName.name(network)) show here")
        }
        return ("No chats here yet", "Chats from these networks show here")
    }

}

/// Shared by the list, conversation and chat info. The integration read coalesces simultaneous requests.
struct ChatNetworkNotice: View {
    let title: String
    var message: String?
    let source: String
    let reach: NetworkReach?

    @Environment(LifeStore.self) private var life
    @Environment(ReadStore<IntegrationList>.self) private var integrations
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(OutsideThreadDoor.self) private var door
    @State private var zoomScope = UUID()
    @State private var stepReturn = ComputerStepReturn()

    var body: some View {
        let candidate = reach?.state == .signedOut && !life.isOutOfReach ? source : nil
        let refreshID: String? =
            !life.isOutOfReach && (reach?.state == .signedOut || reach?.state == .connecting || reach?.state == .down)
            ? "\(source):\(reach?.state.rawValue ?? "")"
            : nil
        let step = reach?.computerStep(for: source, integrations: integrations.value, settings: settings.value)
        HStack(spacing: Metrics.Spacing.s) {
            let integration = integrations.value?.integration(ofNetwork: source)
            let needsAccess = candidate != nil && integration?.isStoppedByAccess == true
            let detail =
                life.isOutOfReach
                ? message
                : (reach?.noticeMessage(for: source, integration: integration, defaultMessage: message) ?? message)
            NoticeBlock(
                title: needsAccess ? "\(NetworkName.name(source)) needs access" : title,
                message: detail, mark: .alert)
            if let candidate, let reach {
                let card = needsAccess ? nil : life.signInCard(for: candidate)
                if let ref = card?.signInPINRef(for: candidate) {
                    let pinSource = zoomID(zoomScope, "pin-\(candidate)")
                    Button(PhoneCopy.showSignInPIN) { door.openAsk(.ref(ref), zoom: .from(pinSource)) }
                        .buttonStyle(.pill(.filled, size: .compact))
                        .fixedSize()
                        .pageZoomSource(pinSource)
                        .accessibilityLabel("Show \(NetworkName.name(candidate)) PIN")
                } else if let destination = reach.reconnectPage(
                    for: candidate, integrations: integrations.value, card: card)
                {
                    let reconnectSource = zoomID(zoomScope, "reconnect-\(candidate)")
                    Button(PhoneCopy.reconnect) {
                        door.open(.settings(.root(destination)), zoom: .from(reconnectSource))
                    }
                    .buttonStyle(.pill(.filled, size: .compact))
                    .fixedSize()
                    .pageZoomSource(reconnectSource)
                    .accessibilityLabel("Reconnect \(NetworkName.name(candidate))")
                    .accessibilityIdentifier(AID.chatReconnect(candidate))
                } else if let step {
                    let stepSource = zoomID(zoomScope, "step-\(candidate)")
                    let isRepair = step.status == .broken || settings.value?.isStopped(step.id) == true
                    Button(needsAccess ? "Allow access" : "Set up") {
                        door.open(
                            .settings(.setupStep(.init(id: step.id, isRepair: isRepair))), zoom: .from(stepSource))
                    }
                    .buttonStyle(.pill(.filled, size: .compact))
                    .fixedSize()
                    .pageZoomSource(stepSource)
                    .accessibilityLabel(
                        needsAccess
                            ? "Allow access for \(NetworkName.name(candidate))"
                            : "Set up \(NetworkName.name(candidate))"
                    )
                    .accessibilityIdentifier(AID.chatComputerStep(candidate))
                }
            }
        }
        .task(id: refreshID) {
            guard refreshID != nil else { return }
            async let access: Void = life.refreshIntegrations()
            if reach?.state == .signedOut { await life.refreshSettings() }
            await access
        }
        // Done at the computer, seen by the step's own page or on coming back: what it stopped is read again.
        .onChange(of: step?.id, initial: true) { _, offered in stepReturn.offer(offered) }
        .task(id: !life.isOutOfReach && stepReturn.isDone(in: settings.value)) {
            guard !life.isOutOfReach else { return }
            await stepReturn.refreshOnceDone(in: settings.value) { await life.refreshNetworks() }
        }
    }
}
