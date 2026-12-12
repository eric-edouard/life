import Foundation
import Wire
import UserNotifications

/// A card's notification, written on the phone from the card Life sent (`read_pending_owner_requests`): Life's own words, clipped (a
/// draft never: what he sends is what he read), never words of the phone's. The push carried none (`host/owner-request-push.ts`): only the card's `pushId`.
public struct OwnerRequestNotification: Sendable, Equatable {
    /// The card's `title`.
    public let title: String
    /// Who asks, and the matter it belongs to.
    public let subtitle: String
    /// To whom and the draft's words, whole, or the card's `question`.
    public let body: String
    /// The notifications of one matter stack together; the rest in Life's thread.
    public let thread: String
    /// The card as Life sent it (JSON), kept with the notification for its expanded view and its answer.
    public let card: String
    /// `whoCategory` for an about-who card (no Watch/collapsed actions), `sendCategory` for a card it can send from,
    /// else `category`.
    public let category: String
    /// A chat-draft card's draft-ready ids (its bubbles' digest): then the card itself is not kept (spec §8.1).
    public var draftReady: DraftReadyNotification.Kept?

    /// What the notification's `userInfo` keeps beside the pairing stamp: the card, or a chat-draft card's ids alone.
    public var kept: [String: String] {
        draftReady.map { [DraftReadyNotification.keptKey: DraftReadyNotification.keptText($0)] } ?? [
            Self.userInfoKey: card
        ]
    }

    static let titleLimit = 40
    static let subtitleLimit = 40
    static let bodyLimit = 110

    /// The card `pushId` names in a `read_pending_owner_requests` reply, as its notification; nil when it is not open (or unreadable).
    public static func of(pushId: String, inbox: String) -> Self? {
        if case .found(let decision, let card) = find(pushId: pushId, in: inbox) {
            return of(decision, card: card)
        }
        return nil
    }

    public enum InboxLookup {
        case found(decision: RequestForOwner, card: String)
        case notFound
        case unreadableCard(String)
        case unreadable(String)
    }

    /// Distinguishes an authoritative absence (valid `decisions` array without `pushId`) from an unreadable inbox reply
    /// or a positively matched card this build cannot decode.
    public static func find(pushId: String, in inbox: String) -> InboxLookup {
        guard
            let read = try? JSONSerialization.jsonObject(with: Data(inbox.utf8)) as? [String: Any],
            let decisions = read["decisions"] as? [[String: Any]]
        else {
            return .unreadable("Couldn’t read Life’s reply.")
        }
        guard let matched = decisions.first(where: { $0["pushId"] as? String == pushId }) else {
            return .notFound
        }
        do {
            let data = try JSONSerialization.data(withJSONObject: matched)
            let decision = try JSONDecoder.wire.decode(RequestForOwner.self, from: data)
            return .found(decision: decision, card: String(decoding: data, as: UTF8.self))
        } catch {
            return .unreadableCard("Couldn’t read this card.")
        }
    }

    static func of(_ decision: RequestForOwner, card: String) -> Self {
        let category =
            decision.isAboutWho
            ? whoCategory
            : mainButton(decision)?.id == send ? sendCategory : Self.category
        let thread = decision.matter?.id ?? "life-decisions"
        if let draft = decision.draft, case let words = DraftReadyNotification.words(of: draft), !words.isEmpty {
            return Self(
                title: DraftReadyNotification.title(to: draft.to), subtitle: "",
                body: DraftReadyNotification.body(words),
                thread: thread, card: card, category: category,
                draftReady: .init(digest: DraftReadyNotification.digest(of: words)))
        }
        let who = decision.agentName(runtime: nil) ?? "Life"
        let subtitle = [who, decision.matter?.name, decision.deadline.map { DeadlineWords.when($0) }].compactMap(\.self)
            .joined(separator: " · ")
        return Self(
            title: clipped(decision.title, to: titleLimit),
            subtitle: clipped(subtitle, to: subtitleLimit),
            body: decision.draft.map(drafted) ?? clipped(decision.question, to: bodyLimit),
            thread: thread, card: card, category: category)
    }

    // MARK: Answering from the notification

    /// The category every card's push names (`ALERTS`, `apps/push-relay/apns-request.ts`).
    public static let category = "life.decision"
    /// A card it can send from: its category's actions, which the Watch shows, are Send and Later.
    public static let sendCategory = "life.decision.send"
    /// A card about who someone is: no Later or Reply… on the Watch or collapsed notification.
    public static let whoCategory = "life.decision.who"
    /// The action that sends the card's draft.
    public static let send = "send"
    /// The action that answers in his own words, typed or dictated (a decision's, `RequestForOwner.takesOwnWords`).
    public static let reply = "reply"
    /// The action that holds the card for later: Life picks until when.
    public static let later = "later"
    private static let optionPrefix = "option:"
    /// Ids of the pills the app adds beside a card's own options (Skip, a guess's Yes, a multi-select's Done): under
    /// `life.`, so an agent's option with the same plain id ("skip") is never taken for one of them.
    public enum Pill {
        public static let skip = "life.skip"
        public static let guess = "life.guess"
        public static let donePicks = "life.done-picks"
    }
    /// Where the service extension keeps the decision in its notification's `userInfo`.
    public static let userInfoKey = "decision"
    /// Where it keeps the origin of the Life the decision was read from.
    public static let lifeKey = "decisionLife"
    /// Where it keeps the nonsecret pairing identifier (`endpoint.clientID`) so two Mac Link Macs sharing a loopback
    /// origin remain distinguishable.
    public static let pairingKey = "decisionClient"
    /// Sentinel written to `pairingKey` when the service extension receives a push while the phone is unpaired, so a
    /// subsequent pairing to the same Mac never authorizes actions on that notification.
    public static let unpairedStamp = "unpaired"

    /// The decision kept with its notification (`userInfo[userInfoKey]`, written by the service extension).
    public static func card(in userInfo: [AnyHashable: Any]) -> RequestForOwner? {
        (userInfo[userInfoKey] as? String).flatMap(decision)
    }

    /// The card a notification kept, if it is this push's and its stamp matches `paired`; nil otherwise, including an
    /// older notification that lacks `decisionClient` when `paired` holds one so the caller resolves `pushId` against
    /// the current Mac before using any card.
    public static func decision(
        _ card: String?, pushId: String, life: String?, client: String? = nil, pairedWith paired: PairingTarget?
    ) -> RequestForOwner? {
        guard let card, PairingStamp(life: life, client: client).matches(paired),
            let decision = decision(card), decision.pushId == pushId
        else { return nil }
        return decision
    }

    /// Outcome of resolving a notification's `pushId` against the current pairing.
    public enum Lookup: Sendable, Equatable {
        case found(RequestForOwner)
        case notFound
        /// The inbox positively contained `pushId`, but this build could not decode its `RequestForOwner` payload.
        case unreadableCard(String)
        case unreachable
        case failed(String)
    }

    /// The card as kept (its JSON), if this build reads it.
    public static func decision(_ card: String) -> RequestForOwner? {
        try? JSONDecoder.wire.decode(RequestForOwner.self, from: Data(card.utf8))
    }

    /// Eligible non-put-off notification action pairs (`id`, `option`) in the card's display order: one source of truth
    /// for `mainButton` and `actions`.
    private static func eligibleActions(_ decision: RequestForOwner) -> [(id: String, option: RequestForOwner.Option)] {
        decision.optionsInOrder.compactMap { opt in
            guard !opt.isPutOff else { return nil }
            if isOneTap(opt, of: decision) {
                return ("\(optionPrefix)\(opt.id)", opt)
            }
            if isSend(opt, of: decision) {
                return (send, opt)
            }
            return nil
        }
    }

    /// Needs nothing more than the tap, and acts on nothing outward.
    /// A tap that is his word a step is done waits for Undo in the app, a hand-over to an agent hands the goal only
    /// the card shows, a voice card needs its audio clips, a name card's Organization opens the create sheet, and
    /// `looks` actions are allowed only on explicit `.access` cards ("I'm at my Mac"): payment checks (whether
    /// delivered as `.payment` or `.tap`) stay in the app so stale notifications never confirm live bank matches.
    public static func isOneTap(_ option: RequestForOwner.Option, of decision: RequestForOwner) -> Bool {
        // A multi-select card's ticks need the app: only its plain no is one tap.
        (!decision.isMultiSelect || option.plainNo == true)
            && decision.group != .voice && option.takes == nil && option.outgoing != true && option.ends == nil
            && (option.looks != true || decision.doneSeenBy == .access)
            && !decision.isHandOver(option) && !decision.createsOrganizationBySheet(option)
    }

    /// Sends the card's draft, shown whole above it; never on a card that asks who its recipient is (`confirm`) or
    /// while its draft is being redone.
    private static func isSend(_ option: RequestForOwner.Option, of decision: RequestForOwner) -> Bool {
        option.outgoing == true && option.takes == nil && decision.draft != nil && !decision.isRecipientGuessed
            && !decision.isRedoing
    }

    private static func sendOption(_ decision: RequestForOwner) -> RequestForOwner.Option? {
        decision.options.first { isSend($0, of: decision) }
    }

    /// The send category's Send (the Watch shows it), for the phone or Watch unlocked; the expanded view builds its own
    /// from `buttons`.
    public static var sendAction: UNNotificationAction {
        UNNotificationAction(
            identifier: send, title: "Send", options: [.authenticationRequired],
            icon: UNNotificationActionIcon(systemImageName: "paperplane"))
    }

    /// Later: the one word a button carries.
    public static var laterAction: UNNotificationAction {
        UNNotificationAction(
            identifier: later, title: "Later", options: [],
            icon: UNNotificationActionIcon(systemImageName: "clock"))
    }

    /// Reply…: his own words, typed or dictated. A category's button, so the Watch shows it.
    public static var replyAction: UNTextInputNotificationAction {
        UNTextInputNotificationAction(
            identifier: reply, title: "Reply…", options: [.authenticationRequired],
            icon: UNNotificationActionIcon(systemImageName: "text.bubble"),
            textInputButtonTitle: "Tell", textInputPlaceholder: "Your words")
    }

    /// Use the same main option as the open card. If it needs input, never promote a different action to its place.
    private static func mainButton(
        _ decision: RequestForOwner, among eligible: [(id: String, option: RequestForOwner.Option)]? = nil
    ) -> (id: String, option: RequestForOwner.Option)? {
        guard let targetId = decision.recommended ?? decision.filled?.id else { return nil }
        return (eligible ?? eligibleActions(decision)).first { $0.option.id == targetId }
    }

    /// Up to 4 smart actions for the expanded notification: the recommended/main option first, then other eligible
    /// one-tap options (in card order), then Reply… (when the card takes his own words, drafts included), then Later
    /// (never on a card about who someone is).
    public static func actions(_ decision: RequestForOwner) -> [UNNotificationAction] {
        let maxActions = 4
        // A card about who someone is has no Later: it waits until he says.
        let later = decision.isAboutWho ? [] : [laterAction]
        let trailing: [UNNotificationAction] = (decision.takesOwnWords ? [replyAction] : []) + later
        let optionSlots = max(0, maxActions - trailing.count)

        let eligible = eligibleActions(decision)
        let main = mainButton(decision, among: eligible)
        let ordered =
            (main.map { [$0] } ?? [])
            + eligible.filter { item in main.map { $0.id != item.id } ?? true }

        let picked = ordered.prefix(optionSlots).map { id, opt in
            var opts: UNNotificationActionOptions = [.authenticationRequired]
            if opt.icon == .drop { opts.insert(.destructive) }
            let symbol = id == send ? "paperplane" : opt.icon?.symbol
            let icon = symbol.map { UNNotificationActionIcon(systemImageName: $0) }
            return UNNotificationAction(identifier: id, title: opt.label, options: opts, icon: icon)
        }
        return picked + trailing
    }

    /// The answer a tapped action gives: one of `buttons`, or his words through `reply`; nil when the card can't be
    /// answered that way from its notification.
    public static func answer(_ action: String, typed: String?, to decision: RequestForOwner) -> AnswerRequest? {
        if action == reply {
            guard decision.takesOwnWords, let typed, !typed.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            else {
                return nil
            }
            return decision.answer(words: typed)
        }
        if action == later { return decision.isAboutWho ? nil : .later(decision.ref) }
        if action == send {
            return sendOption(decision).flatMap(decision.answer)
        }
        guard let option = decision.options.first(where: { "\(optionPrefix)\($0.id)" == action }),
            isOneTap(option, of: decision)
        else { return nil }
        return decision.answer(option)
    }

    /// Every part of the draft, one per line, as Life's nightly report writes it (`draftWords`): on the Watch it is all
    /// he sees before Send.
    private static func drafted(_ draft: RequestForOwner.Draft) -> String {
        let to = "To \(draft.to)" + (draft.channel.map { " on \(NetworkName.name($0))" } ?? "")
        let reacts = draft.reaction.map { "Reaction \($0)" }
        // Each bubble whole on its own line, the first after who it goes to: never clipped, never "To Mai" alone.
        let words = draft.bubbleWords.map { "\"\($0)\"" }
        let head: [String?] = [to + (words.first.map { ": \($0)" } ?? "")] + words.dropFirst().map(\.self)
        return
            (head
            + (draft.files ?? []).map { "File \($0.name) (\($0.size.formatted(.byteCount(style: .file))))" }
            + [
                draft.quoted.map {
                    "\(reacts.map { "\($0) to" } ?? "Reply to") \($0.sender): \"\($0.text.isEmpty ? ($0.file?.name ?? "") : $0.text)\""
                }
                    ?? reacts
            ]
            + [draft.mentions.flatMap { $0.isEmpty ? nil : "Mentions " + $0.map(\.name).joined(separator: ", ") }]
            + [draft.from.map { "From \($0)" }, draft.cc.map { "Cc \($0)" }, draft.subject.map { "Subject \($0)" }])
            .compactMap(\.self).joined(separator: "\n")
    }

    /// Builds the app's registered `life://open?ref=<ref>&life=<origin>&client=<clientID>[&kind=<kind>]` deep link for
    /// a decoded `life:` ref. Requires both `life` and `client` so an older notification or another Mac Link pairing
    /// sharing the same loopback origin never routes its ref into a different paired Life.
    public static func deepLink(ref: String, life: String?, client: String?, kind: String? = nil) -> URL? {
        guard !ref.isEmpty, let life, !life.isEmpty, let client, !client.isEmpty else { return nil }
        var components = URLComponents()
        components.scheme = "life"
        components.host = "open"
        var items = [
            URLQueryItem(name: "ref", value: ref),
            URLQueryItem(name: "life", value: life),
            URLQueryItem(name: "client", value: client),
        ]
        if let kind, !kind.isEmpty {
            items.append(URLQueryItem(name: "kind", value: kind))
        }
        components.queryItems = items
        return components.url
    }

    /// `text` on one line, cut at a word to at most `limit` characters with "…".
    static func clipped(_ text: String, to limit: Int) -> String {
        let line = text.split(whereSeparator: \.isNewline).joined(separator: " ")
        guard line.count > limit else { return line }
        let head = line.prefix(limit - 1)
        let cut = head.lastIndex(of: " ").map { head[..<$0] } ?? head
        return "\(cut.trimmingCharacters(in: .whitespaces))…"
    }
}

/// Asks opened from notifications, retained independently until a whole thread read asked after their tap.
