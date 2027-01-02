import LifeMessaging
import LifeNavigation
import LifeReadState
import LifeWire
import LifeUI
import SwiftUI

/// A chat's info (`.chatInfo`), pushed full-screen onto the current tab's navigation stack from a group chat header
/// or a person's `"Chat settings"` row: read-only group members (tapping any known member pushes their Life profile),
/// chat marks, and Life instructions.
struct ChatInfoSheet: View {
    let target: ChatPageTarget
    @Environment(LifeStore.self) private var life
    @Environment(HiddenContentController.self) private var hiddenContent
    @Environment(ReadStore<SettingsView>.self) private var settingsRead
    @Environment(ReadStore<PeopleList>.self) private var people
    @Environment(MessagingStore.self) private var messaging
    @Environment(PartyBook.self) private var parties
    @Environment(OutsideThreadDoor.self) private var door
    /// The row of his newest chat mark tap here, so a refusal shows under it.
    @State private var tapped: ChatInfoContent.Failure.Row?

    private var page: ChatPageStore { messaging.page(target) }
    private var chat: ChatPageChat? { page.read.value?.chat }

    var body: some View {
        let resolvedMembers = chat.map(members(of:)) ?? []
        let pictureIDs = resolvedMembers.compactMap(\.picture?.id)
        PageShell {
            VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
                MessagingOutOfReach()
                if let chat {
                    content(chat, members: resolvedMembers).transition(Motion.replaces)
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
        }
        .navigationTitle(chat?.isGroup == true ? "Group info" : "Chat settings")
        .task {
            if chat?.isGroup == true, chat?.participants == nil, people.value == nil {
                await life.refreshPeople()
            }
        }
        .task(id: pictureIDs) {
            if !pictureIDs.isEmpty { await parties.pictures.want(pictureIDs) }
        }
    }

    private func content(_ chat: ChatPageChat, members: [ChatInfoContent.Member]) -> some View {
        let settings = settingsRead.value
        let onNetworks = chat.networks.filter { MessageNotificationsState.isOn(for: $0, in: settings) }
        let offNetworks = chat.networks.filter { !MessageNotificationsState.isOn(for: $0, in: settings) }
        let hasMessagesOn = !onNetworks.isEmpty
        let offNames = offNetworks.map(NetworkName.name).joined(separator: ", ")
        let notifyDetail: String =
            if offNetworks.isEmpty {
                "Messages and drafts"
            } else if onNetworks.isEmpty {
                offNames.isEmpty ? "Drafts only" : "Drafts only. \(offNames) messages are off"
            } else {
                "Messages and drafts. \(offNames) messages are off"
            }
        let draftDefault = networkNotify(chat.networks.first)
        let personDefault: ChatNotify = hasMessagesOn ? .on : draftDefault
        let person = person(of: chat)
        let chatDefault: ChatNotify =
            if hasMessagesOn {
                if chat.isGroup {
                    MessageNotificationsState.groupLevel(in: settings).chatNotify
                } else {
                    person?.notify ?? .on
                }
            } else {
                person.map { $0.notify ?? draftDefault } ?? draftDefault
            }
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
                Task { _ = hide ? await hiddenContent.hide(item) : await hiddenContent.show(item) }
            }
        }
        let personToggle: ((Bool) -> Void)? = chat.personNotify.flatMap { info in
            guard info.person != "person:me" else { return nil }
            return { hide in
                let item = HiddenInLifeTarget.person(ref: info.person, name: chat.name)
                Task { _ = hide ? await hiddenContent.hide(item) : await hiddenContent.show(item) }
            }
        }
        return ChatInfoContent(
            avatar: chat.face, subline: chat.subline, networks: chat.networks, open: chat.open,
            networkNotices: page.networkNotices.map {
                ChatNetworkNotice(
                    title: $0.title, message: PhoneCopy.everythingBelowWorks, source: $0.source, reach: $0.reach)
            },
            members: members,
            openMember: { member, source in
                guard let ref = member.ref else { return }
                door.open(.profile(ProfilePresentation(ref: ref, name: member.name)), zoom: .of(source))
            },
            surface: .page,
            receiptNote: messaging.isUnpairedToSend || life.isOutOfReach
                ? nil : readReceiptNote(page.readReceiptSources),
            marks: page.marks.map(shown), notifyDetail: notifyDetail, person: person,
            chatDefault: chatDefault, personDefault: personDefault,
            isMarkable: !life.isOutOfReach, offWhy: OutOfReachNotice.of(life.reach).messagingWords,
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
            sound: sound(of: chat),
            hideChat: chatToggle,
            hidePerson: personToggle,
            showHidden: { page.showsHidden = $0 }
        )
    }

    /// Read-only group members: uses authoritative `participants` from the server when available, falling back to
    /// `memberNames` matched against the local `PeopleList` so tapping members works immediately before a server restart.
    private func members(of chat: ChatPageChat) -> [ChatInfoContent.Member] {
        guard chat.isGroup else { return [] }
        if let participants = chat.participants {
            return participants.map { participant in
                ChatInfoContent.Member(
                    id: participant.id,
                    name: participant.name,
                    ref: participant.ref,
                    partyKind: participant.kind,
                    picture: participant.picture
                )
            }
        }
        let knownByName: [String: Party] = Dictionary(
            (people.value?.people ?? []).map { ($0.party.name.lowercased(), $0.party) },
            uniquingKeysWith: { first, _ in first }
        )
        return (chat.memberNames ?? []).map { name in
            let matched = knownByName[name.lowercased()]
            return ChatInfoContent.Member(
                id: matched?.ref ?? name,
                name: name,
                ref: matched?.ref,
                partyKind: matched?.kind,
                picture: matched?.picture
            )
        }
    }

    /// The page's marks as the page's rows show them: unread is his "Mark as unread" alone, since the open page is read.
    private func shown(_ marks: ChatMarks) -> ChatInfoContent.Marks {
        let now = messaging.list.now
        return ChatInfoContent.Marks(
            isPinned: marks.pinned != nil,
            mute: marks.isMuted(at: now) ? marks.mutedUntil?.line(now: now, calendar: .autoupdatingCurrent) : nil,
            isArchived: marks.archived, isUnread: marks.markedUnread, notify: marks.notify)
    }

    /// A 1:1's person as the page's notify row shows them: his newest pick here, else the page's read.
    private func person(of chat: ChatPageChat) -> ChatInfoContent.Person? {
        chat.personNotify.map {
            ChatInfoContent.Person(
                name: chat.name, notify: messaging.list.notify(of: .person($0.person), read: $0.notify))
        }
    }

    /// The one sound his messages here play: this chat's own, else its person's, which every chat with them follows; a
    /// group's is always its own.
    private func sound(of chat: ChatPageChat) -> (title: String, words: String, open: (String) -> Void)? {
        let view = settingsRead.value
        guard view?.ownSounds != nil else { return nil }
        let own = target.chatRef.map { SoundPlace.chat(ref: $0, name: chat.name) }
        let person = chat.personNotify.map { SoundPlace.person(ref: $0.person, name: chat.name) }
        let isOwn = person == nil || own?.chosen(in: view) != nil
        guard let place = isOwn ? own : person else { return nil }
        let first = chat.name.split(separator: " ").first.map(String.init) ?? chat.name
        return (
            isOwn ? "Sound for this chat" : "Sound for \(first)", place.words(for: place.chosen(in: view), in: view),
            { door.openSettings(.notificationSound(place), zoom: .from($0)) }
        )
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
