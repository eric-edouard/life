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
