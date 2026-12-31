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

    public struct Checkout: Decodable, Equatable, Sendable {
        public let seller: String
        public let address: String
        public let rowPath: String?
        public let path: String?
        public let document: Int?
        public let orderLine: String
        public let picture: String
        public let amounts: [String]
        public let button: String
        public let earlierTotal: String?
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
