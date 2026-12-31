import Contacts
import Testing

@testable import ContactRules

/// Made-up Contacts: `cards`, and what was saved.
private final class Book {
    var cards: [CNMutableContact]
    var saves = 0
    init(_ cards: [CNMutableContact] = []) { self.cards = cards }
    var asCards: ContactCards {
        ContactCards(
            holding: { h in
                self.cards.filter { c in
                    c.phoneNumbers.contains { $0.value.stringValue == h }
                        || c.emailAddresses.contains { $0.value as String == h }
                }
            },
            named: { n in self.cards.filter { "\($0.givenName) \($0.familyName)".contains(n) } },
            save: { _ in self.saves += 1 })
    }
}

private func card(_ given: String, _ family: String = "", phone: String? = nil) -> CNMutableContact {
    let c = CNMutableContact()
    c.givenName = given
    c.familyName = family
    if let phone { c.phoneNumbers = [CNLabeledValue(label: nil, value: CNPhoneNumber(stringValue: phone))] }
    return c
}

private func adding(_ name: String, known: [String] = [], phones: [String] = ["+33600000002"], emails: [String] = [])
    -> ContactAddition
{ ContactAddition(name: name, known: known, phones: phones, emails: emails) }

@Test func aHandleAnyCardHoldsIsLeftAlone() throws {
    let book = Book([card("Someone", "Else", phone: "+33600000002")])
    #expect(try saveAddition(adding("Nina Example"), in: book.asCards) == .already)
    #expect(book.saves == 0)
}

@Test func aNewPersonGetsANewCard() throws {
    let book = Book()
    #expect(try saveAddition(adding("Nina Example"), in: book.asCards) == .new)
    #expect(book.saves == 1)
}

@Test func theCardHoldingAKnownHandleIsTheirsWhateverItsName() throws {
    let mine = card("Mum", phone: "+33600000001")
    let book = Book([mine, card("Nina", "Example")])
    let a = adding("Nina Example", known: ["+33600000001"])
    #expect(try cardOf(a, in: book.asCards)?.identifier == mine.identifier)
    #expect(try saveAddition(a, in: book.asCards) == .added)
}

@Test func theOneCardOfTheirWholeNameIsTheirs() throws {
    #expect(try saveAddition(adding("nina example"), in: Book([card("Nina", "Example")]).asCards.anyCase) == .added)
}

@Test func aFirstNameAloneOrTwoNamesakesNeverPickACard() throws {
    #expect(try saveAddition(adding("Sam"), in: Book([card("Sam")]).asCards) == .new)
    let two = Book([card("Nina", "Example"), card("Nina", "Example")])
    #expect(try saveAddition(adding("Nina Example"), in: two.asCards) == .new)
    #expect(try saveAddition(adding("Nina Example"), in: Book([card("Nina", "Example-Smith")]).asCards) == .new)
}

@Test func theirKnownHandlesOnTwoCardsNeverPickOne() throws {
    let book = Book([card("Nina", phone: "1"), card("Nina", "Example", phone: "2")])
    #expect(try cardOf(adding("Nina Example", known: ["1", "2"]), in: book.asCards) == nil)
}

extension ContactCards {
    /// Contacts finds a name whatever its case.
    fileprivate var anyCase: ContactCards {
        ContactCards(holding: holding, named: { try named($0.capitalized) }, save: save)
    }
}
