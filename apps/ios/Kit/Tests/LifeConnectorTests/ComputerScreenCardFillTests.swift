import Foundation
@testable import LifeTransport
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

@MainActor @Suite struct ComputerScreenCardFillTests {
    let fill = ComputerScreenCardFill()

    @Test func theCardGoesAsPartsAndNeverIntoALog() throws {
        let write = ComputerScreen.CardWrite(view: "v1", parts: try card().parts, isTapped: nil)
        let encoder = JSONEncoder()
        encoder.outputFormatting = .sortedKeys
        #expect(
            String(bytes: try encoder.encode(write), encoding: .utf8)
                == #"{"parts":[{"part":"number","value":"4242424242424242"},{"part":"expiry","value":"08\/29"},{"part":"code","value":"123"},{"part":"holder","value":"Sam Made-Up"}],"view":"v1"}"#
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
        var sent: [ComputerScreen.CardPart] = []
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

    /// The screen shows why, with Open Updates: nothing counts as filled, and only his tap fills again.
    @Test func anOlderComputerLeavesTheCardUnfilled() async throws {
        let made = try card()
        var asked = 0
        let older: ComputerScreenCardFill.Fill = { _, _ in
            asked += 1
            return .needsUpdate
        }
        #expect(await fill.fill({ made }, with: older) == nil)
        #expect(fill.step == .ready && asked == 1)
        #expect(await fill.fill({ made }, with: { _, _ in .filled([.number, .expiry]) }) == nil)
        #expect(await fill.put(.code, with: older) == nil)
        #expect(fill.step == .byHand && asked == 2)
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

    @Test func aScreenHeLeftKeepsNoCardAndSendsNone() async throws {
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
                Issue.record("sent to a screen he left")
                return .filled([])
            })
        #expect(words == nil && fill.step == .ready)
    }
}
