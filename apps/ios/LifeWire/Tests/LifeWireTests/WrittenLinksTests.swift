import Foundation
import Testing
@testable import LifeWire

@Suite("WrittenLinks")
struct WrittenLinksTests {
    private func words(_ text: String, _ addresses: [String] = []) -> [String] {
        WrittenLinks.found(in: text, addresses: addresses).map { String(text[$0.range]) }
    }

    @Test("Life's addresses are marked wherever they stand, over two lines and twice, and a missing one drops no other")
    func lifesAddresses() {
        let text = "12 rue Jean-Jaurès\n69002 Lyon, or 3 rue Bleue? 3 rue Bleue!"
        #expect(
            words(text, ["not in it 5", "12 rue Jean-Jaurès\n69002 Lyon", "3 rue Bleue"])
                == ["12 rue Jean-Jaurès\n69002 Lyon", "3 rue Bleue", "3 rue Bleue"])
    }

    @Test("the system's detector adds the addresses it reads, phone numbers and web links")
    func systemsOwn() {
        #expect(words("Meet at 1 Infinite Loop, Cupertino, CA 95014") == ["1 Infinite Loop, Cupertino, CA 95014"])
        #expect(words("call +33 6 12 34 56 78 now") == ["+33 6 12 34 56 78"])
        #expect(WrittenLinks.found(in: "see example.com/a").first?.url.absoluteString == "http://example.com/a")
        #expect(words("See you at 8") == [])
    }

    @Test(
        "an order number, an account number or a date is no phone number",
        arguments: ["12345678901", "123-4-56789-0", "08-12-2026", "99999999999999"])
    func noPhone(_ number: String) { #expect(WrittenLinks.phoneURL(number) == nil) }

    @Test("a phone number is dialled by its digits")
    func phone() {
        #expect(WrittenLinks.phoneURL("+66 81 234 5678")?.absoluteString == "tel:+66812345678")
        #expect(WrittenLinks.phoneURL("081-234-5678")?.absoluteString == "tel:0812345678")
        #expect(WrittenLinks.phoneURL("(415) 555-0100")?.absoluteString == "tel:4155550100")
    }

    @Test("what is already a link or code stays as it is")
    func skips() {
        let text = "12 rue Bleue"
        #expect(WrittenLinks.found(in: text, addresses: [text], skipping: [text.startIndex..<text.endIndex]).isEmpty)
    }

    @Test("a written address asks for a maps app, a maps link someone sent doesn't")
    func maps() throws {
        let url = try #require(MapsApp.link(toAddress: "12 rue Bleue\n69002 Lyon"))
        #expect(MapsApp.address(in: url) == "12 rue Bleue, 69002 Lyon")
        #expect(MapsApp.address(in: try #require(URL(string: "https://maps.apple.com/?q=Lyon"))) == nil)
    }
}
