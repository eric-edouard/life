import Foundation
import LifeNavigation
import LifeWire
import Testing
import Wire

private func network(
    _ source: String = "imessage", label: String = "iMessage", takesRead: Bool, takesTyping: Bool
) throws -> ListedReach {
    try JSONDecoder.wire.decode(
        ListedReach.self,
        from: Data(
            """
            {"source":"\(source)","label":"\(label)","unread":0,"state":"ready",
            "signals":{"readReceipts":true,"typing":true},
            "takes":{"readReceipts":\(takesRead),"typing":\(takesTyping)}}
            """.utf8))
}

@Test internal func eachNetworkSaysReadItsOwnWay() {
    #expect(ReceiptSign.of("whatsapp", isRead: false) == .ticks(2, isLit: false))
    #expect(ReceiptSign.of("whatsapp", isRead: true) == .ticks(2, isLit: true))
    #expect(ReceiptSign.of("telegram", isRead: false) == .ticks(1, isLit: false))
    #expect(ReceiptSign.of("line", isRead: false) == .nothing)
    #expect(ReceiptSign.of("newer", isRead: true) == .words("Read"))
}

/// A switch left on for what the network can't show from Life shows nothing: nobody sees it.
@Test internal func onlyWhatANetworkTakesIsSeen() throws {
    let both = SeenSignals(in: try network(takesRead: true, takesTyping: true)) { _ in true }
    #expect(both.read && both.typing)
    let one = SeenSignals(in: try network(takesRead: false, takesTyping: true)) { _ in true }
    #expect(one.typing && !one.read)
    #expect(one.spoken(in: "iMessage") == "In iMessage, people don’t see that you read, and see that you type.")
    let off = SeenSignals(in: try network(takesRead: true, takesTyping: true)) { _ in false }
    #expect(!off.read && !off.typing)
}

// Regression case: refused-receipts-switch-of-another-app
/// WhatsApp's switch refused after he moved on to another app is still said, with its name; the shown app's own row says its own.
@Test internal func aRefusedSwitchIsSaidWhateverAppIsShown() throws {
    let networks = [
        try network("whatsapp", label: "WhatsApp", takesRead: true, takesTyping: true),
        try network(takesRead: true, takesTyping: false),
    ]
    func lines(shown: String) -> [String] {
        MissedRefusals.lines(in: networks, shown: shown) { source, signal in
            (source == "whatsapp") == (signal == .readReceipts) ? "Not saved: Life did not answer." : nil
        }
    }
    #expect(
        lines(shown: "imessage") == [
            "WhatsApp read receipts. Not saved: Life did not answer.",
            "iMessage typing. Not saved: Life did not answer.",
        ])
    #expect(lines(shown: "whatsapp") == ["iMessage typing. Not saved: Life did not answer."])
}
