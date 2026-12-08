import Foundation
import Testing

@testable import LifeConnector

/// A made-up EMV code asking `amount` (tag 54) in `currency` (tag 53), its merchant account PromptPay's unless `aid`
/// says another; its CRC left out: the phone never decisions it.
private func promptPay(_ amount: String, currency: String = "764", aid: String = "A000000677010111") -> String {
    "000201010212" + "2937" + "0016\(aid)" + "0113" + "0066812345678" + "5303\(currency)"
        + "54\(String(format: "%02d", amount.count))\(amount)" + "5802TH"
}

private func card(_ needs: String, options: String = "[]") throws -> Decision {
    let json =
        #"{"ref":"dec_1","group":"agent question","title":"t","question":"q","asker":"a","options":"# + options
        + #","clips":[],"likelyPeople":[],"links":[],"doneSeenBy":"payment","needs":"# + needs + "}"
    return try JSONDecoder().decode(Decision.self, from: Data(json.utf8))
}

private let account =
    #"{"kind":"account","line":"Bank 012-3-45678-9, Reef Co.","bank":"Bank","number":"012-3-45678-9","holder":"Reef Co.","scheme":"th_account"}"#
private let amount = #"{"kind":"amount","line":"4,500 THB","value":4500,"currency":"THB"}"#
private let reference = #"{"kind":"text","line":"Reference: R-7","label":"Reference","text":"R-7","copy":true}"#
private func qr(_ payload: String?) -> String {
    #"{"kind":"qr","line":"QR code from their WhatsApp of Tue","source":"their WhatsApp of Tue""#
        + (payload.map { #","payload":""# + $0 + #"""# } ?? "") + "}"
}

@Test func aCodeKeepsTheRefOfTheMessageHoldingIt() throws {
    let code = #"{"kind":"qr","line":"l","source":"s","ref":"msg:wa|1","payload":"\#(promptPay("10"))"}"#
    #expect(try card("[\(account),\(code)]").payCode?.ref == "msg:wa|1")
}

@Test func aCodeWithItsTextIsTheHeroWithTheAmountAndTheNameTheBankShows() throws {
    let decision = try card("[\(account),\(amount),\(qr(promptPay("4500.00"))),\(reference)]")
    #expect(
        decision.payCode
            == PayCode(
                payload: promptPay("4500.00"), source: "their WhatsApp of Tue", ref: nil, amount: "4,500 THB",
                invoiceAmount: nil, payee: "Reef Co."))
    // The hero shows the account, the amount and the code: what is left is the reference.
    #expect(decision.shownNeedRows.map(\.text) == ["Reference: R-7"])
    #expect(decision.doneSeenBy == .payment)
}

@Test func aCodeAskingAnotherAmountShowsItsOwnAndTheInvoices() throws {
    let decision = try card("[\(account),\(amount),\(qr(promptPay("4800.50")))]")
    #expect(decision.payCode?.amount == "4,800.50 THB")
    #expect(decision.payCode?.invoiceAmount == "4,500 THB")
    // Life looks for the card's amount, never the code's: it does not say it looks.
    #expect(!decision.isPaymentLookedFor)
    #expect(try card("[\(account),\(amount),\(qr(promptPay("4500.00")))]").isPaymentLookedFor)
}

@Test func aCodeInBahtBesideAnInvoiceInEurosShowsBoth() throws {
    let euros = #"{"kind":"amount","line":"120 €","value":4500,"currency":"EUR"}"#
    let decision = try card("[\(account),\(euros),\(qr(promptPay("4500.00")))]")
    #expect(decision.payCode?.amount == "4,500 THB")
    #expect(decision.payCode?.invoiceAmount == "120 €")
    #expect(!decision.isPaymentLookedFor)
}

@Test func aCodeWithNoInvoiceShowsItsOwnAmountAndLifeLooksForNothing() throws {
    let decision = try card("[\(account),\(qr(promptPay("4500.00")))]")
    #expect(decision.payCode?.amount == "4,500 THB")
    #expect(decision.payCode?.invoiceAmount == nil)
    #expect(!decision.isPaymentLookedFor)
}

@Test func aCodeThatIsNotPromptPaysShowsTheCardsAmountOnly() throws {
    let other = promptPay("4800.00", aid: "A000000999010111")
    let decision = try card("[\(account),\(amount),\(qr(other))]")
    #expect(decision.payCode?.amount == "4,500 THB")
    #expect(decision.payCode?.invoiceAmount == nil)
}

@Test func aMalformedCodeIsDrawnWithTheCardsAmountAndNeverStopsTheCard() throws {
    // A negative length, a partial field, a length past the end, a non-finite or empty amount, a currency of another.
    let malformed = [
        "00-1x", "000201" + "29", "0002010120ab", promptPay("nan"), promptPay("inf"), promptPay(""), promptPay("1e3"),
        promptPay("-4500"), promptPay("0.001"), promptPay("4500.005"), promptPay("4500.00", currency: "702"),
        promptPay("4500.00", aid: "A000000677010199"), "",
    ]
    for payload in malformed {
        #expect(Decision.promptPayBaht(payload) == nil, "\(payload)")
        let decision = try card("[\(account),\(amount),\(qr(payload.isEmpty ? "x" : payload))]")
        #expect(decision.payCode?.amount == "4,500 THB")
        #expect(decision.shownNeedRows.isEmpty)
    }
    #expect(Decision.promptPayBaht(promptPay("4500.00")) == 4500)
    #expect(Decision.emvFields("0002") == nil)
    #expect(Decision.emvFields("0103ab") == nil)
    #expect(Decision.emvFields("01020x") == ["01": "0x"])
}

@Test func aCodeIsLifesAmountOnlyWithinHalfACentAsTheWatcherSeesIt() throws {
    let cents = #"{"kind":"amount","line":"4,500.01 THB","value":4500.01,"currency":"THB"}"#
    #expect(try card("[\(account),\(cents),\(qr(promptPay("4500.01")))]").isPaymentLookedFor)
    #expect(try !card("[\(account),\(cents),\(qr(promptPay("4500.00")))]").isPaymentLookedFor)
    // A bill payment's code (tag 30) is PromptPay's too.
    let bill = promptPay("4500.00").replacingOccurrences(
        of: "2937" + "0016A000000677010111", with: "3037" + "0016A000000677010112")
    #expect(Decision.promptPayBaht(bill) == 4500)
}

@Test func twoIdenticalCodesKeepTheSecondAsItsLine() throws {
    let code = qr(promptPay("4500.00"))
    let decision = try card("[\(account),\(amount),\(code),\(code)]")
    #expect(decision.shownNeedRows == [NeedRow(glyph: .note, text: "QR code from their WhatsApp of Tue")])
}

@Test func aSecondCodeIsStillShownAsItsLine() throws {
    let decision = try card("[\(account),\(amount),\(qr(promptPay("4500.00"))),\(qr(nil))]")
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

@Test func theAmountSplitsIntoItsFigureAndItsCurrency() throws {
    func code(_ amount: String?) -> PayCode {
        PayCode(payload: "p", source: "s", ref: nil, amount: amount, invoiceAmount: nil, payee: nil)
    }
    #expect(code("4,500 THB").figure?.number == "4,500")
    #expect(code("4,500 THB").figure?.currency == "THB")
    #expect(code("120").figure?.currency == nil)
    #expect(code(nil).figure == nil)
}
