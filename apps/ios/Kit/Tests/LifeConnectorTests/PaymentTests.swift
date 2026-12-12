@testable import LifeWire
import Foundation
import Testing

private func card(_ needs: String, options: String = "[]", doneSeenBy: String = "payment") throws -> RequestForOwner {
    let json =
        #"{"ref":"dec_1","cardVersion":"0000000000000000","group":"agent question","title":"t","question":"q","asker":"a","options":"#
        + options
        + #","clips":[],"likelyPeople":[],"links":[],"doneSeenBy":""# + doneSeenBy + #"","needs":"# + needs + "}"
    return try JSONDecoder().decode(RequestForOwner.self, from: Data(json.utf8))
}

private let account =
    #"{"kind":"account","line":"Bank 012-3-45678-9, Reef Co.","bank":"Bank","number":"012-3-45678-9","holder":"Reef Co.","scheme":"th_account"}"#
private let amount = #"{"kind":"amount","line":"4,500 THB","value":4500,"currency":"THB"}"#
private let reference = #"{"kind":"text","line":"Reference: R-7","label":"Reference","text":"R-7","copy":true}"#
/// A code as Life sends it: `asks` its amount when Life read one (a PromptPay code), `asksOther` when that is not the card's.
private func qr(_ payload: String?, asks: String? = nil, other: Bool = false) -> String {
    #"{"kind":"qr","line":"QR code from their WhatsApp of Tue","source":"their WhatsApp of Tue""#
        + (payload.map { #","payload":""# + $0 + #"""# } ?? "") + (asks.map { #","asks":""# + $0 + #"""# } ?? "")
        + (other ? #","asksOther":true"# : "") + "}"
}

@Test func aCodeKeepsTheRefOfTheMessageHoldingIt() throws {
    let code = #"{"kind":"qr","line":"l","source":"s","ref":"msg:wa|1","payload":"p","asks":"10 THB"}"#
    #expect(try card("[\(account),\(code)]").payCode?.ref == "msg:wa|1")
}

@Test func aCodeWithItsTextIsTheHeroWithTheAmountAndTheNameTheBankShows() throws {
    let decision = try card("[\(account),\(amount),\(qr("p", asks: "4,500 THB")),\(reference)]")
    #expect(
        decision.payCode
            == PayCode(
                payload: "p", source: "their WhatsApp of Tue", ref: nil, amount: "4,500 THB", invoiceAmount: nil,
                payee: "Reef Co."))
    // The hero shows the account, the amount and the code: what is left is the reference.
    #expect(decision.shownNeedRows.map(\.text) == ["Reference: R-7"])
    #expect(decision.doneSeenBy == .payment)
}

@Test func aCodeAskingAnotherAmountShowsItsOwnAndTheInvoices() throws {
    let decision = try card("[\(account),\(amount),\(qr("p", asks: "4,800.50 THB", other: true))]")
    #expect(decision.payCode?.amount == "4,800.50 THB")
    #expect(decision.payCode?.invoiceAmount == "4,500 THB")
    let euros = #"{"kind":"amount","line":"120 €","value":120,"currency":"EUR"}"#
    let inEuros = try card("[\(account),\(euros),\(qr("p", asks: "4,500 THB", other: true))]")
    #expect(inEuros.payCode?.amount == "4,500 THB")
    #expect(inEuros.payCode?.invoiceAmount == "120 €")
}

/// qr-other-amount-not-watched: the server's own reading of a code (`ask_needs`, a code asking another amount than the
/// card's) is what the card draws, and Life's footer says it watches only on a card the server watches.
@Test func theServersReadingOfACodeIsWhatTheCardShows() throws {
    let decision = try card(wireText("life/ask_needs.json"))
    #expect(decision.payCode?.amount == "4,800.50 THB")
    #expect(decision.payCode?.invoiceAmount == "4,500 THB")
    let tap = try card("[\(account),\(amount),\(qr("p", asks: "4,800.50 THB", other: true))]", doneSeenBy: "tap")
    #expect(tap.needsFoot == nil)
    #expect(try card("[\(account),\(amount)]").needsFoot?.hasPrefix("I watch your bank") == true)
}

@Test func aCodeLifeReadNoAmountOfShowsTheCardsAmountOnly() throws {
    let decision = try card("[\(account),\(amount),\(qr("p"))]")
    #expect(decision.payCode?.amount == "4,500 THB")
    #expect(decision.payCode?.invoiceAmount == nil)
    #expect(try card("[\(account),\(qr("p", asks: "4,500 THB"))]").payCode?.amount == "4,500 THB")
}

@Test func twoIdenticalCodesKeepTheSecondAsItsLine() throws {
    let code = qr("p", asks: "4,500 THB")
    let decision = try card("[\(account),\(amount),\(code),\(code)]")
    #expect(decision.shownNeedRows == [NeedRow(glyph: .note, text: "QR code from their WhatsApp of Tue")])
}

@Test func aSecondCodeIsStillShownAsItsLine() throws {
    let decision = try card("[\(account),\(amount),\(qr("p", asks: "4,500 THB")),\(qr(nil))]")
    #expect(decision.shownNeedRows == [NeedRow(glyph: .note, text: "QR code from their WhatsApp of Tue")])
}

@Test func aCodeWithoutItsTextIsItsLineAmongTheRows() throws {
    let decision = try card("[\(account),\(amount),\(qr(nil))]")
    #expect(decision.payCode == nil)
    #expect(decision.shownNeedRows.last == NeedRow(glyph: .note, text: "QR code from their WhatsApp of Tue"))
}

@Test func theBankAppIsChosenByTheAccountsScheme() throws {
    #expect(try card("[\(account)]").bankApp == .kplus)
    let iban = account.replacingOccurrences(of: "th_account", with: "iban")
    #expect(try card("[\(iban)]").bankApp == .revolut)
    let other = account.replacingOccurrences(of: "th_account", with: "other")
    #expect(try card("[\(other)]").bankApp == nil)
    #expect(try card("[\(amount)]").bankApp == nil)
    #expect(BankApp.allCases.allSatisfy { $0.links.last?.host() == "apps.apple.com" })
}

@Test func aPlansStartLeadsOverItsBankApp() throws {
    let plan =
        #"[{"id":"no","label":"Not this plan","role":"decline"},{"id":"go","label":"Start the plan","role":"start"}]"#
    #expect(try card("[\(account)]", options: plan).bankApp == nil)
    #expect(try card("[\(account)]", options: #"[{"id":"paid","label":"Paid"}]"#).bankApp == .kplus)
}

@Test func theAmountSplitsIntoItsFigureAndItsCurrency() {
    func code(_ amount: String?) -> PayCode {
        PayCode(payload: "p", source: "s", ref: nil, amount: amount, invoiceAmount: nil, payee: nil)
    }
    #expect(code("4,500 THB").figure?.number == "4,500")
    #expect(code("4,500 THB").figure?.currency == "THB")
    #expect(code("120").figure?.currency == nil)
    #expect(code(nil).figure == nil)
}
