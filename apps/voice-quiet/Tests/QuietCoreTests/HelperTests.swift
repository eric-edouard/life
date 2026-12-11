import Foundation
@testable import QuietCore
import Testing

// A test double touched only from the test and the helper's one queue, one at a time.
private final class TestSocket: HelperSocket, @unchecked Sendable {
    var response: URLResponse? { nil }
    var closeReason: Data? { nil }
    func sendPing(pongReceiveHandler: @escaping @Sendable ((any Error)?) -> Void) { pongReceiveHandler(nil) }
    var cancelled = false
    var holdSends = false
    var completions: [@Sendable ((any Error)?) -> Void] = []
    var sent: [String] = []
    var received: (@Sendable (Result<URLSessionWebSocketTask.Message, any Error>) -> Void)?
    func resume() {}
    func send(
        _ message: URLSessionWebSocketTask.Message, completionHandler: @escaping @Sendable ((any Error)?) -> Void
    ) {
        if case let .string(frame) = message { sent.append(frame) }
        if holdSends { completions.append(completionHandler) } else { completionHandler(nil) }
    }
    func receive(
        completionHandler: @escaping @Sendable (Result<URLSessionWebSocketTask.Message, any Error>) -> Void
    ) {
        received = completionHandler
    }
    func cancel(with closeCode: URLSessionWebSocketTask.CloseCode, reason: Data?) { cancelled = true }
    func cancel() { cancelled = true }
}

@Test("helper-transport: welcome drains the persisted outbox before hello and ack removes it")
func helperTransport() throws {
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    var secrets = Secrets()
    secrets.macToken = "fixture-mac-token"
    let file = folder.appending(path: "outbox.json")
    let helper = Helper(server: "http://localhost:1234", outboxFile: file, secrets: secrets, log: { _ in })
    let socket = TestSocket()
    helper.makeSocket = { _ in socket }
    helper.queue.sync {
        helper.enqueue(capturing: ["fixture.microphone"])
        helper.connect()
        #expect(socket.sent.isEmpty)
        helper.welcomed(socket, generation: helper.fence.generation, applied: 0)
    }
    // URLSession completions return to the helper's serial queue before hello is sent.
    helper.queue.sync {}
    let frames = try socket.sent.map {
        try #require(JSONSerialization.jsonObject(with: Data($0.utf8)) as? [String: Any])
    }
    #expect(frames.compactMap { $0["type"] as? String } == ["mic", "hello"])
    let seq = try #require(frames.first?["seq"] as? Int)
    #expect(frames.last?["lastSeq"] as? Int == seq)
    socket.received?(.success(.string("{\"type\":\"ack\",\"seq\":\(seq)}")))
    helper.queue.sync {}
    #expect(helper.outbox.events.isEmpty)
    #expect(helper.ackedSeq == seq)
    let disk = try JSONSerialization.jsonObject(with: Data(contentsOf: file)) as? [String: Any]
    #expect((disk?["events"] as? [Any])?.isEmpty == true)
}

@Test("helper-transport: a delayed sleep flush cannot close the socket opened after wake")
func helperSleepWake() throws {
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    let helper = Helper(
        server: "http://localhost:1234", outboxFile: folder.appending(path: "outbox.json"),
        secrets: Secrets(macToken: "fixture-token"), log: { _ in })
    let old = TestSocket()
    let fresh = TestSocket()
    helper.queue.sync {
        helper.makeSocket = { _ in old }
        helper.connect()
        helper.welcomed(old, generation: helper.fence.generation, applied: 0)
        old.holdSends = true
    }
    helper.sleep()
    helper.queue.sync {}
    helper.queue.sync { helper.makeSocket = { _ in fresh } }
    helper.wake()
    helper.queue.sync {}
    old.completions.forEach { $0(nil) }
    helper.queue.sync {}
    #expect(helper.socket === fresh)
    #expect(!fresh.cancelled)
    #expect(!helper.fence.isAsleep)
    #expect(helper.outbox.events.contains { $0.capturing == nil })
    helper.queue.sync { helper.welcomed(fresh, generation: helper.fence.generation, applied: 0) }
    helper.queue.sync {}
    let types = try fresh.sent.map {
        (try JSONSerialization.jsonObject(with: Data($0.utf8)) as? [String: Any])?["type"] as? String
    }
    #expect(types == ["sleep", "mic", "hello"])
}

@Test("helper-transport: buffered model answers follow hello and heartbeats follow queued events")
func helperAnswersAndHeartbeat() throws {
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    let helper = Helper(
        server: "http://localhost:1234", outboxFile: folder.appending(path: "outbox.json"),
        secrets: Secrets(macToken: "fixture-token"), log: { _ in })
    let socket = TestSocket()
    helper.queue.sync {
        helper.makeSocket = { _ in socket }
        helper.answer(.unrun(id: "fixture-call", signedOut: true, why: "fixture"))
        #expect(helper.unsent.count == 1)
        helper.connect()
        helper.welcomed(socket, generation: helper.fence.generation, applied: 10)
        #expect(helper.unsent.isEmpty)
        helper.tickHeartbeat()
    }
    helper.queue.sync {}
    let frames = try socket.sent.map {
        try #require(JSONSerialization.jsonObject(with: Data($0.utf8)) as? [String: Any])
    }
    #expect(frames.first?["type"] as? String == "hello")
    #expect(frames[1]["id"] as? String == "fixture-call")
    #expect(frames.last?["type"] as? String == "heartbeat")
    let seq = try #require(helper.outbox.events.last?.seq)
    #expect(frames.last?["lastSeq"] as? Int == seq)
    #expect(frames.dropLast().contains { $0["seq"] as? Int == seq })
}

@Test("voice-quiet-fifo-ordering: capture edges persist and leave the socket in the queue's exact order")
func captureEdgesKeepFIFOOrder() throws {
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    let file = folder.appending(path: "outbox.json")
    let helper = Helper(
        server: "http://localhost:1234", outboxFile: file, secrets: Secrets(macToken: "fixture-token"), log: { _ in })
    let socket = TestSocket()
    helper.queue.sync {
        helper.enqueue(capturing: ["fixture.microphone"])
        helper.enqueue(capturing: [])
        helper.enqueue(capturing: ["fixture.microphone"])
        helper.enqueue(capturing: nil)
        #expect(helper.outbox.events.map(\.capturing) == [["fixture.microphone"], [], ["fixture.microphone"], nil])
        #expect(Set(helper.outbox.events.map(\.seq)).count == 4)
        helper.makeSocket = { _ in socket }
        helper.connect()
        helper.welcomed(socket, generation: helper.fence.generation, applied: 0)
    }
    helper.queue.sync {}
    let expected = helper.queue.sync { helper.outbox.events.map(\.seq) }
    #expect(expected == expected.sorted())
    let frames = try socket.sent.map {
        try #require(JSONSerialization.jsonObject(with: Data($0.utf8)) as? [String: Any])
    }
    #expect(frames.compactMap { $0["type"] as? String } == ["mic", "mic", "mic", "sleep", "hello"])
    #expect(frames.compactMap { $0["seq"] as? Int } == expected)
    let persisted = try JSONSerialization.jsonObject(with: Data(contentsOf: file)) as? [String: Any]
    let events = try #require(persisted?["events"] as? [[String: Any]])
    #expect(events.compactMap { $0["seq"] as? Int } == expected)
}
