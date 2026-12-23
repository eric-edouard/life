import LifeMessaging
import LifeNavigation
import LifeReadState
@testable import LifeWire
import Foundation
import Synchronization
import Testing

// Messaging's search (D28, §3.9): one read per pause, earlier hits appended, each opening its chat page.

/// Case `search-hit-opens-around`.
@Test @MainActor func searchHitOpensAround() async throws {
    let life = FakeLife()
    let clock = FakeClock()
    life.searched = { _, before in
        try edited(before == nil ? "search_chat_messages_names" : "search_chat_messages") { found in
            found["earlier"] = before == nil ? "e1" : NSNull()
        }
    }
    life.listed = { _ in try wireText("life/read_chat_list_merged.json") }
    let store = messaging(life, clock: clock)
    let search = store.search

    // Typing debounces to one read per pause, of the newest words.
    for words in ["d", "di", "dinner"] { search.type(words) }
    try await until { clock.held.waiting == 1 }
    clock.advance()
    try await until { search.hits.count == 2 }
    #expect(life.searches.withLock { $0.map(\.q) } == ["dinner"])
    search.type("dinner ")  // a space more: the same search
    #expect(clock.held.waiting == 0 && search.hits.count == 2)

    // Earlier appends with no duplicate, once per cursor.
    await search.readEarlier()
    #expect(life.searches.withLock { $0.last?.before } == "e1")
    #expect(search.hits.count == 2)  // both already shown
    await search.readEarlier()
    #expect(life.searches.withLock { $0.count } == 2)

    // A hit opens its own chat around it, also with chats shown by person.
    let hit = try #require(search.hits.first)
    #expect(search.opening(hit) == (.chat(hit.chat.ref), hit.message.id))
    await store.list.show(by: .person)
    #expect(search.opening(hit) == (.chat(hit.chat.ref), hit.message.id))

    // A name match opens the merged page by person, else its chat.
    let named = ChatSearch.Chat(
        ref: try #require(ChatRef("chat:whatsapp|33600000001@s.whatsapp.net")), name: "Ben", source: "whatsapp",
        partyKind: .person, picture: nil)
    #expect(search.opening(named) == .person("person:ben"))
    await store.list.show(by: .chat)
    #expect(search.opening(named) == .chat(named.ref))
    let group = try #require(search.chats.first)
    #expect(search.opening(group) == .chat(group.ref))

    // A new query drops the old hits at once.
    search.type("friday")
    #expect(search.hits.isEmpty && search.chats.isEmpty)

    // A literal `<mark>` is text; only the control characters' spans are bold.
    #expect(
        ChatSnippet.runsOf("a <mark>b</mark> \u{2}c\u{3}") == [
            .init("a <mark>b</mark> ", isMatch: false), .init("c", isMatch: true),
        ])
}

/// Typing "a", "ab", "abc" with "ab"'s answer slowest shows "abc"'s hits, never "ab"'s after them.
@Test @MainActor func theNewestWordsAnswerAlone() async throws {
    let life = FakeLife()
    let clock = FakeClock()
    let slow = Held<String>()
    life.searched = { q, _ in q == "ab" ? try await slow.wait() : try wireText("life/search_chat_messages.json") }
    let search = messaging(life, clock: clock).search
    search.type("ab")
    try await until { clock.held.waiting == 1 }
    clock.advance()
    try await until { slow.waiting == 1 }
    search.type("abc")
    try await until { clock.held.waiting == 1 }
    clock.advance()
    try await until { search.hits.count == 2 }
    slow.give(.success(#"{"chats":[],"hits":[],"earlier":null}"#))
    await settle()
    #expect(search.query == "abc" && search.hits.count == 2)
}

/// A failed search is asked again at once with the same words, and its hits then show.
@Test @MainActor func aFailedSearchIsAskedAgain() async throws {
    let life = FakeLife()
    let clock = FakeClock()
    let isDown = Mutex(true)
    life.searched = { _, _ in
        if isDown.withLock({ $0 }) { throw MCPError.refused("Search is building") }
        return try wireText("life/search_chat_messages.json")
    }
    let search = messaging(life, clock: clock).search
    search.type("dinner")
    try await until { clock.held.waiting == 1 }
    clock.advance()
    try await until { search.read.phase == .failed("Search is building") }
    #expect(search.hits.isEmpty)
    isDown.withLock { $0 = false }
    await search.again()
    #expect(!search.hits.isEmpty)
    #expect(life.searches.withLock { $0.map(\.q) } == ["dinner", "dinner"])
}

/// A search asked out of reach is asked again once Life answers, and its hits show: never a blank screen.
@Test @MainActor func aSearchOutOfReachIsAskedOnceLifeAnswers() async throws {
    let life = FakeLife()
    let clock = FakeClock()
    let polls = Held<String>()
    life.polled = { try await polls.wait() }
    let isOut = Mutex(true)
    life.searched = { _, _ in
        if isOut.withLock({ $0 }) { throw MCPError.unreachable }
        return try wireText("life/search_chat_messages.json")
    }
    let store = messaging(life, clock: clock)
    let search = store.search
    search.type("dinner")
    try await until { clock.held.waiting == 1 }
    clock.advance()
    try await until { search.read.isUnreachable }
    store.follow(isActive: true, tab: .messaging)
    isOut.withLock { $0 = false }
    try await until { polls.waiting == 1 }
    polls.give(.success(quietPoll))
    try await until { !search.hits.isEmpty }
    #expect(life.searches.withLock { $0.map(\.q) } == ["dinner", "dinner"])
}

/// Regression case `messaging-phone-speed`: names are available before the 150 ms server debounce.
@Test @MainActor func localNamesShowBeforeTheSearchIsSent() async throws {
    let life = FakeLife()
    let clock = FakeClock()
    life.listed = { _ in try listText(["orchard"]) }
    let store = messaging(life, clock: clock)
    await store.list.refresh()
    store.search.type("orch")
    #expect(store.search.chats.map(\.name) == ["Chat orchard"])
    #expect(store.search.read.value == nil)
    #expect(life.searches.withLock { $0.isEmpty })
    for q in ["a", "ab", "abc"] { store.search.type(q) }
    try await until { clock.held.waiting == 1 }
    #expect(clock.slept.withLock { $0.last } == .milliseconds(150))
    clock.advance()
    try await until { !store.search.hits.isEmpty }
    #expect(life.searches.withLock { $0.map(\.q) } == ["abc"])
}

/// Regression case `messaging-phone-speed`: a superseded request is cancelled, not merely hidden when it finishes.
@Test @MainActor func typingCancelsThePreviousSearchRequest() async throws {
    let life = FakeLife()
    let clock = FakeClock()
    let held = Held<String>()
    life.searched = { _, _ in try await held.wait() }
    let search = messaging(life, clock: clock).search
    search.type("a")
    try await until { clock.held.waiting == 1 }
    clock.advance()
    try await until { held.waiting == 1 }
    search.type("ab")
    try await until { held.waiting == 0 }
    search.type("")
}
