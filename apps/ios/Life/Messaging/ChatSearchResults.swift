import LifeMessaging
import LifeWire
import LifeUI
import SwiftUI

/// Messaging's search answers (§10.2 "Search results", D28) while he has typed words: the chats named like them, then
/// the messages holding them, newest first, earlier ones read as he nears the end. A chat opens its page (a person's
/// merged one where the list shows chats by person); a message opens its own chat's page around it. Out of reach the
/// mark heads it, and what was found stays.
struct ChatSearchResults: View {
    let search: ChatSearchStore
    @Environment(OutsideThreadDoor.self) private var door
    @Environment(LifeStore.self) private var life
    @Environment(MessagingStore.self) private var messaging

    var body: some View {
        List {
            Group {
                content
            }
            .listRowInsets(EdgeInsets(top: 0, leading: Metrics.Spacing.l, bottom: 0, trailing: Metrics.Spacing.l))
            .listRowSeparator(.hidden)
            .listRowBackground(Palette.bg)
        }
        .listStyle(.plain)
        .scrollContentBackground(.hidden)
        .scrollDismissesKeyboard(.immediately)
        .scrollEdgeEffectStyle(.soft, for: .vertical)
        .pageLoading(search.read.isAwaitingFirstValue && search.chats.isEmpty && !life.isOutOfReach)
        .background(Palette.bg.ignoresSafeArea())
        .motion(Motion.standard, value: search.hits.map(\.message.id))
        .motion(Motion.standard, value: life.isOutOfReach)
        .task(id: pictureIDs) { await messaging.chatPictures.want(pictureIDs) }
        // Faces here may be a group's own picture: held in memory only, as every chat picture is.
        .environment(\.facePictures, (messaging.chatPictures).images)
        .accessibilityIdentifier(AID.chatSearch)
    }

    @ViewBuilder private var content: some View {
        if !search.chats.isEmpty {
            Section {
                ForEach(search.chats, id: \.ref) { chat in
                    Button {
                        door.open(.chatPage(ChatPagePresentation(target: search.opening(chat), name: chat.name)))
                    } label: {
                        ChatSearchRow(
                            faces: ChatFace.of(chat.picture, name: chat.name).faces, network: chat.source,
                            name: chat.name)
                    }
                    .buttonStyle(.plain)
                }
            } header: {
                Caps("Chats").accessibilityAddTraits(.isHeader)
            }
        }
        if search.read.value != nil {
            if search.chats.isEmpty, search.hits.isEmpty {
                ChatListEmpty(
                    title: "Nothing found for \u{201C}\(search.query)\u{201D}",
                    message: "Search finds words in messages and chat names", mark: .search)
            }
            if !search.hits.isEmpty {
                Section {
                    ForEach(search.hits, id: \.message.id) { hit in
                        hitRow(hit)
                            .onAppear {
                                if hit.message.id == search.hits.last?.message.id {
                                    Task { await search.readEarlier() }
                                }
                            }
                    }
                    if search.isReadingEarlier {
                        Spinner(size: .small).frame(maxWidth: .infinity).padding(.vertical, Metrics.Spacing.l)
                    }
                } header: {
                    Caps("Messages").accessibilityAddTraits(.isHeader)
                }
            }
        } else if life.isOutOfReach {
            if search.chats.isEmpty {
                ChatListEmpty(title: "Search paused", message: "Results will appear when you reconnect", mark: .search)
            }
        } else if case .failed(let why) = search.read.phase {
            PageLoadNotice.failed(why) { Task { await search.again() } }
        } else if !search.chats.isEmpty, search.read.isAwaitingFirstValue {
            // The chats found so far are not all of it: the messages still come.
            Spinner(size: .small).fadesIn(after: PageLoading.wait)
                .frame(maxWidth: .infinity).padding(.vertical, Metrics.Spacing.l)
        }
    }

    private func hitRow(_ hit: ChatSearch.Hit) -> some View {
        Button {
            let opening = search.opening(hit)
            door.open(
                .chatPage(ChatPagePresentation(target: opening.target, name: hit.chat.name, around: opening.around)))
        } label: {
            ChatSearchRow(
                faces: ChatFace.of(hit.chat.picture, name: hit.chat.name).faces, network: hit.chat.source,
                name: hit.chat.name,
                time: chatRowTimeOf(hit.message.at, now: life.now(), calendar: .autoupdatingCurrent),
                // A 1:1's writer is the chat's own name: said once.
                sender: hit.message.fromMe
                    ? GlanceCopy.you : hit.message.senderName.flatMap { $0 == hit.chat.name ? nil : $0 },
                snippet: ChatSnippet.runsOf(hit.message.snippet))
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier(AID.chatHit)
    }

    /// Every face the answers show.
    private var pictureIDs: [String] {
        (search.chats.map(\.picture) + search.hits.map(\.chat.picture)).flatMap { picture -> [String] in
            switch picture {
            case .one(let id): [id]
            case .stack(let ids, _): ids
            case nil: []
            }
        }
    }
}
