import Contacts

// Which card of Contacts a person's new handles go on, and that save: adding only, never editing or removing what a card
// holds. Apart from the helper that runs it (LifeEventKit/Contacts.swift) so it is tested on made-up cards.

/// What a directory change added to a person: `known` are the handles they already had there.
public struct ContactAddition: Decodable, Sendable {
    public let name: String
    public let known: [String]
    public let phones: [String]
    public let emails: [String]

    public init(name: String, known: [String], phones: [String], emails: [String]) {
        self.name = name
        self.known = known
        self.phones = phones
        self.emails = emails
    }
}

/// Contacts as this reads and writes it.
public struct ContactCards {
    let holding: (String) throws -> [CNContact]
    let named: (String) throws -> [CNContact]
    let save: (CNSaveRequest) throws -> Void

    public init(
        holding: @escaping (String) throws -> [CNContact], named: @escaping (String) throws -> [CNContact],
        save: @escaping (CNSaveRequest) throws -> Void
    ) {
        self.holding = holding
        self.named = named
        self.save = save
    }

    public static func of(_ store: CNContactStore) -> ContactCards {
        let keys: [any CNKeyDescriptor] = [
            CNContactFormatter.descriptorForRequiredKeys(for: .fullName),
            CNContactPhoneNumbersKey as any CNKeyDescriptor,
            CNContactEmailAddressesKey as any CNKeyDescriptor,
        ]
        return ContactCards(
            holding: { handle in
                let matching =
                    handle.contains("@")
                    ? CNContact.predicateForContacts(matchingEmailAddress: handle)
                    : CNContact.predicateForContacts(matching: CNPhoneNumber(stringValue: handle))
                return try store.unifiedContacts(matching: matching, keysToFetch: keys)
            },
            named: { name in
                try store.unifiedContacts(
                    matching: CNContact.predicateForContacts(matchingName: name), keysToFetch: keys)
            },
            save: { try store.execute($0) })
    }
}

/// How an addition ended: `already` there, `added` to their card, or on a `new` one.
public enum ContactOutcome: String, Sendable {
    case already, added, new
}

/// The one card that is surely this person's: it holds a handle they already had, else it alone has their whole name, of
/// two words or more (a "Sam" may be any Sam). None when that can't be told.
func cardOf(_ a: ContactAddition, in cards: ContactCards) throws -> CNContact? {
    var known: [String: CNContact] = [:]
    for handle in a.known {
        for card in try cards.holding(handle) { known[card.identifier] = card }
    }
    if known.count == 1 { return known.values.first }
    guard known.isEmpty, a.name.split(separator: " ").count > 1 else { return nil }
    let named = try cards.named(a.name).filter {
        CNContactFormatter.string(from: $0, style: .fullName)?.compare(a.name, options: .caseInsensitive)
            == .orderedSame
    }
    return named.count == 1 ? named.first : nil
}

/// Saves the handles no card holds yet on this person's card, else on a new one in the account Contacts adds to.
public func saveAddition(_ a: ContactAddition, in cards: ContactCards) throws -> ContactOutcome {
    let phones = try a.phones.filter { try cards.holding($0).isEmpty }
    let emails = try a.emails.filter { try cards.holding($0).isEmpty }
    if phones.isEmpty && emails.isEmpty { return .already }
    let was = try cardOf(a, in: cards)
    guard let card = was.map({ $0.mutableCopy() as? CNMutableContact }) ?? CNMutableContact() else {
        throw CocoaError(.coderInvalidValue)
    }
    card.phoneNumbers += phones.map { CNLabeledValue(label: nil, value: CNPhoneNumber(stringValue: $0)) }
    card.emailAddresses += emails.map { CNLabeledValue(label: nil, value: $0 as NSString) }
    let request = CNSaveRequest()
    if was == nil {
        let words = a.name.split(separator: " ", maxSplits: 1).map(String.init)
        card.givenName = words.first ?? ""
        card.familyName = words.count > 1 ? words[1] : ""
        request.add(card, toContainerWithIdentifier: nil)
    } else {
        request.update(card)
    }
    try cards.save(request)
    return was == nil ? .new : .added
}
