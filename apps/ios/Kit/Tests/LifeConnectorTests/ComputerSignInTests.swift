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

/// What `google-accounts-routes.test.ts` wrote (`fixtures/wire/life/google-accounts.json`).
@Test func googleAccountsReadAsLifeSendsThem() throws {
    let read = try JSONDecoder().decode(
        GoogleAccounts.self, from: Data(wireText("life/google-accounts.json").utf8))
    #expect(read.summary == "2 accounts, 1 needs you")
    #expect(read.accounts.map(\.needsSignIn) == [false, true])
    #expect(read.accounts.first?.line == "Mail, calendar, tasks, contacts")
}
