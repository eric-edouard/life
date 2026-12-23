import Foundation
import LifeWire
import Testing

/// What the phone calls and opens each network, held as it was before the names came from the server's own entries.
@Suite("NetworkName")
internal struct NetworkNameTests {
    @Test(arguments: [
        ("whatsapp", "WhatsApp"), ("imessage", "iMessage"), ("messenger", "Messenger"), ("instagram", "Instagram"),
        ("linkedin", "LinkedIn"), ("telegram", "Telegram"), ("line", "LINE"), ("gmail", "Mail"), ("mail", "Mail"),
    ])
    internal func knownNetworksKeepTheirNames(_ source: String, _ name: String) {
        #expect(NetworkName.name(source) == name)
        #expect(NetworkName.isNetwork(source))
        #expect(NetworkName.app(name) == (source == "imessage" ? "Messages" : name))
    }

    @Test internal func anUnknownOneIsSaidByItsOwnName() {
        #expect(NetworkName.name("newer") == "Newer")
        #expect(NetworkName.name(nil) == "The chat")
        #expect(!NetworkName.isNetwork("newer"))
        #expect(!NetworkName.isNetwork("voice"))
    }

    @Test internal func everyBridgedNetworkIsThere() {
        #expect(
            Set(BridgedNetworks.names.keys)
                == ["whatsapp", "messenger", "instagram", "linkedin", "telegram", "line"])
    }

    /// Only the three that can hand a code back to their app open it.
    @Test(
        arguments: [
            ("whatsapp", "whatsapp://"), ("telegram", "tg://"), ("line", "line://"), ("instagram", nil),
            ("messenger", nil), ("linkedin", nil), ("newer", nil),
        ] as [(String, String?)])
    internal func reconnectLinks(_ source: String, _ link: String?) {
        #expect(NetworkReconnectWords.appURL(of: source)?.absoluteString == link)
    }
}
