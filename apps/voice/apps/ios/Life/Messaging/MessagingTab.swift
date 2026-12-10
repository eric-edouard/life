import LifeConnector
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
        NavigationStack(path: Bindable(door).messagingPath) {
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
            .navigationTitle("Messaging")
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
struct ChatListScreen: View {
    let list: ChatListStore
    @Environment(OutsideThreadDoor.self) private var door
    @Environment(LifeStore.self) private var life
    /// The filter's networks; empty: all.
    @State private var filter: Set<String> = []

    private var held: ChatList? { list.read.value }

    var body: some View {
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
        .scrollContentBackground(.hidden)
        .scrollEdgeEffectStyle(.soft, for: .vertical)
        .background(Palette.bg.ignoresSafeArea())
        .motion(Motion.standard, value: list.rows.map(\.target))
        .motion(Motion.standard, value: life.isOutOfReach)
        .refreshable { await list.refresh() }
        // Each time the page shows: `ifNot` the version held, so the archived list (no poll keeps it) is never stale.
        .task { await list.refresh() }
        .task(id: pictureIDs) {
            async let people: Void = life.parties.pictures.want(pictureIDs.people)
            async let chats: Void = life.messaging.chatPictures.want(pictureIDs.chats)
            _ = await (people, chats)
        }
        .onAppear { if !list.isArchived { filter = Set(list.sources ?? []) } }
        .onChange(of: filter) { _, picked in
            guard !list.isArchived else { return }
            let order = held?.networkReach.map(\.source) ?? []
            Task { await list.filter(picked.isEmpty ? nil : order.filter(picked.contains)) }
        }
        .accessibilityIdentifier(AID.messagingList)
    }

    // MARK: Notices

    /// Life out of reach, then each network that can't send, at the top of the content column.
    @ViewBuilder private var notices: some View {
        if life.isOutOfReach { MessagingOutOfReach().padding(.vertical, Metrics.Spacing.s) }
        DraftLandingNotice(chat: nil)
        ForEach(held?.networkReach.filter { $0.notice != nil } ?? [], id: \.source) { network in
            NoticeBlock(title: network.notice ?? "", message: "Pin, mute and archive still work here", mark: .alert)
                .padding(.vertical, Metrics.Spacing.s)
                .transition(Motion.appears)
        }
    }

    // MARK: Content

    @ViewBuilder private var content: some View {
        if let held {
            if !list.isArchived, held.networkReach.count > 1 {
                PlatformFilterBar(
                    networks: held.networkReach.map { ($0.source, $0.unread) }, selection: $filter
                )
                .listRowInsets(EdgeInsets())
                .padding(.bottom, Metrics.Spacing.xs)
            }
            if list.hasNoSource {
                ChatListEmpty(
                    title: "Connect your chats on your computer",
                    message: "WhatsApp, iMessage, Instagram and more show here once Life reads them")
            } else if list.rows.isEmpty {
                ChatListEmpty(title: empty.title, message: empty.message)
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
                Button {
                    door.open(.archivedChats)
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
                .padding(.vertical, Metrics.Spacing.s)
            }
        } else if life.isOutOfReach {
            // Nothing held: the notice above says it once.
        } else if case .failed(let why) = list.read.phase {
            PageLoadNotice.failed(why) { Task { await list.refresh() } }
        } else {
            PageLoadingSkeleton(kind: .chatList).transition(Motion.replaces)
        }
    }

    /// What an empty list says: the archive, one network, or the networks picked.
    private var empty: (title: String, message: String) {
        if list.isArchived { return ("Nothing archived", "Swipe a chat to archive it") }
        if let only = list.sources, only.count == 1, let network = only.first {
            return ("No chats on \(Channel.name(network)) yet", "Chats from \(Channel.name(network)) show here")
        }
        return ("No chats here yet", "Chats from these networks show here")
    }

    /// The pictures the rows show: people's, and groups' own (held in memory only).
    private var pictureIDs: PictureIDs {
        PictureIDs(
            people: list.rows.flatMap(\.pictureIDs.people), chats: list.rows.flatMap(\.pictureIDs.chat))
    }

    private struct PictureIDs: Equatable {
        let people: [String]
        let chats: [String]
    }
}

/// One chat row of a list: the row as he sees it, a tap opening its chat page out of it, its swipes and its menu
/// (`ChatListStore.acts`), each a chat mark tap through `ChatListStore.mark` (one `change_chat_marks`, its `ActionState`
/// in `markRuns`). Out of reach the row reads as ever, at full contrast, and still opens; it doesn't swipe and its
/// menu's entries, Mute's menu included, are off.
private struct ChatRowCell: View {
    let list: ChatListStore
    let row: ChatRow
    @Environment(\.isEveryAppInstalled) private var isEveryAppInstalled
    @Environment(LifeStore.self) private var life
    @Environment(OutsideThreadDoor.self) private var door

    private var marks: ChatMarks { list.marks(of: row) }
    private var acts: ChatRowActs { list.acts(of: row) }

    var body: some View {
        Button {
            door.open(
                .chatPage(ChatPagePresentation(target: row.target, name: row.name)), zoomFrom: zoomID)
        } label: {
            label
        }
        .buttonStyle(.plain)
        .pageZoomSource(zoomID)
        .accessibilityIdentifier(AID.chatRow)
        .accessibilityHint(acts.isEnabled ? "" : OutOfReachNotice.of(isOffline: life.isOffline).messagingWords)
        .swipeActions(edge: .leading, allowsFullSwipe: true) {
            ForEach(acts.leadingSwipe, id: \.self) { act($0).tint(Palette.muted) }
        }
        .swipeActions(edge: .trailing, allowsFullSwipe: true) {
            // One calm fill, never `ai` (Life's guess or a link, never a mark of his): each act's mark tells them apart.
            ForEach(acts.trailingSwipe, id: \.self) { act($0).tint(Palette.muted) }
        }
        .contextMenu {
            // Read reaches no network either way; the rest are Life's alone, said once as their section's title.
            ForEach(acts.menu.filter(Self.isRead), id: \.self) { act($0, isInMenu: true).disabled(!acts.isEnabled) }
            if let open = row.open,
                open.isShown(isInstalled: { isAppInstalled($0, isEveryAppInstalled: isEveryAppInstalled) })
            {
                Button {
                    Task { _ = await ChatOpenLink.opens(open) }
                } label: {
                    Label {
                        Text(open.label)
                    } icon: {
                        Glyph.image(.open)
                    }
                }
            }
            Section("Only in Life") {
                ForEach(acts.menu.filter { !Self.isRead($0) }, id: \.self) {
                    act($0, isInMenu: true).disabled(!acts.isEnabled)
                }
                Picker("Notifications…", selection: Binding(get: { marks.notify }, set: { tap(.notify($0)) })) {
                    ForEach(ChatInfoContent.notifyChoices(), id: \.choice) { choice in
                        Text(choice.name).tag(choice.choice)
                    }
                }
                .disabled(!acts.isEnabled)
            }
        }
        .sensoryFeedback(.selection, trigger: marks)
    }

    /// The page grows out of its row and shrinks back into it.
    private var zoomID: String { "chat \(row.target)" }

    private var label: some View {
        ChatListRow(
            faces: faces, networks: row.networks, name: row.name,
            time: chatRowTimeOf(row.last.at, now: list.now, calendar: .autoupdatingCurrent), preview: row.previewLine,
            previewMark: previewMark, unread: list.unread(of: row), isMarkedUnread: marks.markedUnread,
            typing: typing, draft: row.draft?.preview, isPinned: marks.pinned != nil, isMuted: list.isMuted(row),
            failure: failure, more: more
        )
        // A group's own picture is the chat's, held in memory only; everyone else's face is a person's.
        .environment(isOwnPicture ? life.messaging.chatPictures : life.parties.pictures)
    }

    private static func isRead(_ act: ChatRowActs.Act) -> Bool { act == .tap(.read) || act == .tap(.unread) }

    /// One act as a button. Mute is its own menu of choices, or, off, a plain entry that opens nothing.
    @ViewBuilder private func act(_ act: ChatRowActs.Act, isInMenu: Bool = false) -> some View {
        switch act {
        case .mute where acts.isEnabled:
            Menu {
                Button("For 1 hour") { tap(.mute(.hour)) }
                Button("For 8 hours") { tap(.mute(.eightHours)) }
                Button("For 1 week") { tap(.mute(.week)) }
                Button("Always") { tap(.mute(.always)) }
            } label: {
                Label {
                    Text("Mute")
                } icon: {
                    Glyph.image(.muted)
                }
            }
        case .mute:
            Button {
            } label: {
                Label {
                    Text("Mute")
                } icon: {
                    Glyph.image(.muted)
                }
            }
        case .tap(let mark):
            let (title, image) = Self.words(of: mark, isInMenu: isInMenu)
            Button {
                tap(mark)
            } label: {
                Label {
                    Text(title)
                } icon: {
                    Glyph.image(image)
                }
            }
        }
    }

    /// Its words and Life's mark (`Glyph`, drawn for a system menu or swipe by `Glyph.image`), never a system symbol.
    private static func words(of mark: ChatMarkTap, isInMenu: Bool) -> (String, Glyph.Mark) {
        switch mark {
        case .read: (isInMenu ? "Mark read" : "Read", .tick)
        case .unread: (isInMenu ? "Mark unread" : "Unread", .bubble)
        case .pin: ("Pin", .pinned)
        case .unpin: ("Unpin", .pinned)
        case .mute: ("Mute", .muted)
        case .unmute: ("Unmute", .bell)
        case .archive: ("Archive", .archive)
        case .unarchive: ("Unarchive", .unarchive)
        case .notify: ("Notifications", .bell)
        }
    }

    private func tap(_ mark: ChatMarkTap) { Task { await list.mark(row, mark) } }

    private var isOwnPicture: Bool { !row.pictureIDs.chat.isEmpty }

    /// Its faces, and a group's members past them.
    private var faces: [ChatFace] { ChatFace.of(row.picture, name: row.name).faces }
    private var more: Int { ChatFace.of(row.picture, name: row.name).more }

    private var typing: String? {
        let names = list.typing(in: row)
        guard !names.isEmpty else { return nil }
        guard row.isGroup else { return "typing…" }
        return names.count == 1 ? "\(names[0]) is typing" : "\(names.formatted(.list(type: .and))) are typing"
    }

    private var previewMark: Glyph.Mark? {
        switch row.last.kind {
        case .photo, .gif: .photo
        case .video: .camera
        case .voice: .wave
        case .file: .doc
        default: nil
        }
    }

    /// The last mark he tapped here, when Life refused it.
    private var failure: String? {
        guard case .failed(let failure, _) = list.markRuns[.row(row.target)] else { return nil }
        return ChatListStore.notSaved(failure)
    }
}

/// The marks belong to Life; TipKit keeps this explanation to one display across launches and rows.
private struct ChatMarksTip: Tip {
    var title: Text { Text("Only in Life") }
    var message: Text? { Text("Pinning, muting, and archiving stay in Life, not your chat apps.") }
    var options: [any TipOption] { [MaxDisplayCount(1)] }
}
