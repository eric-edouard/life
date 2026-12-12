import Foundation

/// A payee's QR the phone draws (a `qr` need with its text): the card's hero, with what the bank app will show beside it.
public struct PayCode: Sendable, Equatable {
    /// The code's text, drawn as the code.
    public let payload: String
    /// Where the payee sent it, in Life's words.
    public let source: String
    /// The message holding it, as `fetch` opens it; nil when Life gave none.
    public let ref: String?
    /// What the code asks, else the card's amount ("4,800 THB"); nil when neither says.
    public let amount: String?
    /// The card's amount when the code asks another: his invoice's, to check before he pays.
    public let invoiceAmount: String?
    /// The name the bank app should show: the account's holder.
    public let payee: String?

    /// The amount as the card draws it: the figure large, its currency small ("4,500", "THB"): the currency is the
    /// last word; an amount of one word has none.
    public var figure: (number: String, currency: String?)? {
        guard let amount else { return nil }
        guard let space = amount.lastIndex(of: " ") else { return (amount, nil) }
        return (String(amount[..<space]), String(amount[amount.index(after: space)...]))
    }
}

/// The bank app a transfer card opens, by its account's `scheme` (`RequestForOwner.bankApp`).
public enum BankApp: String, CaseIterable, Sendable {
    case kplus, revolut

    /// Where his tap tries, in order: the app's own links (no public link fills a transfer, only-you catalogue, 20 Nov),
    /// then its App Store page, whose Open always reaches it.
    /// K PLUS: `kplus://` opens it clean (tried on his phone, 4 Dec 2026); its `kbank.kplus://` lands on an error.
    public var links: [URL] {
        let links =
            switch self {
            case .kplus: ["kplus://", "https://apps.apple.com/app/id361170631"]
            case .revolut: ["revolut://", "https://apps.apple.com/app/id932493382"]
            }
        return links.compactMap(URL.init(string:))
    }
}

extension RequestForOwner {
    private var accountIndex: Int? { needs?.firstIndex { $0.kind == .account } }
    private var invoiceIndex: Int? { needs?.firstIndex { $0.kind == .amount && $0.value != nil } }
    /// The QR the card draws: the first with its text.
    private var drawnQRIndex: Int? { needs?.firstIndex { $0.kind == .qr && $0.payload != nil && $0.source != nil } }
    private func need(at index: Int?) -> Need? { index.flatMap { needs?[$0] } }
    private var account: Need? { need(at: accountIndex) }
    private var invoice: Need? { need(at: invoiceIndex) }

    /// The bank app the card offers to open, by its account's `scheme`; nil when it names none it knows, and on a plan,
    /// whose start leads.
    public var bankApp: BankApp? {
        guard filled?.role != .start else { return nil }
        return switch account?.scheme {
        case .thAccount, .promptpay: .kplus
        case .iban, .swift: .revolut
        default: nil
        }
    }

    /// The payee's QR, when Life sent its text: the card draws it, with the amount and the name around it. A PromptPay
    /// code's own amount is shown as Life read it (`asks`); the card's amount shows when the code asks none, and beside
    /// it in `invoiceAmount` when the code asks another amount or currency (`asksOther`, decided on the server, which
    /// then doesn't watch for the payment).
    public var payCode: PayCode? {
        guard let qr = need(at: drawnQRIndex), let payload = qr.payload, let source = qr.source else { return nil }
        return PayCode(
            payload: payload, source: source, ref: qr.ref, amount: qr.asks ?? invoice?.line,
            invoiceAmount: qr.asksOther == true ? invoice?.line : nil, payee: account?.holder)
    }

    /// The rows under the question: every need's, less the one QR, account and amount the code's hero shows.
    public var shownNeedRows: [NeedRow] {
        let shown = payCode == nil ? [] : Set([drawnQRIndex, accountIndex, invoiceIndex].compactMap(\.self))
        return (needs ?? []).enumerated().filter { !shown.contains($0.offset) }.flatMap(\.element.rows)
    }

    /// An amount as Life words a card's (`amountWordsOf`, `memory/needs.ts`), for a read that sends a bare figure.
    static func amountWords(_ value: Double, currency: String) -> String {
        let cents = value.rounded() == value ? 0 : 2
        return value.formatted(.number.precision(.fractionLength(cents)).locale(Locale(identifier: "en_US")))
            + " \(currency)"
    }
}
