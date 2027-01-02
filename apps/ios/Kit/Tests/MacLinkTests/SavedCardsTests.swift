import AuthenticationServices
import Foundation
import LocalAuthentication
import Security
import Synchronization
import Testing

@testable import MacLink

// Payment companies' published test numbers.
private let visa = "4242424242424242"
private let now = Date(timeIntervalSince1970: 1_798_675_200)  // 31 December 2026
private func card(_ number: String = visa, _ year: Int = 2031, _ month: Int = 4, code: String? = "123")
    -> PaymentCard?
{
    PaymentCard.Expiry(year: year, month: month).flatMap {
        PaymentCard(number: number, holder: " Sam Made-Up ", expiry: $0, code: code, now: now)
    }
}

@Test func onlyACardThatCanPayIsACard() {
    #expect(card("4242 4242-4242 4242")?.number == visa)
    #expect(card()?.holder == "Sam Made-Up")
    #expect(card(code: "")?.code == nil && card(code: nil) != nil)
    #expect(card("4242424242424241") == nil)
    #expect(card("0000000000000000") == nil)
    #expect(card("42424242") == nil)
    #expect(card("٤٢٤٢٤٢٤٢٤٢٤٢٤٢٤٢") == nil)
    #expect(card(code: "12") == nil && card(code: "12a") == nil)
    #expect(card(visa, 2026, 12) != nil)
    #expect(card(visa, 2026, 11) == nil)
    #expect(card(visa, 2031, 13) == nil)
    #expect(
        [visa, "5555555555554444", "2223003122003222", "378282246310005", "6011111111111117"].map {
            card($0)?.face.brand
        } == ["Visa", "Mastercard", "Mastercard", "American Express", "Card"])
}

@Test func aCardsWordsNeverHoldItsNumber() throws {
    let words = try #require(card()).description
    #expect(words == "PaymentCard(Visa 4242)")
}

@MainActor @Test func aCardIsKeptBehindFaceIDAndListedWithoutItsNumber() async throws {
    let items = FakeSavedLoginItems()
    let cards = SavedCards(items: items, hasPasscode: { true })
    let made = try #require(card())
    #expect(await cards.add([made, made]) == ImportBatchResult(saved: 1, updated: 0, skipped: 1, failed: 0))
    let item = try #require(items.added.first)
    #expect(item[kSecClass as String] as? String == kSecClassGenericPassword as String)
    #expect(
        (item[kSecAttrAccessControl as String] as CFTypeRef?).map { CFGetTypeID($0) } == SecAccessControlGetTypeID())
    #expect(item[kSecAttrAccessible as String] == nil)
    let account = try #require(item[kSecAttrAccount as String] as? String)
    #expect(account == "Visa|4242|2031-04")
    for (key, value) in item where key != kSecValueData as String {
        #expect(!"\(value)".contains(visa) && !"\(value)".contains("Sam"))
    }
    #expect(SavedCards.listQuery[kSecReturnData as String] == nil)
    #expect((SavedCards.listQuery[kSecUseAuthenticationContext as String] as? LAContext)?.interactionNotAllowed == true)

    items.rows = [[kSecAttrAccount as String: account, kSecValuePersistentRef as String: Data("a".utf8)]]
    let saved = try #require(cards.list().first)
    #expect(saved.face == made.face)

    let secret = try #require(item[kSecValueData as String] as? Data)
    items.password = String(bytes: secret, encoding: .utf8)
    #expect(await cards.add([made]).skipped == 1)
    let read = await cards.card(saved, reason: "Pay", now: now)
    #expect(read?.number == visa && read?.code == "123" && read?.holder == "Sam Made-Up")
    #expect(items.reads.first?[kSecUseAuthenticationContext as String] != nil)

    items.unavailable.withLock { $0 = true }
    #expect(!cards.delete(saved))
    #expect(cards.available() == nil)
    #expect(SavedLogins(items: items).available() == nil)
    items.unavailable.withLock { $0 = false }
    #expect(cards.delete(saved))
    #expect(items.deleted.first?[kSecValuePersistentRef as String] as? Data == saved.ref)
}

@MainActor @Test func noPasscodeOrACancelledFaceIDGivesNoCard() async throws {
    let items = FakeSavedLoginItems()
    let made = try #require(card())
    let refused = await SavedCards(items: items, hasPasscode: { false }).add([made])
    #expect(refused.failed == 1 && refused.refusal == .noPasscode)
    #expect(items.added.isEmpty)
    items.readFailure = errSecUserCanceled
    let saved = SavedCard(face: made.face, ref: Data("a".utf8), position: 1)
    let cards = SavedCards(items: items, hasPasscode: { true })
    items.rows = [
        [kSecAttrAccount as String: "Visa|4242|2031-04", kSecValuePersistentRef as String: Data("a".utf8)]
    ]
    let cases: [(OSStatus, VaultRefusal?)] = [(errSecUserCanceled, .cancelled), (errSecInteractionNotAllowed, nil)]
    for (status, expected) in cases {
        items.readFailure = status
        var refusal: VaultRefusal?
        let read = await cards.card(saved, reason: "Pay", now: now, refused: { refusal = $0 })
        #expect(read == nil && refusal == expected)
        #expect(
            await cards.add([made])
                == ImportBatchResult(saved: 0, updated: 0, skipped: 0, failed: 1, refusal: expected))
    }
    items.unavailable.withLock { $0 = true }
    #expect(await cards.add([made]) == ImportBatchResult(saved: 0, updated: 0, skipped: 0, failed: 1))
    #expect(items.added.isEmpty)
}

@Test func aTransferKeepsItsCardsAndCountsWhatItLeaves() {
    func field(_ value: String?) -> ASImportableEditableField? {
        value.map { ASImportableEditableField(id: nil, fieldType: .string, value: $0) }
    }
    func item(_ number: String, _ expiry: String?) -> ASImportableItem {
        ASImportableItem(
            id: Data([2]), title: "Made up", scope: nil,
            credentials: [
                .creditCard(
                    .init(
                        number: field(number), fullName: field("Sam"), cardType: field("visa"),
                        verificationNumber: field(nil), pin: field("9999"), expiryDate: field(expiry),
                        validFrom: nil))
            ])
    }
    let parsed = LoginImport.parseTransfer(
        [
            ASImportableAccount(
                id: Data([1]), userName: "", email: "", collections: [],
                items: [item(visa, "2031-04"), item(visa, "2031-04"), item(visa, "2020-01"), item(visa, nil)])
        ], now: now)
    #expect(parsed.cards.map(\.number) == [visa])
    #expect(parsed.cards.first?.code == nil)
    #expect(parsed.candidates.isEmpty && parsed.rejected == 2 && parsed.duplicates == 1)
}

@MainActor @Test func matchingCardLabelsHaveDistinctReferences() async throws {
    let items = FakeSavedLoginItems()
    let store = SavedCards(items: items, hasPasscode: { true })
    let first = try #require(card())
    let second = try #require(card("4000000000024242"))
    let cards = [first, second]
    #expect(await store.add(cards).saved == 2)
    items.rows = items.added.enumerated().map { index, row in
        [
            kSecAttrAccount as String: row[kSecAttrAccount as String]!,
            kSecValuePersistentRef as String: Data([UInt8(index)]),
        ]
    }
    let rows = store.list()
    #expect(rows.map(\.position) == [1, 2])
    #expect(Set(rows.map(\.id)).count == 2)
    let last = try #require(rows.last)
    #expect(store.delete(last))
    #expect(items.deleted.first?[kSecValuePersistentRef as String] as? Data == Data([1]))
}

@Test func anExpiryIsReadAsItIsTyped() throws {
    let august = try #require(PaymentCard.Expiry(year: 2029, month: 8))
    #expect(["08/29", "8/29", "08/2029", " 08 / 29 "].allSatisfy { PaymentCard.Expiry(typed: $0) == august })
    #expect(
        ["", "08", "0829", "13/29", "00/29", "08/9", "08/029", "aa/29"].allSatisfy {
            PaymentCard.Expiry(typed: $0) == nil
        })
    #expect(august.typed == "08/29")
    #expect(["0", "08", "08/", "08/2"].allSatisfy { PaymentCard.Expiry.whileTyping($0) == $0 })
    #expect(PaymentCard.Expiry.whileTyping("082") == "08/2")
    #expect(PaymentCard.Expiry.whileTyping("0829") == "08/29")
}

@Test func cardExpiryMatchesWithGraceBoundary() throws {
    let dec = try #require(PaymentCard.Expiry(year: 2026, month: 12))
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = .gmt
    let lastDay = try #require(calendar.date(from: DateComponents(year: 2026, month: 12, day: 31, hour: 23)))
    let graceDay = try #require(calendar.date(from: DateComponents(year: 2027, month: 1, day: 1, hour: 23)))
    let expired = try #require(calendar.date(from: DateComponents(year: 2027, month: 1, day: 2, hour: 0)))
    #expect(!dec.isPast(lastDay))
    #expect(!dec.isPast(graceDay))
    #expect(dec.isPast(expired))
}

@MainActor @Test func syncCardUpdatesRequireTheExactReviewedSecretAndReference() async throws {
    let items = FakeSavedLoginItems()
    let store = SavedCards(items: items, hasPasscode: { true })
    let original = try #require(card(visa, 2099))
    let changed = try #require(card(visa, 2099, code: "321"))
    let context = LAContext()
    #expect(await store.saveFromSync(original, replacing: nil, context: context, check: {}))
    let item = try #require(items.added.first)
    let ref = Data([1])
    items.rows = [[kSecAttrAccount as String: "Visa|4242|2099-04", kSecValuePersistentRef as String: ref]]
    let secret = try #require(item[kSecValueData as String] as? Data)
    items.password = String(bytes: secret, encoding: .utf8)
    #expect(!(await store.saveFromSync(changed, replacing: nil, context: context, check: {})))
    #expect(!(await store.saveFromSync(changed, replacing: (Data([2]), original), context: context, check: {})))
    #expect(!(await store.saveFromSync(original, replacing: (ref, changed), context: context, check: {})))
    #expect(items.updated.isEmpty)
    #expect(await store.saveFromSync(changed, replacing: (ref, original), context: context, check: {}))
    #expect(items.updated.count == 1)
    let collision = try #require(card("4000000000024242", 2099))
    #expect(await store.saveFromSync(collision, replacing: nil, context: context, check: {}))
    #expect(items.added.last?[kSecAttrAccount as String] as? String == "Visa|4242|2099-04|2")
    items.unavailable.withLock { $0 = true }
    #expect(!(await store.saveFromSync(changed, replacing: (ref, original), context: context, check: {})))
}
