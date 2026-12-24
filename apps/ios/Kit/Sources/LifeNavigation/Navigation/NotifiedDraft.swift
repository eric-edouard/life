import LifeWire
import Foundation

/// Where a draft-ready notification's tap lands once its read answers (spec §9.1, `DraftLanding`'s `Landing`): the
/// chat page when the card is a chat draft, a broken setup's fix, else the card itself.
public enum NotifiedDraft: Sendable, Equatable {
    case chat(ChatPageTarget, name: String)
    case fix(RequestForOwner)
    case card

    /// A card read by its push: its chat's page when it is a chat draft without bound review files (the page draws the
    /// draft and its options), else the card.
    public static func of(_ requestForOwner: RequestForOwner) -> Self {
        if requestForOwner.isBrokenSetup { return .fix(requestForOwner) }
        guard let draft = requestForOwner.draft, !draft.isMail,
            (requestForOwner.reviewFiles ?? []).isEmpty,
            let source = draft.channel,
            let key = requestForOwner.networkIdentity?.chat
        else { return .card }
        return .chat(.chat(ChatRef(source: source, key: key)), name: draft.to)
    }
}
