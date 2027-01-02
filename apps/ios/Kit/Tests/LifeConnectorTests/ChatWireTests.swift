@testable import LifeWire
import Foundation
import Testing
import Wire

// The Messaging tab's wire read with Kit's models, over what Life's server tests wrote (`fixtures/wire/life/`): a chat
// read that changes shape fails there first, then here.

private func read<V: Decodable>(_ type: V.Type, _ name: String) throws -> V {
    try JSONDecoder.wire.decode(type, from: Data(wireText("life/\(name).json").utf8))
}

private let ben = ChatRef(source: "whatsapp", key: "33600000001@s.whatsapp.net")

@Test func chatListsDecodeRowsMergedRowsArchivedRowsAndNoSource() throws {
    let list = try read(ChatList.self, "read_chat_list")
    let row = try #require(list.chats.first)
    #expect(row.ref == ben && row.last.kind == .sticker && row.unreadFrom == .network)
    #expect(row.open?.label == "Open in WhatsApp" && row.open?.url.scheme == "whatsapp")
    #expect(row.partyKind == .person)
    #expect(row.picture == .one("p_ben") && row.network.archived == nil && row.marks.pinned == nil)
    #expect(list.networkReach.map(\.reach.state) == [.unknown] && list.networkReach.first?.label == "WhatsApp")

    let merged = try read(ChatList.self, "read_chat_list_merged")
    let person = try #require(merged.chats.first)
    #expect(person.ref == nil && person.person == "person:ben")
    #expect(person.merged?.map(\.ref.source) == ["telegram", "whatsapp"])
    #expect(person.merged?.map(\.unread) == [0, 1] && person.unread == 1)
    let group = try #require(merged.chats.last)
    #expect(person.partyKind == .person && group.partyKind == nil)
    #expect(group.isGroup && group.merged == nil && group.picture == .stack(["p_ben", "p_cleo"], more: 0))
    #expect(merged.unreadChats == 1)

    let archived = try read(ChatList.self, "read_chat_list_archived")
    #expect(archived.archivedCount == 1 && archived.chats.map(\.marks.archived) == [true])
    #expect(
        list.filters == [
            ListedChatFilter(id: "cf_ads", on: true, words: "Ads, promotions and marketing", caught: 0, toRead: 1)
        ])
    #expect(archived.filters.map(\.words) == ["Ads and sales"] && archived.chats.allSatisfy(\.caught.isEmpty))
    #expect(archived.chats.first?.marks.mutedUntil == .until(try #require(Date(wire: "2026-12-10T09:00:00.000Z"))))

    let none = try read(ChatList.self, "read_chat_list_no_source")
    #expect(none.chats.isEmpty && none.networkReach.isEmpty && none.earlier == nil)
}

@Test func chatPagesDecodeOneChatAPersonAndAroundAMessage() throws {
    let page = try read(ChatPage.self, "read_messaging_chat_page")
    #expect(page.chat.ref == ben && page.chat.networkReach.state == .unknown && page.isStart)
    #expect(page.messages.map(\.kind) == [.sticker, .photo, .text, .voice])
    let photo = page.messages[1]
    #expect(photo.link?.title == "Chez Made-up" && photo.link?.image == "cf_token")
    #expect(photo.files.map(\.kind) == [.photo] && photo.sender?.ref == "person:ben")
    #expect(page.chat.partyKind == .person && photo.sender?.partyKind == .person)
    #expect(page.messages[2].fromMe && page.messages[2].sender == nil)

    #expect(page.messages.allSatisfy { $0.translation == nil })
    let translated = try read(ChatPage.self, "read_messaging_chat_page_translated")
    #expect(translated.messages.prefix(3).map(\.translation?.into) == ["en", "en", nil])
    #expect(translated.messages.prefix(2).map(\.translation?.pending) == [true, nil])
    #expect(translated.messages.prefix(2).map(\.translation?.text) == [nil, "Shall we have dinner tomorrow?"])

    let https = try read(ChatPage.self, "read_messaging_chat_page_https_open")
    #expect(https.chat.open?.fallback != nil)

    let person = try read(ChatPage.self, "read_messaging_chat_page_person")
    #expect(person.chat.ref == nil && person.chat.person == "person:ben")
    #expect(
        person.chat.merged?.map(\.mine?.description) == [
            "msg:telegram|telegram:4400000001/7", "msg:whatsapp|whatsapp:33600000001@s.whatsapp.net/2",
        ])
    #expect(person.chat.sendVia?.map(\.source) == ["telegram", "whatsapp"])
    #expect(Set(person.messages.map(\.chat.source)) == ["telegram", "whatsapp"])
    #expect(person.readThrough == ReadThrough(mine: nil, theirs: nil, delivered: nil))

    let around = try read(ChatPage.self, "read_messaging_chat_page_around")
    #expect(around.earlier != nil && around.later != nil && !around.isStart)
    #expect(around.messages.map { $0.id.id.split(separator: "/").last } == ["4", "3", "2"])
}

@Test func aMessageNamesTheAddressesInItsWords() throws {
    let messages = try read(ChatPage.self, "read_messaging_chat_page_addresses").messages
    #expect(messages.compactMap(\.addresses) == [["12 rue des Tilleuls\n69002 Lyon", "3 rue Bleue"]])
}

@Test func aChatPageHoldsEveryKindOfMessage() throws {
    let page = try read(ChatPage.self, "read_messaging_chat_page_kinds")
    func message(_ n: String) throws -> ChatMessage {
        try #require(page.messages.first { $0.id.id.hasSuffix("/\(n)") })
    }
    #expect(
        try ["10", "11", "12", "13"].map { try message($0).sticker?.format } == [.image, .video, .lottie, .unknown])
    #expect(try message("14").call == ChatCall(seconds: 125, video: true, missed: false))
    let deleted = try message("15")
    #expect(deleted.deleted != nil && deleted.text == "Forget what I said")
    let edited = try message("17")
    #expect(edited.edited?.versions == 2 && edited.edited?.approximate == false)
    #expect(
        edited.reactions == [
            ChatReaction(key: "❤️", count: 2, mine: true, names: ["You", "Cleo"]),
            ChatReaction(key: "😂", count: 1, mine: false, names: ["Ben"]),
        ])
    #expect(edited.replyTo?.senderName == "You" && edited.replyTo?.gone == false && edited.replyTo?.kind == .text)
    #expect(try message("19").hidden)
    let voice = try message("20")
    #expect(voice.kind == .voice && voice.files.map(\.kind) == [.voice] && voice.files.first?.mime == "audio/ogg")
}

@Test func versionsAndMarksDecode() throws {
    let versions = try read(MessageVersions.self, "read_message_versions")
    #expect(versions.versions.map(\.text) == ["See you at 8", "See you at dinner at 8"])
    let marks = try read(ChatMarksResult.self, "change_local_chat_state")
    #expect(marks.marks.first?.scope == ben.description && marks.marks.first?.hidden?.count == 1)
    let filters = try read(ChatMarksResult.self, "change_local_chat_state_list")
    #expect(filters.marks.map(\.scope) == ["list"])
    #expect(filters.marks.first?.filters == [ChatFilter(id: "cf_ads", on: true, words: "Ads and sales")])
    let signals = try read(ChatSignalsResult.self, "change_setting")
    #expect(signals.isOn(.readReceipts, source: "whatsapp") == true && signals.isOn(.typing, source: "whatsapp") == nil)
}

@Test func aPageDecodesWhatItsChatTakesAndItsOpenCard() throws {
    let page = try read(ChatPage.self, "read_messaging_chat_page_draft")
    #expect(
        page.chat.takes
            == ChatTakes(
                file: true, mentions: false, reaction: .only(["👍", "❤️"]), reply: true, typing: false,
                readReceipts: false))
    let card = try #require(page.drafts.first)
    #expect(card.draft?.bubbleWords == ["Perfect, see you there"])
    // Its answers and matter come with it: drawn with no `read_life_conversation` (a cold launch, a remainder card).
    #expect(card.options.map(\.label) == ["Send", "Don't send"])
    #expect(card.matter == "mat_000000000001")
    let remainder = try read(ChatPage.DraftCard.self, "read_messaging_chat_page_remainder")
    #expect(remainder.options.map(\.id) == ["send", "later"] && remainder.remainderOf == "dec_00000000000a")
    #expect(remainder.draft?.mentions == nil)
    // Its last Send did not go: the page still says so after the app starts again.
    let failed = try read(ChatPage.DraftCard.self, "read_messaging_chat_page_failed_send")
    #expect(failed.failedSend?.line == "Not sent: WhatsApp isn't connected right now")
    #expect(failed.failedSend?.canRetry == true && failed.notSent == nil && remainder.failedSend == nil)
}

/// A typed message macOS refused, read again with its chat: the page names the app to allow, only while Try again is there.
@Test func aTypedMessageMacOSRefusedNamesItsAppOnItsPage() throws {
    let page = try wireText("life/read_messaging_chat_page_failed_send.json")
    func bar(_ target: String, canRetry: Bool = true) throws -> DraftBarState {
        let text =
            page
            .replacingOccurrences(of: #""wrote": null"#, with: #""wrote": null, "automationTarget": \#(target)"#)
            .replacingOccurrences(of: #""canRetry": true"#, with: #""canRetry": \#(canRetry)"#)
        let card = try JSONDecoder.wire.decode(ChatPage.DraftCard.self, from: Data(text.utf8))
        return .of(action: .idle, tapped: nil, send: "send", isRedrafting: false, notSent: card.failedSend)
    }
    let line = "Not sent: WhatsApp isn't connected right now"
    #expect(try bar(#""messages""#) == .notSent(line, automationTarget: .messages))
    #expect(try bar(#""mail""#) == .notSent(line, automationTarget: .mail))
    for none in ["null", #""calendar""#] { #expect(try bar(none) == .notSent(line)) }
    #expect(try bar(#""messages""#, canRetry: false) == .open(failure: line))
}

@Test internal func aChatPageDraftDecodesResolvedMentionsAndSplitsTextRuns() throws {
    let json: String = #"""
        {"to":"Idris","channel":"whatsapp","bubbles":["Hi @Idris, let @Nora know (not @SomeoneElse)","Thanks"],
         "mentions":[{"name":"Idris"},{"name":"Nora"}]}
        """#
    let draft = try JSONDecoder.wire.decode(RequestForOwner.Draft.self, from: Data(json.utf8))
    let mentions = try #require(draft.mentions)
    #expect(mentions.map(\.name) == ["Idris", "Nora"])
    let runs: [RequestForOwner.Draft.TextRun] = RequestForOwner.Draft.TextRun.runs(
        in: draft.bubbleWords[0], mentions: mentions)
    #expect(runs.map(\.text) == ["Hi ", "@Idris", ", let ", "@Nora", " know (not @SomeoneElse)"])
    #expect(runs.map(\.isMention) == [false, true, false, true, false])
}

@Test func chatChangedFactsDecodeFromTheHeldPoll() throws {
    let poll = try read(ChatChangedPoll.self, "events_poll_chat_changed")
    let facts = poll.events.map(\.data)
    #expect(facts.map(\.changes) == [[.message], [.receipt], [.typing], [.networkReach]])
    #expect(facts[0].newest?.id.description == "msg:line|line:!a/48")
    #expect(facts[1].readThrough?.theirs?.description == "msg:line|line:!a/46")
    #expect(facts[2].typing == ["Mai"])
    #expect(facts[3].chat == nil && facts[3].source == "line")
    let reread = try read(ChatChangedPoll.self, "events_poll_chat_changed_reread")
    #expect(reread.events.map(\.data.changes) == [[.reread]] && reread.events.first?.data.chat == nil)
}

@Test func everyChatEnumReadsAnUnknownValueAsUnknown() throws {
    func value<T: UnknownTolerant>(_: T.Type) throws -> T {
        try JSONDecoder().decode(T.self, from: Data(#""made-up""#.utf8))
    }
    #expect(try value(Sticker.Format.self) == .unknown)
    #expect(try value(ChatMessage.Kind.self) == .unknown)
    #expect(try value(ChatMessage.Delivery.self) == .unknown)
    #expect(try value(ChatFile.Kind.self) == .unknown)
    #expect(try value(NetworkReach.State.self) == .unknown)
    #expect(try value(UnreadFrom.self) == .unknown)
    #expect(try value(ChatDraftBy.self) == .unknown)
    #expect(try value(ChatNotify.self) == .unknown)
    #expect(try value(ChatChanged.Change.self) == .unknown)
    #expect(try JSONDecoder().decode(Sticker.Format.self, from: Data(#""lottie""#.utf8)) == .lottie)
}

@Test func chatMessageAndPersonRefsParseOnce() throws {
    let message = try #require(MessageRef("msg:whatsapp|whatsapp:33600000001@s.whatsapp.net/3EB0|x"))
    #expect(message.source == "whatsapp" && message.id == "whatsapp:33600000001@s.whatsapp.net/3EB0|x")
    #expect(MessageRef("msg:|x") == nil && MessageRef("chat:a|b") == nil)
    let room = try #require(ChatRef("chat:line|!abc:life.local"))
    #expect(room.source == "line" && room.key == "!abc:life.local" && room.description == "chat:line|!abc:life.local")
    #expect(ChatRef("chat:line") == nil && ChatRef("msg:line|x") == nil)
    #expect(ChatPageTarget("person:ben") == .person("person:ben"))
    #expect(ChatPageTarget(ben.description) == .chat(ben))
    #expect(ChatPageTarget("person:") == nil && ChatPageTarget("org:acme") == nil)
}

@Test internal func networkAvailabilityDistinguishesLegacyAndReadOnly() throws {
    func status(_ json: String) throws -> String {
        try JSONDecoder.wire.decode(NetworkReach.self, from: Data(json.utf8)).availability
    }
    #expect(try status(#"{"state":"unknown"}"#) == "Status unavailable")
    #expect(try status(#"{"state":"future"}"#) == "Status unavailable")
    #expect(try status(#"{"state":"connecting"}"#) == "Connecting")
    #expect(try status(#"{"state":"ready"}"#) == "Ready")
    #expect(try status(#"{"state":"down","reads":true}"#) == "Read only")
}
