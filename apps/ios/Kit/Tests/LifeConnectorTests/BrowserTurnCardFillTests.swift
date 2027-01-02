import Foundation
@testable import LifeTransport
import LifeWire
import MacLink
import Testing

/// A published test number.
private func card(code: String? = "123", holder: String = "Sam Made-Up") throws -> PaymentCard {
    let expiry = try #require(PaymentCard.Expiry(year: 2029, month: 8))
    return try #require(
        PaymentCard(
            number: "4242424242424242", holder: holder, expiry: expiry, code: code,
            now: Date(timeIntervalSince1970: 1_798_000_000)))
}

@MainActor @Suite struct BrowserTurnCardFillTests {
    let fill = BrowserTurnCardFill()

    @Test func theCardGoesAsPartsAndNeverIntoALog() throws {
        let write = BrowserTurn.CardWrite(ref: "dec_1", cardVersion: "v1", parts: try card().parts, isTapped: nil)
        let encoder = JSONEncoder()
        encoder.outputFormatting = .sortedKeys
        #expect(
            String(bytes: try encoder.encode(write), encoding: .utf8)
                == #"{"cardVersion":"v1","parts":[{"part":"number","value":"4242424242424242"},{"part":"expiry","value":"08\/29"},{"part":"code","value":"123"},{"part":"holder","value":"Sam Made-Up"}],"ref":"dec_1"}"#
        )
        #expect(!"\(try card().parts)".contains("4242"))
        #expect(try card(code: nil, holder: "").parts.map(\.part) == [.number, .expiry])
    }

    @Test func aPageThatTakesItAllIsFilledWithOrWithoutTheName() async throws {
        let made = try card()
        #expect(await fill.fill({ made }, with: { _, _ in .filled([.number, .expiry, .code]) }) == nil)
        #expect(fill.step == .filled && fill.byHand.isEmpty)
    }

    @Test func aCardKeptWithoutItsCodeSaysToTypeIt() async throws {
        let made = try card(code: nil)
        let words = await fill.fill({ made }, with: { _, _ in .filled([.number, .expiry]) })
        #expect(fill.step == .filled && words == "Type the security code yourself")
    }

    @Test func aFieldLifeCannotTellIsHisToTap() async throws {
        let made = try card()
        #expect(await fill.fill({ made }, with: { _, _ in .filled([.number, .expiry]) }) == nil)
        #expect(fill.step == .byHand && fill.byHand == [.number, .expiry, .code, .holder])
        #expect(await fill.put(.code, with: { _, _ in .filled([]) }) == "Tap the field on the page first")
        #expect(fill.step == .byHand)
        var sent: [BrowserTurn.CardPart] = []
        let words = await fill.put(.code) { parts, isTapped in
            #expect(isTapped)
            sent = parts
            return .filled([.code])
        }
        #expect(words == nil && sent.map(\.part) == [.code] && sent.first?.value == "123")
        #expect(fill.step == .filled && fill.byHand.isEmpty)
        // The card went with the last field.
        #expect(await fill.put(.code, with: { _, _ in .filled([.code]) }) == nil)
    }

    @Test func changingCardsDropsThePreviousManualFields() async throws {
        let first = try card()
        for cancel in [true, false] {
            _ = await fill.fill({ first }, with: { _, _ in .filled([.number]) })
            _ = await fill.fill({ cancel ? nil : first }, with: { _, _ in .failed("Offline") })
            #expect(fill.step == .ready && fill.byHand.isEmpty)
            _ = await fill.put(.code) { _, _ in
                Issue.record("Used a previous card")
                return .filled([])
            }
        }
    }

    @Test func aCancelledFaceIDSendsNothing() async {
        let words = await fill.fill(
            { nil },
            with: { _, _ in
                Issue.record("sent without a card")
                return .filled([])
            })
        #expect(fill.step == .ready && words == "Card not filled")
    }

    @Test func aTurnHeLeftKeepsNoCardAndSendsNone() async throws {
        let made = try card()
        _ = await fill.fill({ made }, with: { _, _ in .filled([]) })
        #expect(fill.step == .byHand)
        fill.letGo()
        #expect(fill.step == .ready && fill.byHand.isEmpty)
        // Left while Face ID asked.
        let words = await fill.fill(
            {
                fill.letGo()
                return made
            },
            with: { _, _ in
                Issue.record("sent to a turn he left")
                return .filled([])
            })
        #expect(words == nil && fill.step == .ready)
    }

    @Test func pageFlowCoalescesScrollAndTextAndHandlesClosedAndTimedOut() throws {
        var flow = BrowserTurn.Flow()
        let view = BrowserTurn.View(
            generation: "tab1:400x760", width: 400, height: 760, picture: Data([1, 2]),
            url: "https://shop.example/checkout", host: "shop.example", isSecure: true,
            canGoBack: true, isPopup: false, canFillCard: true)
        flow.finishLook(answer: .init(outcome: .waiting, why: "", view: view), after: nil)
        flow.press(x: 10, y: 20)
        flow.text("42")
        flow.text("42")
        #expect(flow.actions.count == 2)
        #expect(flow.actions[1] == .text(generation: "tab1:400x760", text: "4242"))
        flow.scroll(x: 100, y: 200, dx: 0, dy: 40)
        flow.scroll(x: 100, y: 220, dx: 0, dy: 30)
        #expect(flow.actions.count == 3)
        #expect(flow.actions[2] == .scroll(generation: "tab1:400x760", x: 100, y: 220, dx: 0, dy: 70))

        var timedOut = flow
        timedOut.finishLook(answer: .init(outcome: .timedOut, why: "Checkout timed out."), after: nil)
        #expect(!timedOut.isActive && timedOut.endedOutcome == .timedOut)

        var closed = flow
        closed.finishLook(answer: .init(outcome: .closed, why: "Checkout closed."), after: nil)
        #expect(!closed.isActive && closed.endedOutcome == .closed)
    }

    private func look(
        url: String = "https://shop.example/pay", field: BrowserTurn.FocusedField? = nil,
        select: BrowserTurn.Select? = nil, dialog: BrowserTurn.Dialog? = nil
    ) -> BrowserTurn.Answer {
        .init(
            outcome: .waiting, why: "",
            view: .init(
                generation: "tab1:400x760", width: 400, height: 760, picture: Data([1]), url: url,
                host: "shop.example", dialog: dialog, select: select, focusedField: field))
    }

    private func field(y: Double) -> BrowserTurn.FocusedField {
        .init(inputType: .number, rect: .init(x: 10, y: y, width: 200, height: 40))
    }

    @Test func aListHeChoseFromStaysShutUntilHePressesThePageAgain() throws {
        let list = { (picked: Int) in
            BrowserTurn.Select(
                label: "Country",
                options: (0..<3).map { .init(index: $0, label: "\($0)", isSelected: $0 == picked, isDisabled: false) },
                rect: .init(x: 0, y: 0, width: 200, height: 40))
        }
        var flow = BrowserTurn.Flow()
        flow.finishLook(answer: look(select: list(0)), after: nil)
        #expect(flow.list != nil && flow.field == nil)
        flow.select(index: 2)
        #expect(flow.list == nil, "shut at his tap, before his computer answers")
        flow.finishLook(answer: look(select: list(2)), after: flow.actions.first)
        flow.finishLook(answer: look(select: list(2)), after: nil)
        #expect(flow.list == nil, "the list keeps the page's focus, and stays shut")
        flow.press(x: 20, y: 20)
        #expect(flow.list == nil, "the old picture never opens it again")
        flow.finishLook(answer: look(select: list(2)), after: flow.actions.first)
        #expect(flow.list == list(2))
    }

    @Test func aKeyboardHePutAwayComesBackOnAPressNextOrAnotherPage() throws {
        var flow = BrowserTurn.Flow()
        flow.finishLook(answer: look(field: field(y: 10)), after: nil)
        #expect(flow.field == field(y: 10))
        flow.putInputAway()
        flow.finishLook(answer: look(field: field(y: 90)), after: nil)
        #expect(flow.field == nil)
        flow.key(.tab)
        flow.finishLook(answer: look(field: field(y: 90)), after: flow.actions.first)
        #expect(flow.field == field(y: 90))
        flow.putInputAway()
        flow.finishLook(answer: look(url: "https://bank.example/code", field: field(y: 5)), after: nil)
        #expect(flow.field == field(y: 5))
        flow.finishLook(
            answer: look(
                field: field(y: 5), dialog: .init(type: "confirm", message: "Sure?", defaultPrompt: nil)),
            after: nil)
        #expect(flow.field == nil, "a dialog comes first")
    }

    @Test func thePageSlidesJustEnoughToKeepTheFieldAboveTheKeyboard() throws {
        var flow = BrowserTurn.Flow()
        flow.finishLook(answer: look(field: field(y: 100)), after: nil)
        #expect(flow.slide(covered: 300) == 0, "already in sight")
        flow.finishLook(answer: look(field: field(y: 500)), after: nil)
        #expect(flow.slide(covered: 300) == 96, "540 and its margin, above 460")
        #expect(flow.slide(covered: 0) == 0)
        flow.finishLook(answer: look(field: field(y: 740)), after: nil)
        #expect(flow.slide(covered: 300) == 300, "never past what is covered")
        // A bank's frame names the field's place in the frame: where he pressed tells the truth.
        flow.press(x: 20, y: 600)
        flow.finishLook(answer: look(field: field(y: 10)), after: flow.actions.first)
        #expect(flow.slide(covered: 300) == 156)
    }

    @Test func nothingHeTappedBeforeTheConnectionDroppedIsSentAfterIt() throws {
        var flow = BrowserTurn.Flow()
        flow.finishLook(answer: look(), after: nil)
        flow.press(x: 1, y: 1)
        flow.press(x: 2, y: 2)
        flow.failLook(.unreachable, after: flow.actions.first)
        #expect(flow.actions.isEmpty && flow.said != nil && flow.view != nil && flow.isActive)
        flow.finishLook(answer: look(), after: nil)
        #expect(flow.said == nil)
    }

    @Test func theRoomStaysWithinWhatHisComputerTakes() {
        #expect(BrowserTurn.Viewport(width: 402.4, height: 690.5) == .init(width: 402, height: 691))
        #expect(BrowserTurn.Viewport(width: 100, height: 5000) == .init(width: 280, height: 1600))
    }
}
