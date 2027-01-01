import Foundation
import LifeMessaging
import LifeWire
import LifeUI

// MARK: The three shapes a draft card comes in

extension DraftCard {
    /// A card as Life gives it, or one of a chat page's drafts: what the draft card needs of each.
    enum Card {
        case request(RequestForOwner)
        case page(
            LifeWire.ChatPage.DraftCard, chat: ChatPageChat, target: ChatPageTarget, active: ChatSends.ActiveDraftSend?)
        case writing(DraftReply.Writing, chat: ChatPageChat, target: ChatPageTarget, reply: DraftReply)

        var ref: String {
            switch self {
            case .request(let card): card.ref
            case .page(let draft, _, _, _): draft.requestForOwner
            case .writing(let writing, _, _, _): writing.id
            }
        }
        var cardVersion: String {
            switch self {
            case .request(let card): card.cardVersion
            case .page(let draft, _, _, _): draft.cardVersion
            case .writing: ""
            }
        }
        var draft: RequestForOwner.Draft? {
            switch self {
            case .request(let card): card.draft
            case .page(let draft, _, _, let active):
                // Sent from his edit: the words he sent, not the draft's.
                draft.draft.map { shown in
                    guard let active, active.words != shown.bubbleWords else { return shown }
                    return RequestForOwner.Draft(shown, inHisWords: active.words)
                }
            case .writing(let writing, let chat, _, _):
                RequestForOwner.Draft(to: chat.name, channel: writing.channel, words: [])
            }
        }
        var activeVisual: LifeBlock.Visual? {
            switch self {
            case .request(let card): card.activeVisual
            case .page, .writing: nil
            }
        }
        var options: [RequestForOwner.Option] {
            switch self {
            case .request(let card): card.options
            case .page(let draft, _, _, _): draft.options
            case .writing: []
            }
        }
        var matter: String? {
            switch self {
            case .request(let card): card.conversationMatter
            case .page(let draft, _, _, _): draft.matter
            case .writing: nil
            }
        }
        /// Life's return time for a one-tap Later; nil: no Later.
        var askAgainAt: Date? {
            switch self {
            case .request(let card): card.askAgainAt
            case .page(let draft, _, _, _): draft.askAgainAt
            case .writing: nil
            }
        }
        var isDebt: Bool {
            switch self {
            case .request(let card): card.isPayment
            case .page(let draft, _, _, _): draft.isPayment
            case .writing: false
            }
        }
        var laterUntil: Date? {
            switch self {
            case .request(let card): card.laterUntil
            case .page(let draft, _, _, _): draft.laterUntil
            case .writing: nil
            }
        }
        var sendAt: Date? {
            switch self {
            case .request(let card): card.sendAt
            case .page(let draft, _, _, _): draft.sendAt
            case .writing: nil
            }
        }
        var scheduledFor: Date? {
            switch self {
            case .request(let card): card.scheduledFor
            case .page(let draft, _, _, _): draft.scheduledFor
            case .writing: nil
            }
        }
        /// His last Send of it that did not go, as Life holds it.
        var notSent: RequestForOwner.NotSent? {
            switch self {
            case .request(let card): card.notSent
            case .page(let draft, _, _, _): draft.failedSend
            case .writing: nil
            }
        }
        var title: String {
            switch self {
            case .request(let card): card.head?.name ?? card.title
            case .page(_, let chat, _, _), .writing(_, let chat, _, _): chat.name
            }
        }
        var note: String? {
            switch self {
            case .request(let card): DraftView.note(of: card)
            case .page, .writing: nil
            }
        }
        var isHandEdited: Bool {
            switch self {
            case .request(let card): card.isHandEdited
            case .page(let draft, _, _, _): draft.handEditedAt != nil
            case .writing: false
            }
        }
        var recipient: DraftView.Recipient {
            switch self {
            case .request(let card): .of(card)
            case .page(let draft, let chat, _, _):
                .init(name: chat.name, network: NetworkName.name(draft.draft?.channel))
            case .writing(let writing, let chat, _, _):
                .init(name: chat.name, network: NetworkName.name(writing.channel))
            }
        }
        /// Life only guesses who it goes to: every page shows its "~ " (SHARED-RULES §1), the chat page by its wire's flag.
        var isGuessed: Bool {
            switch self {
            case .request(let card): card.isRecipientGuessed
            case .page(let draft, _, _, _): draft.isRecipientGuessed
            case .writing: false
            }
        }
        var canRevise: Bool {
            switch self {
            case .request(let card): card.canRevise
            case .page(let draft, _, _, _): draft.canRevise
            case .writing: false
            }
        }
        var quickEdits: [String] {
            switch self {
            case .request(let card): card.edits ?? []
            case .page(let draft, _, _, _): draft.edits
            case .writing: []
            }
        }
        var annotations: [PluginAnnotation] {
            switch self {
            case .page(let draft, _, _, _): draft.annotations
            case .request, .writing: []
            }
        }
        var canHandEdit: Bool { draft.map { !$0.bubbleWords.isEmpty && $0.reaction == nil } ?? false }
        func change(sent: String?) -> RequestForOwner.DraftChange? {
            switch self {
            case .request(let card): card.change(sent: sent)
            case .page(let draft, _, _, _): draft.change(sent: sent)
            case .writing: nil
            }
        }
        /// What Life is doing while it writes; nil once there is a draft.
        var step: String? {
            if case .writing(let writing, _, _, _) = self, writing.suggestions == nil { return writing.step }
            return nil
        }
        var suggestions: [LifeBlock.Question.Answer]? {
            if case .writing(let writing, _, _, _) = self { return writing.suggestions }
            return nil
        }
        /// The chat page's draft, whose words may still be to come in; nil once he sends it.
        var landed: LifeWire.ChatPage.DraftCard? {
            if case .page(let draft, _, _, nil) = self { return draft }
            return nil
        }
        /// Its chat in its network's app.
        var open: ChatOpen? {
            guard case .page(let draft, let chat, _, _) = self else { return nil }
            return chat.merged?.first { $0.ref.source == draft.draft?.channel }?.open ?? chat.open
        }
        var request: RequestForOwner? {
            if case .request(let card) = self { return card }
            return nil
        }
        var active: ChatSends.ActiveDraftSend? {
            if case .page(_, _, _, let active) = self { return active }
            return nil
        }
        var chatTarget: ChatPageTarget? {
            switch self {
            case .request(let card): card.chatPage
            case .page(_, _, let target, _), .writing(_, _, let target, _): target
            }
        }
        /// The draft as the chat page holds it, so a send from the card shows going on the chat page too.
        var pageDraft: LifeWire.ChatPage.DraftCard? {
            switch self {
            case .writing: nil
            case .page(let draft, _, _, _): draft
            case .request(let card):
                LifeWire.ChatPage.DraftCard(
                    requestForOwner: card.ref, cardVersion: card.cardVersion, draft: card.draft,
                    options: card.options, matter: card.conversationMatter, title: card.title,
                    handEditedAt: card.handEditedAt, askAgainAt: card.askAgainAt,
                    edits: card.edits ?? [], revision: card.revision,
                    isRevisable: card.draft != nil && !card.isLifesOwn,
                    isRecipientGuessed: card.isRecipientGuessed, failedSend: card.notSent, sendAt: card.sendAt,
                    scheduledFor: card.scheduledFor)
            }
        }
    }
}
