import Foundation
import MacLink
import Testing

@testable import ServerAPI

// Regression case report-client-on-task-stack. Both Keychain and Mac link parsing faulted during this lookup.
@Test func reportDeliveryBuildsTheCurrentClientOffTheTaskStack() async throws {
    let fence = PairingFence()
    let server = try #require(URL(string: "https://server.test"))
    let client = await ServerClient.forReportDelivery {
        guard !Thread.isMainThread, withUnsafeCurrentTask(body: { $0 == nil }),
            let link = MacLinkAddress(mac: String(repeating: "a", count: 64), relay: "https://relay.test")
        else { return nil }
        return fence.client(.init(server: server, token: "test", macLink: link))
    }
    let request = try client.request("diagnostics")
    #expect(request.macLink?.relay == "https://relay.test")
    fence.advance()
    #expect(throws: CancellationError.self) { try client.request("diagnostics") }
    let unpaired = await ServerClient.forReportDelivery { nil }
    #expect(throws: ServerClient.ClientError.notPaired) { try unpaired.request("diagnostics") }
}
