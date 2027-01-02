import Foundation
import LifeWire
import MacLink
import Observation
import Wire

/// Transient body for one authenticated tap. Never an AnswerRequest.
public struct PurchaseApproval: Encodable, Sendable, CustomStringConvertible {
    let ref: String
    let cardVersion: String
    let parts: [ComputerScreen.CardPart]
    public var description: String { "PurchaseApproval" }

    public enum Outcome: String, Sendable {
        case paid, bankCheck, hand, unknown, refused, changed

        static func read(status: Int, data: Data, browser: String) -> Self {
            switch status {
            case 400, 403, 409: return .refused
            case 412: return .changed
            case 200:
                let result: Purchase.Result
                do { result = try JSONDecoder.wire.decode(Purchase.Result.self, from: data) } catch { return .unknown }
                switch result.outcome {
                case .paid: return .paid
                case .bankCheck: return .bankCheck
                case .hand: return result.attempt == browser ? .hand : .unknown
                case .unknown: return .unknown
                }
            default: return .unknown
            }
        }
    }
}

extension MCPClient {
    /// One Mac link exchange. Even a 401 must never replay the body.
    func purchase(_ approval: PurchaseApproval, browser: String, for target: PairingTarget) async throws
        -> PurchaseApproval.Outcome
    {
        let pairing = try await session.pairing(for: target)
        guard target.clientID != nil, let link = pairing.macLink else { return .refused }
        var request = URLRequest(url: pairing.origin.appending(path: "purchase"))
        request.macLink = link
        request.httpMethod = "POST"
        request.setValue("Bearer \(try await session.bearer(of: pairing))", forHTTPHeaderField: "authorization")
        request.setValue("application/json", forHTTPHeaderField: "content-type")
        request.httpBody = try JSONEncoder().encode(approval)
        let (data, response) = try await Self.whole(request, idle: .seconds(120))
        return .read(status: response.statusCode, data: data, browser: browser)
    }
}

/// Shared across open pages and rotations. Only a nonsecret attempt marker survives process death.
@preconcurrency @MainActor @Observable public final class PurchaseAttempts {
    public enum Step: Equatable { case ready, reading, paying, finished(PurchaseApproval.Outcome) }
    public static let shared = PurchaseAttempts()
    private var steps: [String: Step] = [:]
    private static let attemptsKey = "purchase.attempts"
    private let defaults: UserDefaults

    public init(defaults: UserDefaults = .standard) { self.defaults = defaults }

    public func step(_ key: String) -> Step {
        steps[key] ?? kept[key].flatMap(PurchaseApproval.Outcome.init).map(Step.finished) ?? .ready
    }

    private var kept: [String: String] {
        defaults.dictionary(forKey: Self.attemptsKey) as? [String: String] ?? [:]
    }

    private func keep(_ outcome: PurchaseApproval.Outcome, for key: String) {
        defaults.set(kept.merging([key: outcome.rawValue]) { $1 }, forKey: Self.attemptsKey)
    }

    public func pay(
        _ card: RequestForOwner, key: String, now: () -> Date, isCurrent: () -> Bool,
        read: () async -> PaymentCard?, post: (PurchaseApproval) async throws -> PurchaseApproval.Outcome
    ) async {
        guard step(key) == .ready, card.purchase != nil, let deadline = card.deadline,
            now() < deadline, isCurrent()
        else { return }
        steps[key] = .reading
        guard let payment = await read(), now() < deadline, isCurrent(), !Task.isCancelled else {
            steps[key] = .ready
            return
        }
        steps[key] = .paying
        keep(.unknown, for: key)
        let result: PurchaseApproval.Outcome
        do {
            result = try await post(.init(ref: card.ref, cardVersion: card.cardVersion, parts: payment.parts))
        } catch {
            result = .unknown
        }
        keep(result, for: key)
        steps[key] = .finished(result)
    }
}
