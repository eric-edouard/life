import Foundation
import LifeWire
import Testing

/// What `computer-sign-in-routes.test.ts` wrote (`fixtures/wire/life/computer-sign-in.json`), read as the phone reads it.
@Test func theComputersSignInsReadAsLifeSendsThem() throws {
    let offer = try JSONDecoder().decode(
        ComputerSignInOffer.self, from: Data(wireText("life/computer-sign-in.json").utf8))
    #expect(offer.accounts == [.init(id: "codex", label: "Codex")])
    #expect(offer.googleAddress == "ana@example.test")
}
