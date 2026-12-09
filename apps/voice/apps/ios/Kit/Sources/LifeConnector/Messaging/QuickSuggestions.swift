import Foundation
import Wire

/// A suggestion push's quick suggestions as Life holds them now (`read_quick_suggestions {pushId}`, `host/quick-suggestions.ts`):
/// `ready` with up to three, `none` with Life's why, or `gone` (answered, replaced, or the chat moved on). The phone
/// leaves `recent` unread: a draft-ready notification draws no strip.
public struct QuickSuggestions: Decodable, Sendable, Equatable {
    public enum State: String, UnknownTolerant, Sendable {
        case ready, none, gone
        case unknown
    }
    public struct Chat: Decodable, Sendable, Equatable {
        public let ref: ChatRef
        public let name: String
        public let source: String
    }
    public struct Suggestion: Decodable, Sendable, Equatable {
        /// `sug_…`: what his typed card names (`fromSuggestion`).
        public let id: String
        public let bubbles: [String]
        /// One per bubble, in his reading language, when the bubbles are in another; never sent.
        public let translations: [String]?
    }
    public let state: State
    public let chat: Chat?
    /// The newest message the suggestions answer (a `msg:` ref): his card's `seenUpTo`.
    public let forMessage: String?
    public let suggestions: [Suggestion]?
    public let why: String?

    /// `read_quick_suggestions`' answer, if this build reads it.
    public static func parsed(_ text: String) -> QuickSuggestions? {
        try? JSONDecoder.wire.decode(Self.self, from: Data(text.utf8))
    }

    /// The suggestion a notification kept (its id), as Life holds it now.
    public func suggestion(_ id: String?) -> Suggestion? { suggestions?.first { $0.id == id } }
}

/// His typed card (`request_decision`'s `typed` part, glossary "typed card"): a new message into one chat, from the
/// words he saw. One bubble goes as `text`, two to six as `bubbles`.
public struct TypedCard: Encodable, Sendable, Equatable {
    public struct Draft: Encodable, Sendable, Equatable {
        /// The chat's network (`ChatRef.source`).
        public let channel: String
        /// The chat's key (`ChatRef.key`).
        public let to: String
        public let text: String?
        public let translation: String?
        public let bubbles: [String]?
        public let translations: [String]?
    }
    public let draft: Draft
    public let seenUpTo: String?
    public let fromSuggestion: String?

    public init(chat: ChatRef, bubbles: [String], translations: [String]?, seenUpTo: String?, fromSuggestion: String?) {
        let one = bubbles.count == 1
        draft = Draft(
            channel: chat.source, to: chat.key, text: one ? bubbles[0] : nil, translation: one ? translations?.first : nil,
            bubbles: one ? nil : bubbles, translations: one ? nil : translations)
        (self.seenUpTo, self.fromSuggestion) = (seenUpTo, fromSuggestion)
    }

    /// The card a suggestion asks: its bubbles, into its chat, seen up to the message it answers.
    public init(_ suggestion: QuickSuggestions.Suggestion, in chat: ChatRef, forMessage: String?) {
        self.init(
            chat: chat, bubbles: suggestion.bubbles, translations: suggestion.translations, seenUpTo: forMessage,
            fromSuggestion: suggestion.id)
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
