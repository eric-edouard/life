import Foundation
import Wire

extension TypedCard {
    /// The card a suggestion asks: its bubbles (his reading language beside, when translated), into its chat, seen up
    /// to the message it answers.
    public init(_ suggestion: QuickSuggestions.Suggestion, in chat: ChatRef, forMessage: MessageRef?) {
        let translations = suggestion.translations ?? []
        let bubbles = suggestion.bubbles.enumerated().map {
            ComposerBubble.Outgoing(text: $1, translation: translations.indices.contains($0) ? translations[$0] : nil)
        }
        self.init(
            chat: chat, bubbles: bubbles, composed: [], seenUpTo: forMessage, fromSuggestion: suggestion.id)
    }
}

/// Send from a quick suggestion's notification, the app in the background (`IncidentNotifier`'s `answerSuggestion`):
/// the suggestion read again in memory from the Life the notification was stamped with, refused unless its bubbles are
/// the ones shown, then asked as his typed card. The app answers the card it gives (`answer_decision` Send, never queued).
public enum SuggestionNotificationAnswer {
    public enum Asked: Sendable, Equatable {
        /// The typed card to answer Send on, and whom it goes to.
        case card(ref: String, to: String)
        /// Nothing asked, and why, in the notification's words.
        case refused(String)
    }

    public static func ask(
        pushId: String, kept: DraftReadyNotification.Kept?, life: String?, client: String?,
        pairedWith origin: URL, clientID: String?, api: any LifeAPI
    ) async -> Asked {
        guard let kept, let id = kept.suggestion,
            DecisionNotification.isOf(life: life, client: client, pairedWith: origin, clientID: clientID)
        else { return .refused(openIt) }
        let read: QuickSuggestions
        do {
            let text = try await api.readQuickSuggestions(pushId: pushId, at: origin, clientID: clientID)
            read = try JSONDecoder.wire.decode(QuickSuggestions.self, from: Data(text.utf8))
        } catch {
            return .refused(MCPError.of(error).reason)
        }
        guard read.state == .ready, let chat = read.chat, let suggestion = read.suggestion(id) else {
            return .refused(DraftReadyNotification.handled)
        }
        guard DraftReadyNotification.isUnchanged(suggestion.bubbles, kept: kept) else {
            return .refused(DraftReadyNotification.changed)
        }
        do {
            let text = try await api.requestTypedCard(
                TypedCard(suggestion, in: chat.ref, forMessage: read.forMessage), at: origin, clientID: clientID)
            let asked = try JSONDecoder.wire.decode(AskedCard.self, from: Data(text.utf8))
            return .card(ref: asked.ref, to: chat.name)
        } catch {
            return .refused(MCPError.of(error).reason)
        }
    }

    /// How the Send on the card `ask` gave ended, in the notification's words: a "wrote since" refusal as Life words
    /// it (his own reply from the real app included), else as a card's Send says it.
    public static func outcome(_ state: ActionState<ActionProof>, to name: String) -> (word: String, line: String) {
        if case .failed(let failure, _) = state, failure.wrote != nil {
            return (DraftDelivery.notSent.word, failure.reason)
        }
        return state.sendOutcome(to: name, title: "the chat with \(name)", channel: nil)
    }

    /// No suggestion kept, or kept from another pairing: nothing answers from here.
    static let openIt = "Open the chat to send it."

    /// `request_decision`'s answer to a typed card: its ref (the draft as stored, `shown`, is not read here).
    private struct AskedCard: Decodable { let ref: String }
}
