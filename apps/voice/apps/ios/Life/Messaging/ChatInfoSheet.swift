import LifeConnector
import LifeUI
import SwiftUI

/// A chat's info (`.chatInfo`), a sheet over its page from a tap on the head: `ChatInfoContent` over the page's chat
/// and its row on a list he holds (`MessagingStore.row(of:)`), each mark one chat mark tap through that list, and "Show
/// hidden messages" the page's own (`ChatPageStore.showsHidden`). Out of reach, the mark heads it and the marks are off.
/// "Open in <app>" joins it with the chat's open link (PR B).
struct ChatInfoSheet: View {
    let target: ChatPageTarget
    @Environment(LifeStore.self) private var life
    @Environment(\.dismiss) private var dismiss

    private var page: ChatPageStore { life.messaging.page(target) }

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
            MessagingOutOfReach()
            if let chat = page.read.value?.chat {
                content(chat)
            } else if life.isOutOfReach {
                // Nothing read: the mark above says it once.
            } else if case .failed(let why) = page.read.phase {
                Text("Life couldn't read this chat: \(why)").font(.line).foregroundStyle(Palette.muted)
            } else {
                Spinner().frame(maxWidth: .infinity).padding(.vertical, Metrics.Spacing.xl)
            }
        }
        .motion(Motion.standard, value: life.isOutOfReach)
        .sheetScroll { SheetHeader { dismiss() } }
        .background(Palette.sheet)
    }

    private func content(_ chat: ChatPageChat) -> some View {
        let held = life.messaging.row(of: target)
        let (faces, more) = ChatFace.of(chat.picture, name: chat.name)
        let isOwnPicture = chat.isGroup && { if case .one = chat.picture { true } else { false } }()
        return ChatInfoContent(
            faces: faces, more: more, name: chat.name, subline: chat.subline, networks: chat.networks,
            networkTrouble: chat.networkReach.notice(Channel.name(chat.networks.first)),
            marks: held.map { marks(of: $0.row, on: $0.list) }, isMarkable: held.map { $0.list.acts(of: $0.row).isEnabled } ?? false,
            offWhy: OutOfReachNotice.of(isOffline: life.isOffline).messagingWords,
            failure: held.flatMap { failure(of: $0.list) }, showsHidden: page.showsHidden,
            tap: { mark in
                guard let held else { return }
                Task { await held.list.mark(held.row, mark) }
            },
            showHidden: { page.showsHidden = $0 }
        )
        // A group's own picture is the chat's, held in memory only; everyone else's face is a person's.
        .environment(isOwnPicture ? life.messaging.chatPictures : life.parties.pictures)
    }

    private func marks(of row: ChatRow, on list: ChatListStore) -> ChatInfoContent.Marks {
        let marks = list.marks(of: row)
        return ChatInfoContent.Marks(
            isPinned: marks.pinned != nil,
            mute: list.isMuted(row)
                ? marks.mutedUntil?.line(now: list.now, calendar: .autoupdatingCurrent) : nil,
            isArchived: marks.archived, isUnread: list.unread(of: row) > 0 || marks.markedUnread)
    }

    private func failure(of list: ChatListStore) -> String? {
        guard case .failed(let failure, _) = list.markRuns[.row(target)] else { return nil }
        return "Not saved: \(failure.reason)"
    }
}
