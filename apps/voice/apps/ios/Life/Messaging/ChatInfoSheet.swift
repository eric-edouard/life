import LifeConnector
import LifeUI
import SwiftUI

/// A chat's info (`.chatInfo`), a sheet over its page from a tap on the head: `ChatInfoContent` over the page's chat
/// and its marks (`ChatPageStore.marks`, from the page's own read, so they show however the chat was opened), each
/// mark one chat mark tap (`ChatPageStore.mark`), and "Show hidden messages" the page's own
/// (`ChatPageStore.showsHidden`). Out of reach, the mark heads it and the marks are off.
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
        let (faces, more) = ChatFace.of(chat.picture, name: chat.name)
        let isOwnPicture = chat.isGroup && { if case .one = chat.picture { true } else { false } }()
        return ChatInfoContent(
            faces: faces, more: more, name: chat.name, subline: chat.subline, networks: chat.networks,
            networkTrouble: chat.networkReach.notice(Channel.name(chat.networks.first)),
            marks: page.marks.map(shown), isMarkable: !life.isOutOfReach,
            offWhy: OutOfReachNotice.of(isOffline: life.isOffline).messagingWords,
            failure: failure, showsHidden: page.showsHidden,
            tap: { mark in Task { await page.mark(mark) } },
            showHidden: { page.showsHidden = $0 }
        )
        // A group's own picture is the chat's, held in memory only; everyone else's face is a person's.
        .environment(isOwnPicture ? life.messaging.chatPictures : life.parties.pictures)
    }

    /// The page's marks as the sheet's rows show them: unread is his "Mark unread" alone, since the open page is read.
    private func shown(_ marks: ChatMarks) -> ChatInfoContent.Marks {
        let now = life.messaging.list.now
        return ChatInfoContent.Marks(
            isPinned: marks.pinned != nil,
            mute: marks.isMuted(at: now) ? marks.mutedUntil?.line(now: now, calendar: .autoupdatingCurrent) : nil,
            isArchived: marks.archived, isUnread: marks.markedUnread)
    }

    private var failure: String? {
        guard case .failed(let failure, _) = page.markRun else { return nil }
        return "Not saved: \(failure.reason)"
    }
}
