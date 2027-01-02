import Foundation
import LifeWire

/// Submitting the owner's answer to a pending request card.
public protocol OwnerRequestAnswerLifeAPI: Sendable {
    /// His answer, to the Life it was decided for (`target`) and no other.
    func answerRequestForOwner(
        _ answer: AnswerRequest, answerKey: String, for target: PairingTarget,
        onProgress: @escaping @Sendable (Data) -> Void
    ) async throws -> String
}
