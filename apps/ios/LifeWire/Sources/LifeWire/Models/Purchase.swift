import Foundation
import Wire

/// One checkout read by the computer. Page words never supply the seller or an action.
public struct Purchase: Decodable, Equatable, Sendable {
    public let browser: String
    public let item: String
    public let quantity: String
    public let variant: String?
    public let total: String
    public let amount: Int
    public let currency: String
    public let checkout: Checkout

    public var earlierPrice: String? {
        checkout.earlierTotal == total ? nil : checkout.earlierTotal
    }

    /// Only the computer checks the DOM (document, path, rowPath), amounts and button.
    /// In particular, its document timestamp can include fractional milliseconds.
    public struct Checkout: Decodable, Equatable, Sendable {
        public let seller: String
        public let address: String
        public let orderLine: String
        public let picture: String
        public let earlierTotal: String?

        /// Open the shop itself, without replaying a checkout URL or passing its session to the browser.
        public var shopOrigin: URL? {
            guard var url = URLComponents(string: address), url.scheme?.lowercased() == "https",
                url.user == nil, url.password == nil, let host = url.host?.lowercased(), !host.isEmpty,
                host == seller || host == seller + "."
            else { return nil }
            url.path = ""
            url.query = nil
            url.fragment = nil
            return url.url
        }
    }

    public struct Result: Decodable, Equatable, Sendable {
        public enum Outcome: String, UnknownTolerant, Sendable { case paid, bankCheck, hand, unknown }
        public let outcome: Outcome
        public let at: Date?
        public let attempt: String?
    }
}

extension RequestForOwner {
    public var isPurchase: Bool {
        needs?.contains { $0.kind == .purchase } == true || options.contains { $0.pays == true }
    }

    public func includesPayment(in request: AnswerRequest) -> Bool {
        options.contains { $0.pays == true && request.options.contains($0.id) }
    }

    public var purchase: Purchase? {
        guard draft == nil, !isMultiSelect, (reviewFiles ?? []).isEmpty, needs?.count == 1,
            options.count(where: { $0.pays == true }) == 1,
            let order = needs?.first?.purchase, order.amount > 0,
            [order.item, order.quantity, order.total, order.checkout.seller].allSatisfy({ !$0.isEmpty })
        else { return nil }
        return order
    }
}
