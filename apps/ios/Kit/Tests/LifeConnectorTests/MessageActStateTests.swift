import LifeMessaging
@testable import LifeWire
import Foundation
import Testing

/// His acts on a message: pending at once, their outcome as the send says, two taps on one message one after the other.
@MainActor @Test func aMessagesActsShowAtOnceAndGoOneAfterTheOther() async throws {
    let chat = try #require(ChatRef("chat:whatsapp|33600000001@s.whatsapp.net"))
    let page = messaging(FakeLife()).page(.chat(chat))
    let message = try #require(MessageRef("msg:whatsapp|whatsapp:33600000001@s.whatsapp.net/m1"))
    let first = Held<String?>()
    var order: [String] = []
    page.react("👍", on: message, animate: { $0() }) {
        order.append("react")
        return try? await first.wait()
    }
    #expect(page.reacting[message] == .adding("👍", isSent: false))
    page.unreact(on: message, animate: { $0() }) {
        order.append("unreact")
        return "Life refused"
    }
    #expect(page.reacting[message] == .removing(isSent: false))
    try await until { first.waiting == 1 }
    #expect(order == ["react"])
    first.give(.success(nil))
    try await until { page.actFailures[message] != nil }
    #expect(order == ["react", "unreact"])
    #expect(page.reacting[message] == nil)
    #expect(page.actFailures[message] == "Life refused")

    page.unsend(message, animate: { $0() }) { nil }
    #expect(page.unsending[message] == true && page.actFailures[message] == nil)
    try await until { page.unsending[message] == false }
}
