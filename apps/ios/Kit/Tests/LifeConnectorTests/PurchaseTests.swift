import Foundation
import LifeNotifications
import LifeThreadState
@testable import LifeTransport
@testable import LifeWire
import MacLink
import Testing
import Wire

private func purchaseCard(
    _ kind: String = "purchase", address: String = "https://harbour.example/cart"
)
    throws -> RequestForOwner
{
    let json = """
        {"ref":"dec_1","cardVersion":"0000000000000000","group":"agent question","title":"t","question":"q","asker":"a",
        "clips":[],"likelyPeople":[],"links":[],"deadline":600,"options":[{"id":"yes","label":"Pay","pays":true}],"needs":[{"kind":"\(kind)","line":"l",
        "browser":"web_1111111111111111","quantity":"1","item":"ticket","total":"€24.50","currency":"EUR","amount":2450,
        "checkout":{"seller":"harbour.example","picture":"YWJj","button":"Pay","orderLine":"1 ticket","amounts":["€24.50"],
        "address":"\(address)","document":1798753581739.723}}]}
        """
    return try JSONDecoder().decode(RequestForOwner.self, from: Data(json.utf8))
}

@Test func purchaseFractionalBrowserTimestampAndShopOrigin() throws {
    let card = try purchaseCard(address: "https://harbour.example:8443/cart/confirm?session=sample#item")
    let order = try #require(card.purchase)
    #expect(order.checkout.shopOrigin?.absoluteString == "https://harbour.example:8443")
    for address in ["http://harbour.example", "https://other.example", "https://other@harbour.example", "/cart"] {
        let invalid = try purchaseCard(address: address)
        #expect(invalid.purchase?.checkout.shopOrigin == nil)
    }
}

@Test func purchaseOnlyInApp() throws {
    for kind in ["purchase", "future"] {
        let card = try purchaseCard(kind)
        #expect(card.isPurchase)
        #expect(WatchSnapshotBuilder.isSensitiveCard(card))
        #expect(OwnerRequestNotification.actions(card).isEmpty)
        #expect(OwnerRequestNotification.answer("option:yes", typed: nil, to: card) == nil)
        #expect(card.answer(words: "yes") == nil)
        #expect(card.computerScreenDone == nil)
        #expect(card.answer(card.options[0]) == nil)
        #expect(card.includesPayment(in: AnswerRequest(ref: card.ref, options: ["yes"], cardVersion: card.cardVersion)))
        #expect(RequestThreadItem(requestForOwner: card).rowLongPressLaterEffect(isQueued: false, now: .now) == nil)
        #expect(OwnerRequestNotification.of(card, card: "private").card.isEmpty)
        #expect(SendTap.isOutwardAction(card.options[0], on: card))
        #expect((card.purchase == nil) == (kind == "future"))
    }
}

@Test @MainActor func purchaseOnceEvenOnTimeout() async throws {
    let card = try purchaseCard()
    let now = Date(timeIntervalSinceReferenceDate: 0)
    let expiry = try #require(PaymentCard.Expiry(typed: "08/29"))
    let payment = try #require(PaymentCard(number: "4242424242424242", holder: "", expiry: expiry, code: nil, now: now))
    let key = UUID().uuidString
    let defaults = try #require(UserDefaults(suiteName: key))
    defer { defaults.removePersistentDomain(forName: key) }
    let attempts = PurchaseAttempts(defaults: defaults)
    var calls = 0
    var current = true
    func post(_ approval: PurchaseApproval) async throws -> PurchaseApproval.Outcome {
        calls += 1
        #expect(approval.parts.map(\.part) == [.number, .expiry])
        throw URLError(.timedOut)
    }
    await attempts.pay(card, key: key, now: { now }, isCurrent: { true }, read: { nil }, post: post)
    await attempts.pay(
        card, key: key, now: { now.addingTimeInterval(600) }, isCurrent: { true }, read: { payment }, post: post)
    await attempts.pay(
        card, key: key, now: { now }, isCurrent: { current },
        read: {
            current = false; return payment
        }, post: post)
    #expect(calls == 0)
    for book in [attempts, attempts, PurchaseAttempts(defaults: defaults)] {
        await book.pay(card, key: key, now: { now }, isCurrent: { true }, read: { payment }, post: post)
        #expect(book.step(key) == .finished(.unknown))
    }
    #expect(calls == 1)
}

@Test func purchaseReplies() {
    typealias Outcome = PurchaseApproval.Outcome
    for result in [Outcome.hand, .unknown, .paid, .bankCheck] {
        let body = Data("{\"outcome\":\"\(result.rawValue)\",\"attempt\":\"shop\"}".utf8)
        #expect(Outcome.read(status: 200, data: body, browser: "shop") == result)
    }
    for code in [400, 403, 409] {
        #expect(Outcome.read(status: code, data: Data(), browser: "") == .refused)
    }
    #expect(Outcome.read(status: 401, data: Data(), browser: "") == .unknown)
    let wrong = Data(#"{"outcome":"hand","attempt":"other"}"#.utf8)
    #expect(Outcome.read(status: 200, data: wrong, browser: "shop") == .unknown)
    #expect(Outcome.read(status: 200, data: Data(), browser: "") == .unknown)
}

@Test func purchaseServerCards() throws {
    let source = try Data(wireText("life/ask_request_parts.json").utf8)
    let cards = try JSONDecoder.wire.decode([RequestForOwner].self, from: source)
    let card = try #require(cards.first { $0.isPurchase })
    #expect(card.purchase?.earlierPrice == "EUR 11.00")
    #expect(card.purchase?.checkout.seller == "shop.example")
    let report = try #require(cards.first { $0.options.contains { $0.purchaseReport != nil } })
    #expect(!report.isPurchase)
    let options = report.options.filter { $0.purchaseReport != nil }
    #expect(Set(options.compactMap { $0.purchaseReport?.outcome }) == ["paid", "notPaid"])
    for option in options {
        let request = try #require(report.answer(option))
        #expect(request.options == [option.id])
        #expect(request.cardVersion == report.cardVersion)
        #expect(!report.includesPayment(in: request))
    }
    let receipt = try wireText("life/read_life_conversation_purchase.json")
    for (outcome, summary) in [
        ("paid", "Paid EUR 12.30 to shop.example"),
        ("unknown", "This may have been paid"),
        ("bankCheck", "Your bank wants a yes from you"),
    ] {
        let data = Data(receipt.replacingOccurrences(of: "\"paid\"", with: "\"\(outcome)\"").utf8)
        let thread = try JSONDecoder.wire.decode(ThreadRead.self, from: data)
        let item = try #require(thread.cards.first)
        #expect(item.closed?.purchaseResult?.outcome.rawValue == outcome)
        #expect(item.asked?.purchase?.checkout.seller == "shop.example")
        #expect(ThreadRequestPresentation.settledSummary(for: item) == summary)
    }
}

@Test func purchaseChangedCheckoutStopsWithoutOfferingAnotherPayment() {
    #expect(PurchaseApproval.Outcome.read(status: 412, data: Data(), browser: "shop") == .changed)
}

@Test func purchaseChangedPageAtSamePriceAsksNormally() throws {
    let source = try wireText("life/ask_request_parts.json").replacingOccurrences(of: "EUR 11.00", with: "EUR 12.30")
    let cards = try JSONDecoder.wire.decode([RequestForOwner].self, from: Data(source.utf8))
    let order = try #require(cards.first { $0.isPurchase }?.purchase)
    #expect(order.checkout.earlierTotal == order.total)
    #expect(order.earlierPrice == nil)
}
