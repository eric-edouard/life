@testable import LifeNavigation
import Foundation
import LifeWire
import Testing

@Test func aPairingLinkIsAskedAndASecondOneWaitsForTheFirst() {
    let pair = URL(string: "life://pair?url=https://a.test&token=t")!
    #expect(LinkAction(url: pair, isPairLink: true, isPairing: false) == .pair)
    #expect(LinkAction(url: pair, isPairLink: true, isPairing: true) == .ignore)
}

@Test func anOpenLinkNamesItsRefAndOtherLinksDoNothing() {
    let open = URL(string: "life://open?ref=person:ana")!
    #expect(LinkAction(url: open, isPairLink: false, isPairing: true) == .open("person:ana"))
    let bound = URL(string: "life://open?ref=obs_0123456789ab&life=https://a.invalid&client=client-a&kind=matter")!
    #expect(
        LinkAction(url: bound, isPairLink: false, isPairing: false)
            == .open("obs_0123456789ab", life: "https://a.invalid", client: "client-a", kind: "matter"))
    #expect(LinkAction(url: URL(string: "life://open")!, isPairLink: false, isPairing: false) == .ignore)
    #expect(LinkAction(url: URL(string: "life://other")!, isPairLink: false, isPairing: false) == .ignore)
}

@Test func screenLinksParseTypedDestinationsAndIgnoreUnknownNames() {
    #expect(
        LinkAction(url: URL(string: "life://open?screen=thread")!, isPairLink: false, isPairing: false)
            == .screen(.thread))
    #expect(
        LinkAction(url: URL(string: "life://open?screen=share")!, isPairLink: false, isPairing: false)
            == .screen(.share))
    #expect(
        LinkAction(url: URL(string: "life://open?screen=pendant")!, isPairLink: false, isPairing: false)
            == .screen(.pendant))
    #expect(
        LinkAction(url: URL(string: "life://open?screen=voices")!, isPairLink: false, isPairing: false)
            == .screen(.voices))
    #expect(
        LinkAction(url: URL(string: "life://open?screen=messaging")!, isPairLink: false, isPairing: false)
            == .screen(.messaging))
    #expect(
        LinkAction(url: URL(string: "life://open?screen=settings")!, isPairLink: false, isPairing: false)
            == .screen(.settings(nil)))
    #expect(
        LinkAction(url: URL(string: "life://open?screen=settings/connection")!, isPairLink: false, isPairing: false)
            == .screen(.settings("connection")))
    #expect(
        LinkAction(url: URL(string: "life://open?screen=settings/messaging")!, isPairLink: false, isPairing: false)
            == .screen(.settings("messaging")))
    #expect(LinkAction(url: URL(string: "life://open?screen=")!, isPairLink: false, isPairing: false) == .ignore)
    #expect(LinkAction(url: URL(string: "life://open?screen=bogus")!, isPairLink: false, isPairing: false) == .ignore)
    #expect(
        LinkAction(url: URL(string: "life://open?screen=settings/")!, isPairLink: false, isPairing: false)
            == .ignore)
    #expect(
        LinkAction(
            url: URL(string: "life://open?ref=dec_0123456789ab&screen=pendant")!, isPairLink: false, isPairing: false)
            == .open("dec_0123456789ab"))
}

@Test func everyScreenHasItsLink() {
    let screens: [(String, ScreenLink)] = [
        ("pendant/pair", .pendantPair), ("pendant/light", .pendantLight), ("agent-work", .agentWork),
        ("computer-screen", .computerScreen), ("settings/privacy/about-you", .settings("privacy/about-you")),
    ]
    for (name, screen) in screens { #expect(ScreenLink(name) == screen) }
    #expect(ScreenLink("pendant/other") == nil)
}

@Test("A widget offers pairing only while he hasn’t said whether he has a pendant")
func pairingLinkOnlyWhileUndecided() throws {
    let link = try #require(PendantState.undecided.pairingLink)
    #expect(LinkAction(url: link, isPairLink: false, isPairing: false) == .screen(.pendantPair))
    #expect(PendantState.absent.pairingLink == nil)
    #expect(PendantState.paired.pairingLink == nil)
}
