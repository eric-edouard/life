import Foundation
import MacLink
import Synchronization
import Testing

@testable import ServerAPI

// Regression case report-client-on-task-stack: both Keychain and Mac link parsing faulted during this lookup.
@Test func reportDeliveryBuildsTheCurrentClientOffTheTaskStack() async throws {
    let fence = PairingFence()
    let server = try #require(URL(string: "https://server.test"))
    let client = await ServerClient.forReportDelivery(
        .init {
            guard !Thread.isMainThread, withUnsafeCurrentTask(body: { $0 == nil }),
                let link = MacLinkAddress(mac: String(repeating: "a", count: 64), relay: "https://relay.test")
            else { return nil }
            return fence.client(.init(server: server, token: "test", macLink: link))
        })
    let request = try client.request("diagnostics")
    #expect(request.macLink?.relay == "https://relay.test")
    fence.advance()
    #expect(throws: CancellationError.self) { try client.request("diagnostics") }
    let unpaired = await ServerClient.forReportDelivery(.init { nil })
    #expect(throws: ServerClient.ClientError.notPaired) { try unpaired.request("diagnostics") }
}

// Regression case report-client-grows-per-read: each delivery read the kept closure out of its lock and wrapped it once
// more, so the app overflowed its stack about 23 minutes after every launch.
@Test func aKeptCallbackIsCalledAtTheSameDepthHoweverOftenItIsRead() {
    let depth = Mutex(0)
    let kept = Mutex(
        ServerClient.ReportClientProvider {
            depth.withLock { $0 = Thread.callStackReturnAddresses.count }
            return nil
        })
    let before = AppEvents.sink
    defer { AppEvents.sink = before }
    let sinkDepth = Mutex(0)
    // Another test running now may record its own events through the same sink.
    AppEvents.sink = { name, _ in
        guard name == "sink-depth" else { return }
        sinkDepth.withLock { $0 = Thread.callStackReturnAddresses.count }
    }
    var (provider, sink) = (kept.withLock { $0 }, AppEvents.sink)
    _ = provider.client()
    sink("sink-depth", [:])
    let first = (depth.withLock { $0 }, sinkDepth.withLock { $0 })
    for _ in 0..<100 { (provider, sink) = (kept.withLock { $0 }, AppEvents.sink) }
    _ = provider.client()
    sink("sink-depth", [:])
    #expect(depth.withLock { $0 } == first.0)
    #expect(sinkDepth.withLock { $0 } == first.1)
}
