import LifeActions
import Wire
import Foundation
import Synchronization
import Testing
@testable import LifeMessaging
@testable import LifeWire

/// Opaque resume is retained on transient failure; explicit cursor refusal retries once from newest.
@Test @MainActor func chatResumeRefusalRefreshesOnceAndTransientFailureKeepsItsCursor() async throws {
    let life = FakeLife()
    let chat = ChatRef(source: "whatsapp", key: "33600000001@s.whatsapp.net")
    let mode = Mutex(0)
    life.paged = { ask in
        if ask.after != nil {
            switch mode.withLock({ $0 }) {
            case 1: throw MCPError.unreachable
            case 2: throw MCPError.refused("cursor expired")
            default: break
            }
        }
        return try edited("read_messaging_chat_page") { $0["resume"] = "opaque:newest/+==" }
    }
    let store = messaging(life)
    let page = store.page(.chat(chat))
    await page.open()
    let changed = try facts(
        #"[{"at":"2026-12-09T10:00:00Z","changes":["message"],"chat":"chat:whatsapp|33600000001@s.whatsapp.net"}]"#)
    mode.withLock { $0 = 1 }
    await store.apply(changed)
    #expect(life.pageAsks.withLock { $0.last?.after } == "opaque:newest/+==")
    mode.withLock { $0 = 2 }
    let count = life.pageAsks.withLock { $0.count }
    await store.apply(changed)
    let asks = life.pageAsks.withLock { Array($0.dropFirst(count)) }
    #expect(asks.map(\.after) == ["opaque:newest/+==", nil])
    #expect(!page.messages.isEmpty)
}

/// The message was already held before its card ID landed. Even a superseding arrival must read that ID.
@Test @MainActor func aDraftOrMissedChangeRefreshesAlreadyHeldMessages() async throws {
    let life = FakeLife()
    let store = messaging(life)
    let page = store.page(.chat(ChatRef(source: "whatsapp", key: "33600000001@s.whatsapp.net")))
    let hold = Held<String>()
    let next = Mutex(false)
    life.paged = { _ in
        if next.withLock({ value in
            let held = value; value = false; return held
        }) {
            return try await hold.wait()
        }
        return try edited("read_messaging_chat_page") { $0["resume"] = "cursor" }
    }
    await page.open()
    let draft = try facts(
        #"[{"at":"2026-12-09T10:00:00Z","changes":["draft"],"chat":"chat:whatsapp|33600000001@s.whatsapp.net"}]"#)
    let message = try facts(
        #"[{"at":"2026-12-09T10:00:01Z","changes":["message"],"chat":"chat:whatsapp|33600000001@s.whatsapp.net"}]"#)
    let reread = try facts(#"[{"at":"2026-12-09T10:00:02Z","changes":["reread"]}]"#)
    await page.apply(message)
    next.withLock { $0 = true }
    let first = Task { await page.apply(draft) }
    try await until { hold.waiting == 1 }
    await page.apply(message)
    await first.value
    await page.apply(message)
    await page.apply(reread)
    #expect(life.pageAsks.withLock { $0.map(\.after) } == [nil, "cursor", nil, nil, "cursor", nil])
}

/// A merged chat can see the network echo before the card is confirmed. No subsequent poll is guaranteed.
@Test @MainActor func typedConfirmationReplacesOnlyItsOwnBubbleInAMergedChat() async throws {
    let life = FakeLife()
    let target = ChatPageTarget.person("person:ben")
    let store = messaging(life)
    await store.list.refresh()
    let room = ChatRef(source: "whatsapp", key: "33600000001@s.whatsapp.net")
    let echoedID = "msg:whatsapp|whatsapp:\(room.key)/3"
    let sentResult = try JSONDecoder.wire.decode(
        AnswerResult.self, from: Data(wireText("life/answer_request_for_owner_sent.json").utf8))
    let ready = Mutex(false)
    life.paged = { ask in
        let tagged = ready.withLock { $0 }
        return try edited("read_messaging_chat_page_person") { json in
            json["resume"] = "after-echo"
            guard ask.after == nil else { json["messages"] = []; return }
            let rows = try #require(json["messages"] as? [[String: Any]])
            var echo = try #require(rows.first { ($0["id"] as? String) == echoedID })
            echo["text"] = "Hello"
            echo["fromMe"] = true
            echo["sender"] = NSNull()
            echo["sentByCard"] = NSNull()
            var earlier = echo
            earlier["id"] = "msg:whatsapp|whatsapp:\(room.key)/2"
            earlier["sentByCard"] = "dec_other"
            if tagged { echo["sentByCard"] = "dec_000000000001" }
            json["messages"] = [echo, earlier]
        }
    }
    let chat = store.page(target)
    let sends = store.sends(target)
    await chat.open()
    #expect(chat.messages.count == 2)
    store.answer = { _, _ in
        #expect(sends.outgoing.count == 1)
        ready.withLock { $0 = true }
        return .succeeded(.answered(sentResult), steps: [])
    }
    let card = OwnerComposedMessage(
        chat: room, bubbles: [.init(text: "Hello", translation: nil)], composed: [.init(words: "Hello")],
        files: [], seenUpTo: nil)
    await sends.send(card)
    try await until { sends.outgoing.isEmpty }
    #expect(life.typedAsks.withLock { $0.count } == 1)
    #expect(life.pageAsks.withLock { $0.map(\.after) } == [nil, nil])
    #expect(sends.outgoing.isEmpty)
    #expect(chat.messages.map(\.text) == ["Hello", "Hello"])
    #expect(chat.messages.first { $0.id.description == echoedID }?.sentByCard == "dec_000000000001")
}
