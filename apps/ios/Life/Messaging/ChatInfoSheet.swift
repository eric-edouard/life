import LifeMessaging
import LifeReadState
import LifeWire
import LifeUI
import SwiftUI

/// A chat's info (`.chatInfo`), a sheet over its page from a tap on the head: `ChatInfoContent` over the page's chat
/// and its marks (`ChatPageStore.marks`, from the page's own read, so they show however the chat was opened), each
/// mark one chat mark tap (`ChatPageStore.mark`), its person's notify pick one `change_local_chat_state {person, notify}`
/// (`ChatListStore.notify(_:for:)`), and "Show hidden messages" the page's own
/// (`ChatPageStore.showsHidden`). Out of reach, the mark heads it and the marks are off.
struct ChatInfoSheet: View {
    let target: ChatPageTarget
    @Environment(LifeStore.self) private var life
    @Environment(ReadStore<SettingsView>.self) private var settingsRead
    @Environment(MessagingStore.self) private var messaging
    @Environment(PartyBook.self) private var parties
    @Environment(\.dismiss) private var dismiss
    /// The row of his newest chat mark tap here, so a refusal shows under it.
    @State private var tapped: ChatInfoContent.Failure.Row?

    private var page: ChatPageStore { messaging.page(target) }

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
            MessagingOutOfReach()
            if let chat = page.read.value?.chat {
                content(chat).transition(Motion.replaces)
                if let subject = chat.instructionSubject {
                    HowLifeHandles(title: "How Life handles \(chat.name)", subject: subject, name: chat.name)
                        .transition(Motion.replaces)
                }
            } else if life.isOutOfReach {
                // Nothing read: the mark above says it once.
            } else if case .failed(let why) = page.read.phase {
                Text("Life couldn’t read this chat: \(why)").font(.line).foregroundStyle(Palette.muted)
            } else {
                PageLoading().padding(.vertical, Metrics.Spacing.xl)
            }
        }
        .motion(Motion.standard, value: life.isOutOfReach)
        .sheetScroll { SheetHeader { dismiss() } }
        .background(Palette.sheet)
    }

    private func content(_ chat: ChatPageChat) -> some View {
        let personDefault = networkNotify(chat.networks.first)
        let person = person(of: chat)
        let hidden = settingsRead.value?.hiddenInLife
        let chatHidden =
            target.chatRef.map {
                SettingsView.HiddenInLife.isChatHidden(hidden, ref: $0, loadedMark: chat.marks.hiddenInLife)
            } ?? false
        let personHidden =
            chat.personNotify.map {
                SettingsView.HiddenInLife.isPersonHidden(hidden, ref: $0.person, loadedMark: $0.hiddenInLife == true)
            } ?? false
        let chatToggle: ((Bool) -> Void)? = target.chatRef.map { ref in
            { hide in
                let item = HiddenInLifeTarget.chat(ref: ref, name: chat.name)
                Task { _ = hide ? await life.hideInLife(item) : await life.showInLife(item) }
            }
        }
        let personToggle: ((Bool) -> Void)? = chat.personNotify.flatMap { info in
            guard info.person != "person:me" else { return nil }
            return { hide in
                let item = HiddenInLifeTarget.person(ref: info.person, name: chat.name)
                Task { _ = hide ? await life.hideInLife(item) : await life.showInLife(item) }
            }
        }
        return ChatInfoContent(
            avatar: chat.face, subline: chat.subline, networks: chat.networks, open: chat.open,
            networkNotices: page.networkNotices.map {
                ChatNetworkNotice(
                    title: $0.title, message: PhoneCopy.everythingBelowWorks, source: $0.source, reach: $0.reach)
            },
            receiptNote: messaging.isUnpairedToSend || life.isOutOfReach
                ? nil : readReceiptNote(page.readReceiptSources),
            marks: page.marks.map(shown), person: person,
            chatDefault: person.map { $0.notify ?? personDefault } ?? personDefault, personDefault: personDefault,
            isMarkable: !life.isOutOfReach, offWhy: OutOfReachNotice.of(isOffline: life.isOffline).messagingWords,
            failure: failure, isHiddenInLife: chatHidden, isPersonHiddenInLife: personHidden,
            showsHidden: page.showsHidden,
            tap: { mark in
                tapped = Self.row(of: mark)
                Task { await page.mark(mark) }
            },
            notifyPerson: { notify in
                guard let person = chat.personNotify?.person else { return }
                Task { await messaging.list.notify(notify, for: .person(person)) }
            },
            hideChat: chatToggle,
            hidePerson: personToggle,
            showHidden: { page.showsHidden = $0 }
        )
    }

    /// The page's marks as the sheet's rows show them: unread is his "Mark as unread" alone, since the open page is read.
    private func shown(_ marks: ChatMarks) -> ChatInfoContent.Marks {
        let now = messaging.list.now
        return ChatInfoContent.Marks(
            isPinned: marks.pinned != nil,
            mute: marks.isMuted(at: now) ? marks.mutedUntil?.line(now: now, calendar: .autoupdatingCurrent) : nil,
            isArchived: marks.archived, isUnread: marks.markedUnread, notify: marks.notify)
    }

    /// A 1:1's person as the sheet's notify row shows them: his newest pick here, else the page's read.
    private func person(of chat: ChatPageChat) -> ChatInfoContent.Person? {
        chat.personNotify.map {
            ChatInfoContent.Person(
                name: chat.name, notify: messaging.list.notify(of: .person($0.person), read: $0.notify))
        }
    }

    /// How network `source`'s drafts notify, as Settings’ Messaging networks shows it (On when nothing is picked).
    private func networkNotify(_ source: String?) -> ChatNotify {
        let list = messaging.list
        let read = list.read.value?.networkReach.first { $0.source == source }?.notify
        return source.flatMap { list.notify(of: .source($0), read: read) } ?? .on
    }

    private var failure: ChatInfoContent.Failure? {
        let person = page.read.value?.chat.personNotify.flatMap {
            messaging.list.markRuns[.notify(.person($0.person))]
        }
        if case .failed(let failure, _) = person { return .init(row: .person, text: ChatListStore.notSaved(failure)) }
        if case .failed(let failure, _) = page.markRun, let tapped {
            return .init(row: tapped, text: ChatListStore.notSaved(failure))
        }
        return nil
    }

    private static func row(of tap: ChatMarkTap) -> ChatInfoContent.Failure.Row {
        switch tap {
        case .pin, .unpin: .pin
        case .mute, .unmute: .mute
        case .archive, .unarchive: .archive
        case .unread, .read: .unread
        case .notify: .notify
        }
    }
}
