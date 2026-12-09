/// His one tap that sends or acts in a chat from the app (`send tap`): whether Face ID is asked first, once, per his
/// switch, and whether the answer may wait in the queue while Life is out of reach. Not the answer that follows.
public struct SendTap: Sendable, Equatable {
    /// His switch is on and the tap picks an option that sends: never Later, a plain no, a rating, an Undo or a change.
    public let asksFaceID: Bool
    /// False for a card with a chat draft: out of reach it is never kept to send later, unseen (D18).
    public let mayQueue: Bool

    public static func of(_ request: AnswerRequest, on decision: Decision?, asksFaceID: Bool) -> SendTap {
        let isOutgoing = request.options.contains { id in decision?.options.first { $0.id == id }?.outgoing == true }
        return SendTap(asksFaceID: asksFaceID && isOutgoing, mayQueue: mayQueue(on: decision))
    }

    /// Whether an answer to `decision` may be queued: never for a chat's draft (a mail's may).
    public static func mayQueue(on decision: Decision?) -> Bool { !(decision?.draft.map { !$0.isMail } ?? false) }
}
