import LifeMessaging
import LifeReadState
import LifeWire
import LifeUI
import SwiftUI
import TipKit

/// One chat row of a list: the row as he sees it, a tap opening its chat page out of it, its swipes and its menu
/// (`ChatListStore.acts`), each a chat mark tap through `ChatListStore.mark` (one `change_local_chat_state`, its `ActionState`
/// in `markRuns`). Out of reach the row reads as ever, at full contrast, and still opens; it doesn't swipe and its
/// menu's entries, Mute's menu included, are off.
struct ChatRowCell: View {
    let list: ChatListStore
    let row: ChatRow
    @Environment(\.isEveryAppInstalled) private var isEveryAppInstalled
    @Environment(LifeStore.self) private var life
    @Environment(PartyBook.self) private var parties
    @Environment(MessagingStore.self) private var messaging
    @Environment(OutsideThreadDoor.self) private var door

    private var marks: ChatMarks { list.marks(of: row) }
    private var acts: ChatRowActs { list.acts(of: row) }

    var body: some View {
        Button {
            door.open(
                .chatPage(ChatPagePresentation(target: row.target, name: row.name)), zoom: .from(zoomID))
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
            // Only Read can also request receipts, independently for each chat.
            ForEach(acts.menu.filter(Self.isRead), id: \.self) { act($0, isInMenu: true).disabled(!acts.isEnabled) }
            if let open = row.open,
                open.isShown(isInstalled: { isAppInstalled($0, isEveryAppInstalled: isEveryAppInstalled) })
            {
                Button {
                    openChat(open)
                } label: {
                    Label {
                        Text(open.label)
                    } icon: {
                        Glyph.image(.open)
                    }
                }
            }
            Section(PhoneCopy.onlyInLife) {
                ForEach(acts.menu.filter { !Self.isRead($0) }, id: \.self) {
                    act($0, isInMenu: true).disabled(!acts.isEnabled)
                }
                Picker("Notifications…", selection: Binding(get: { marks.notify }, set: { tap(.notify($0)) })) {
                    ForEach(ChatInfoContent.notifyChoices(), id: \.choice) { choice in
                        Text(choice.name).tag(choice.choice)
                    }
                }
                .disabled(!acts.isEnabled)
                if let hideTarget {
                    Button {
                        toggleHidden(hideTarget)
                    } label: {
                        Label {
                            Text(marks.hiddenInLife ? "Show in Life" : PhoneCopy.hideInLife)
                        } icon: {
                            Glyph.image(marks.hiddenInLife ? .tick : .hidden)
                        }
                    }
                    .disabled(!acts.isEnabled)
                }
            }
        }
        .haptic(.selection, trigger: marks)
    }

    /// The page grows out of its row and shrinks back into it.
    private var zoomID: String { "chat \(row.target)" }

    private var label: some View {
        ChatListRow(
            avatar: row.face, networks: row.networks,
            time: chatRowTimeOf(row.last.at, now: list.now, calendar: .autoupdatingCurrent), preview: row.previewLine,
            previewMark: previewMark, unread: list.unread(of: row), isMarkedUnread: marks.markedUnread,
            typing: typing, draft: row.draft?.preview, isPinned: marks.pinned != nil, isMuted: list.isMuted(row),
            failure: failure, members: row.members
        )
        .equatable()
    }

    private static func isRead(_ act: ChatRowActs.Act) -> Bool { act == .tap(.read) || act == .tap(.unread) }

    /// One act as a button. Mute is its own menu of choices, or, off, a plain entry that opens nothing.
    @ViewBuilder private func act(_ act: ChatRowActs.Act, isInMenu: Bool = false) -> some View {
        switch act {
        case .mute where acts.isEnabled:
            Menu {
                ForEach(ChatMarkTap.Mute.allCases, id: \.self) { mute in
                    Button(PhoneCopy.mute(mute)) { tap(.mute(mute)) }
                }
            } label: {
                Label {
                    Text(PhoneCopy.mute)
                } icon: {
                    Glyph.image(.muted)
                }
            }
        case .mute:
            Button {
            } label: {
                Label {
                    Text(PhoneCopy.mute)
                } icon: {
                    Glyph.image(.muted)
                }
            }
        case .tap(let mark):
            let (title, image) = Self.words(of: mark, isInMenu: isInMenu)
            let note: String? =
                mark == .read && acts.isEnabled && !messaging.isUnpairedToSend
                ? readReceiptNote(row.readReceiptSources) : nil
            Button {
                tap(mark)
            } label: {
                Label {
                    Text(title)
                    if isInMenu, let note { Text(note) }
                } icon: {
                    Glyph.image(image)
                }
            }
            .accessibilityHint(note ?? "")
        }
    }

    /// Its words and Life's mark (`Glyph`, drawn for a system menu or swipe by `Glyph.image`), never a system symbol.
    private static func words(of mark: ChatMarkTap, isInMenu: Bool) -> (String, Glyph.Mark) {
        switch mark {
        case .read: (isInMenu ? UICopy.markAsRead : GlanceCopy.read, .tick)
        case .unread: (isInMenu ? UICopy.markAsUnread : GlanceCopy.unread, .bubble)
        case .pin: (PhoneCopy.pin, .pinned)
        case .unpin: ("Unpin", .pinned)
        case .mute: (PhoneCopy.mute, .muted)
        case .unmute: (PhoneCopy.unmute, .bell)
        case .archive: (PhoneCopy.archive, .archive)
        case .unarchive: ("Unarchive", .unarchive)
        case .notify: ("Notifications", .bell)
        }
    }

    private func tap(_ mark: ChatMarkTap) { Task { await list.mark(row, mark) } }

    /// Resolved person (across all linked direct chats) when known, else the single chat ref.
    private var hideTarget: HiddenInLifeTarget? {
        if let person = row.person, person != "person:me" {
            return .person(ref: person, name: row.name)
        }
        if let ref = row.ref {
            return .chat(ref: ref, name: row.name)
        }
        return nil
    }

    private func toggleHidden(_ target: HiddenInLifeTarget) {
        let isHidden = marks.hiddenInLife
        Task {
            if isHidden {
                _ = await life.showInLife(target)
            } else {
                _ = await life.hideInLife(target)
            }
        }
    }

    private var typing: String? { row.face.typingLine(list.typing(in: row)) }

    private var previewMark: Glyph.Mark? {
        guard row.reaction == nil else { return nil }
        return switch row.last.kind {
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
    private func openChat(_ open: ChatOpen) { Task { _ = await ChatOpenLink.opens(open) } }

}

/// The marks belong to Life; TipKit keeps this explanation to one display across launches and rows.
struct ChatMarksTip: Tip {
    var title: Text { Text(PhoneCopy.onlyInLife) }
    var message: Text? { Text("Pinning, muting, and archiving stay in Life, not your chat apps.") }
    var options: [any TipOption] { [MaxDisplayCount(1)] }

}

internal func readReceiptNote(_ sources: [String]) -> String? {
    guard !sources.isEmpty else { return nil }
    let networks: String = Set(sources.map { NetworkName.name($0) }).sorted().joined(separator: ", ")
    return "May send read receipts on \(networks)"
}
