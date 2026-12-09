import LifeConnector
import LifeUI
import SwiftUI

/// The Messaging tab: its own `NavigationStack` on the door's `messagingPath`, his chat list at its root.
struct MessagingTab: View {
    @Environment(OutsideThreadDoor.self) private var door
    @Environment(LifeStore.self) private var life

    var body: some View {
        NavigationStack(path: Bindable(door).messagingPath) {
            ChatListScreen(list: life.messaging.list)
                .navigationTitle("Messaging")
                .navigationDestination(for: OutsideThreadDoor.Shown.self) { page in
                    OverlayPage(door: door, page: page)
                }
        }
    }
}

/// A chat list (§10.2): Messaging's, or the archived one (`ArchivedChats`). The chats in Life's order, pinned first; the
/// networks' filter and "Archived (N)" on Messaging's alone. Out of reach, the app's own notice (`NoticeBlock`,
/// Messaging's words from `OutOfReachNotice`) stands at the top of the content column, never over it (P6): the rows
/// this session holds stay under it, muted, their swipes and menus off. A network that can't send says so in the same
/// place; its chats keep every mark, each Life's own.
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
        .onAppear { filter = Set(list.sources ?? []) }
        .onChange(of: filter) { _, picked in
            let order = held?.networkReach.map(\.source) ?? []
            Task { await list.filter(picked.isEmpty ? nil : order.filter(picked.contains)) }
        }
        .accessibilityIdentifier(AID.messagingList)
    }

    // MARK: Notices

    /// Life out of reach, then each network that can't send, at the top of the content column.
    @ViewBuilder private var notices: some View {
        if life.isOutOfReach {
            let notice = OutOfReachNotice.of(isOffline: life.isOffline)
            NoticeBlock(
                title: notice.title(since: life.outOfReachSince), message: notice.messagingWords, mark: notice.mark
            )
            .padding(.vertical, Metrics.Spacing.s)
            .transition(Motion.appears)
        }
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
            if held.networkReach.isEmpty {
                ChatListEmpty(
                    title: "Connect your chats on your Mac",
                    message: "WhatsApp, iMessage, Instagram and more show up here once Life reads them.",
                    mark: .bubble)
            } else if list.rows.isEmpty {
                ChatListEmpty(title: emptyTitle)
            }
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
                        Image(systemName: "chevron.right").font(.meta).foregroundStyle(Palette.faint)
                    }
                    .frame(minHeight: Metrics.tapTarget)
                    .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .padding(.vertical, Metrics.Spacing.s)
            }
        } else if life.isOutOfReach {
            ChatListEmpty(title: OutOfReachNotice.of(isOffline: life.isOffline).emptyList)
        } else if case .failed(let why) = list.read.phase {
            PageLoadNotice.failed(why) { Task { await list.refresh() } }
        } else {
            PageLoadingSkeleton(kind: .chatList).transition(Motion.replaces)
        }
    }

    private var emptyTitle: String {
        if list.isArchived { return "Nothing archived" }
        if let only = list.sources, only.count == 1, let network = only.first {
            return "No chats on \(Channel.name(network)) yet"
        }
        return "No chats here yet"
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

/// One chat row of a list: the row as he sees it, its swipes and its menu, each a chat mark tap through
/// `ChatListStore.mark` (one `change_chat_marks`, its `ActionState` in `markRuns`). Off while Life is out of reach.
private struct ChatRowCell: View {
    let list: ChatListStore
    let row: ChatRow
    @Environment(LifeStore.self) private var life

    private var marks: ChatMarks { list.marks(of: row) }
    private var isOff: Bool { life.isOutOfReach }
    private var isUnread: Bool { list.unread(of: row) > 0 || marks.markedUnread }

    var body: some View {
        ChatListRow(
            faces: faces, networks: row.networks, name: row.name,
            time: chatRowTimeOf(row.last.at, now: list.now, calendar: .autoupdatingCurrent), preview: row.previewLine,
            previewMark: previewMark, unread: list.unread(of: row), isMarkedUnread: marks.markedUnread,
            typing: typing, draft: row.draft?.preview, isPinned: marks.pinned != nil, isMuted: isMuted,
            failure: failure, more: more
        )
        // A group's own picture is the chat's, held in memory only; everyone else's face is a person's.
        .environment(isOwnPicture ? life.messaging.chatPictures : life.parties.pictures)
        .opacity(isOff ? Metrics.Opacity.dim : 1)
        .accessibilityIdentifier(AID.chatRow)
        .swipeActions(edge: .leading, allowsFullSwipe: true) {
            Button(isUnread ? "Read" : "Unread", systemImage: isUnread ? "message" : "message.badge") {
                tap(isUnread ? .read : .unread)
            }
            .tint(Palette.ai)
            .disabled(isOff)
        }
        .swipeActions(edge: .trailing, allowsFullSwipe: true) {
            Button(marks.archived ? "Unarchive" : "Archive", systemImage: "archivebox") {
                tap(marks.archived ? .unarchive : .archive)
            }
            .tint(Palette.ai)
            .disabled(isOff)
            muteMenu.tint(Palette.faint).disabled(isOff)
        }
        .contextMenu {
            Group {
                Button(isUnread ? "Mark read" : "Mark unread", systemImage: isUnread ? "message" : "message.badge") {
                    tap(isUnread ? .read : .unread)
                }
                Button {
                    tap(marks.pinned == nil ? .pin : .unpin)
                } label: {
                    Label(marks.pinned == nil ? "Pin" : "Unpin", systemImage: marks.pinned == nil ? "pin" : "pin.slash")
                    Text("Only in Life")
                }
                muteMenu
                Button {
                    tap(marks.archived ? .unarchive : .archive)
                } label: {
                    Label(marks.archived ? "Unarchive" : "Archive", systemImage: "archivebox")
                    Text("Only in Life")
                }
            }
            .disabled(isOff)
        }
        .accessibilityHint(isOff ? OutOfReachNotice.of(isOffline: life.isOffline).messagingWords : "")
        .sensoryFeedback(.selection, trigger: marks)
    }

    @ViewBuilder private var muteMenu: some View {
        if isMuted {
            Button("Unmute", systemImage: "bell") { tap(.unmute) }
        } else {
            Menu {
                Button("For 1 hour") { tap(.mute(.hour)) }
                Button("For 8 hours") { tap(.mute(.eightHours)) }
                Button("For 1 week") { tap(.mute(.week)) }
                Button("Always") { tap(.mute(.always)) }
            } label: {
                Label("Mute", systemImage: "bell.slash")
                Text("Only in Life")
            }
        }
    }

    private func tap(_ mark: ChatMarkTap) { Task { await list.mark(row, mark) } }

    private var isMuted: Bool {
        switch marks.mutedUntil {
        case .always: true
        case .until(let end): end > list.now
        case nil: false
        }
    }

    private var isOwnPicture: Bool { !row.pictureIDs.chat.isEmpty }

    /// A group's members past the faces Life sent.
    private var more: Int {
        if case .stack(_, let more) = row.picture { return more }
        return 0
    }

    private var faces: [ChatFace] {
        switch row.picture {
        case .one(let id): [ChatFace(name: row.name, pictureID: id)]
        case .stack(let ids, _): ids.map { ChatFace(name: row.name, pictureID: $0) }
        // No picture: the name's initial in its hue; a bare number shows the no-one mark.
        case nil: row.name.contains(where: \.isLetter) ? [ChatFace(name: row.name)] : []
        }
    }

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
        return "Not saved: \(failure.reason)"
    }
}
