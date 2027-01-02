import Foundation
import Wire
import UserNotifications

/// A card's notification, written on the phone from the card Life sent (`read_pending_owner_requests`): Life's own words, clipped (a
/// draft never: what he sends is what he read), never words of the phone's. The push carried none (`host/owner-request-push.ts`): only the card's `pushId`.
public struct OwnerRequestNotification: Sendable, Equatable {
    public enum Search {
        case found(requestForOwner: RequestForOwner, card: String)
        case notFound
        case unreadableCard(String)
        case unreadable(String)
    }

    /// Outcome of resolving a notification's `pushId` against the current pairing.
    public enum Lookup: Sendable, Equatable {
        case found(RequestForOwner)
        case notFound
        /// The reply positively contained `pushId`, but this build could not decode its `RequestForOwner` payload.
        case unreadableCard(String)
        case unreachable
        case failed(String)
    }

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
    /// `whoCategory` for a card with no Later, about who someone is or a CAPTCHA (no Watch/collapsed actions), `sendCategory` for a card it can send from,
    /// else `category`.
    public let category: String
    /// A chat-draft card's draft-ready ids (its bubbles' digest): then the card itself is not kept (spec §8.1).
    public var draftReady: DraftReadyNotification.Kept?

    /// Only used while rendering. Never include the recipient in the kept metadata.
    private var draftRecipient: String?
    /// Whose picture it shows (`NotificationFace`): only used while rendering, never in the kept metadata either.
    public private(set) var face: Party?
    /// The sound its asker gave it: only used while rendering too.
    public private(set) var sound: String?
    /// The card's id and the `cardVersion` of what the notification shows: its Send names that version, so it never
    /// sends words he edited since (plan 2026-12-18-unified-draft, decision 5).
    public var ref: String = ""
    public var cardVersion: String = ""

    /// What the notification's `userInfo` keeps beside the pairing stamp: the card, or a chat-draft card's ids alone,
    /// with the card's id and the version shown.
    public var kept: [String: String] {
        let shown = [Self.refKey: ref, Self.cardVersionKey: cardVersion].filter { !$0.value.isEmpty }
        let what =
            draftReady.map { [DraftReadyNotification.keptKey: DraftReadyNotification.keptText($0)] } ?? [
                Self.userInfoKey: card
            ]
        return what.merging(shown) { a, _ in a }
    }

    /// Where `kept` keeps the card's id (to remove the notification once he edits that card on the phone).
    public static let refKey = "requestForOwnerRef"
    /// Where `kept` keeps the `cardVersion` the notification showed.
    public static let cardVersionKey = "requestForOwnerVersion"

    /// The `cardVersion` a notification showed; nil when its extension stored none (timed out, offline).
    public static func shownVersion(in userInfo: [AnyHashable: Any]) -> String? {
        (userInfo[cardVersionKey] as? String).flatMap { $0.isEmpty ? nil : $0 }
    }

    /// The card id a notification kept; nil for one that kept none.
    public static func shownRef(in userInfo: [AnyHashable: Any]) -> String? {
        (userInfo[refKey] as? String).flatMap { $0.isEmpty ? nil : $0 }
    }

    /// Whether two notifications are one card with the same words: a changed card is another to answer.
    public static func isSame(_ one: UNNotificationRequest, as other: UNNotificationRequest) -> Bool {
        one.identifier == other.identifier
            && shownVersion(in: one.content.userInfo) == shownVersion(in: other.content.userInfo)
    }

    /// His answer from a notification bound to what it showed: an acting answer (one naming a `cardVersion`) names the
    /// version the notification stored, never the one read again; nil (open the card to answer) when it stored none.
    /// Later and other answers that name no version go as they are.
    public static func bound(_ answer: AnswerRequest, shown userInfo: [AnyHashable: Any]) -> AnswerRequest? {
        guard answer.cardVersion != nil else { return answer }
        guard let shown = shownVersion(in: userInfo) else { return nil }
        var bound = answer
        bound.cardVersion = shown
        return bound
    }

    static let titleLimit = 40
    static let subtitleLimit = 40
    static let bodyLimit = 110

    /// The card `pushId` names in a `read_pending_owner_requests` reply, as its notification; nil when it is not open (or unreadable).
    public static func of(pushId: String, in reply: String) -> Self? {
        guard case .found(let requestForOwner, let card) = find(pushId: pushId, in: reply) else { return nil }
        return of(requestForOwner, card: card)
    }

    /// Distinguishes an authoritative absence (valid `requestsForOwner` array without `pushId`) from an unreadable reply
    /// or a positively matched card this build cannot decode.
    public static func find(pushId: String, in reply: String) -> Search {
        guard
            let read = try? JSONSerialization.jsonObject(with: Data(reply.utf8)) as? [String: Any],
            let requests = read["requestsForOwner"] as? [[String: Any]]
        else { return .unreadable("Couldn’t read Life’s reply.") }
        guard let matched = requests.first(where: { $0["pushId"] as? String == pushId }) else { return .notFound }
        do {
            let data = try JSONSerialization.data(withJSONObject: matched)
            let requestForOwner = try JSONDecoder.wire.decode(RequestForOwner.self, from: data)
            return .found(requestForOwner: requestForOwner, card: String(decoding: data, as: UTF8.self))
        } catch { return .unreadableCard("Couldn’t read this card.") }
    }

    static func of(_ requestForOwner: RequestForOwner, card: String) -> Self {
        var shown = written(requestForOwner, card: card)
        (shown.ref, shown.cardVersion) = (requestForOwner.ref, requestForOwner.cardVersion)
        shown.face = requestForOwner.concernedParty
        shown.sound = requestForOwner.sound
        return shown
    }

    private static func written(_ requestForOwner: RequestForOwner, card: String) -> Self {
        if requestForOwner.isPurchase {
            return Self(
                title: "Purchase", subtitle: "", body: "Answer on your iPhone.",
                thread: "life-requests-for-owner", card: "", category: "")
        }
        let category =
            !requestForOwner.takesLater
            ? whoCategory
            : requestForOwner.isBrokenSetup
                ? fixCategory
                : requestForOwner.isSignIn
                    ? signInCategory
                    : mainButton(requestForOwner)?.id == send ? sendCategory : Self.category
        let thread = requestForOwner.matter?.id ?? "life-requests-for-owner"
        if let draft = requestForOwner.draft,
            (requestForOwner.reviewFiles ?? []).isEmpty,
            case let words = DraftReadyNotification.words(of: draft), !words.isEmpty
        {
            return Self(
                title: DraftReadyNotification.title(to: draft.to),
                subtitle: draft.channel.map(NetworkName.name) ?? "",
                body: DraftReadyNotification.body(words),
                thread: thread, card: card, category: category,
                draftReady: .init(
                    digest: DraftReadyNotification.digest(of: words), isSendable: sendOption(requestForOwner) != nil),
                draftRecipient: draft.to)
        }
        if requestForOwner.isBrokenSetup {
            return Self(
                title: clipped(requestForOwner.title, to: titleLimit), subtitle: "",
                body: clipped(requestForOwner.question, to: bodyLimit),
                thread: thread, card: card, category: category)
        }
        let who = requestForOwner.agentName(runtime: nil) ?? "Life"
        let subtitle = [who, requestForOwner.matter?.name, requestForOwner.deadline.map { DeadlineWords.when($0) }]
            .compactMap(\.self)
            .joined(separator: " · ")
        return Self(
            title: clipped(requestForOwner.title, to: titleLimit),
            subtitle: clipped(subtitle, to: subtitleLimit),
            body: requestForOwner.draft.map(drafted) ?? clipped(requestForOwner.question, to: bodyLimit),
            thread: thread, card: card, category: category)
    }

    // MARK: Answering from the notification

    /// The category every card's push names (`ALERTS`, `apps/push-relay/apns-request.ts`).
    public static let category = "life.requestForOwner"
    /// A card it can send from: its category's actions, which the Watch shows, are Send and Later.
    public static let sendCategory = "life.requestForOwner.send"
    /// A card about who someone is: no Later or Reply… on the Watch or collapsed notification.
    public static let whoCategory = "life.requestForOwner.who"
    /// A sign-in card: Later alone on the Watch and a collapsed notification (no Reply…: it takes no words).
    public static let signInCategory = "life.requestForOwner.signin"
    /// Broken setup: Fix it alone, never Later, Done or Reply… (its line stays in the chat until it works).
    public static let fixCategory = "life.requestForOwner.fix"
    /// The action that opens the fix, as a tap on the notification does.
    public static let fix = "fix"
    /// The action that sends the card's draft.
    public static let send = "send"
    /// The action that answers in his own words, typed or dictated (a request's, `RequestForOwner.takesOwnWords`).
    public static let reply = "reply"
    /// The action that holds the card for later: Life picks until when.
    public static let later = "later"
    private static let optionPrefix = "option:"
    /// Where the service extension keeps the request in its notification's `userInfo`.
    public static let userInfoKey = "requestForOwner"
    /// Where it keeps the origin of the Life the request was read from.
    public static let lifeKey = "requestForOwnerLife"
    /// Where it keeps the nonsecret pairing identifier (`endpoint.clientID`) so two Mac Link Macs sharing a loopback
    /// origin remain distinguishable.
    public static let pairingKey = "requestForOwnerClient"
    /// Sentinel written to `pairingKey` when the service extension receives a push while the phone is unpaired, so a
    /// subsequent pairing to the same Mac never authorizes actions on that notification.
    public static let unpairedStamp = "unpaired"

    /// The request kept with its notification (`userInfo[userInfoKey]`, written by the service extension).
    public static func card(in userInfo: [AnyHashable: Any]) -> RequestForOwner? {
        (userInfo[userInfoKey] as? String).flatMap(decodeRequestForOwner)
    }

    /// The card a notification kept, if it is this push's and its stamp matches `paired`; nil otherwise, including an
    /// older notification that lacks `requestForOwnerClient` when `paired` holds one so the caller resolves `pushId` against
    /// the current Mac before using any card.
    public static func decodeRequestForOwner(
        _ card: String?, pushId: String, life: String?, client: String? = nil, pairedWith paired: PairingTarget?
    ) -> RequestForOwner? {
        guard let card, PairingStamp(life: life, client: client).matches(paired),
            let requestForOwner = decodeRequestForOwner(card), requestForOwner.pushId == pushId
        else { return nil }
        return requestForOwner
    }

    /// The card as kept (its JSON), if this build reads it.
    public static func decodeRequestForOwner(_ card: String) -> RequestForOwner? {
        try? JSONDecoder.wire.decode(RequestForOwner.self, from: Data(card.utf8))
    }

    /// Eligible non-put-off notification action pairs (`id`, `option`) in the card's display order: one source of truth
    /// for `mainButton` and `actions`.
    private static func eligibleActions(_ requestForOwner: RequestForOwner) -> [(
        id: String, option: RequestForOwner.Option
    )] {
        requestForOwner.optionsInOrder.compactMap { opt in
            guard !opt.isPutOff else { return nil }
            if isOneTap(opt, of: requestForOwner) { return ("\(optionPrefix)\(opt.id)", opt) }
            return isSend(opt, of: requestForOwner) ? (send, opt) : nil
        }
    }

    /// Needs nothing more than the tap, and acts on nothing outward.
    /// A tap that is his word a step is done waits for Undo in the app, a hand-over to an agent hands the goal only
    /// the card shows, a voice card needs its audio clips, a name card's Organization opens the create sheet, and
    /// `looks` actions are allowed only on explicit `.access` cards ("I'm at my Mac"): payment checks (whether
    /// delivered as `.payment` or `.tap`) stay in the app so stale notifications never confirm live bank matches.
    public static func isOneTap(_ option: RequestForOwner.Option, of requestForOwner: RequestForOwner) -> Bool {
        // A multi-select card's ticks need the app: only its plain no is one tap.
        (!requestForOwner.isMultiSelect || option.plainNo == true)
            && requestForOwner.group != .voice && option.takes == nil && option.outgoing != true && option.ends == nil
            // A sign-in's Sign in is its form in the app: only the site, signed in, answers it.
            && option.signsIn != true
            // With no calendar yet, the app opens the setting.
            && !requestForOwner.needsCalendar(option)
            // An admin command is approved in the app, with Face ID and the password.
            && option.runsAdmin != true && option.pays != true && !requestForOwner.isPurchase
            // A Face ID check runs in the app via LocalAuthentication: never a notification one-tap.
            && option.verifiesOwner != true
            // His computer's screen, its unlock and its encryption open in the app.
            && option.showsComputer != true && option.unlocksHost != true
            && !(requestForOwner.asker == "life" && option.id == "open_encryption")
            // Proof-bound approvals must inspect attached review files in the app first.
            && !requestForOwner.requiresProofReview(forOption: option.id)
            && (option.looks != true || requestForOwner.doneSeenBy == .access)
            && !requestForOwner.isHandOver(option) && !requestForOwner.createsOrganizationBySheet(option)
    }

    /// Sends the card's draft, shown whole above it; never on a card that asks who its recipient is (`confirm`),
    /// requires inspecting attached proof files, while its draft is being redone, or once someone's message stopped a send (`blockedBy`,
    /// shown in the app alone), nor a message with a time ahead: its button here can't say when it goes.
    private static func isSend(_ option: RequestForOwner.Option, of requestForOwner: RequestForOwner) -> Bool {
        !requestForOwner.isPurchase && option.outgoing == true && option.takes == nil && requestForOwner.draft != nil
            && requestForOwner.draft?.replacesMessage == nil
            && !requestForOwner.isRecipientGuessed
            && !requestForOwner.isRedoing && requestForOwner.blockedBy == nil
            && requestForOwner.sendAt == nil && requestForOwner.scheduledFor == nil
            && !requestForOwner.requiresProofReview(forOption: option.id)
    }

    private static func sendOption(_ requestForOwner: RequestForOwner) -> RequestForOwner.Option? {
        requestForOwner.options.first { isSend($0, of: requestForOwner) }
    }

    /// The send category's Send (the Watch shows it), for the phone or Watch unlocked; the expanded view builds its own
    /// from `buttons`.
    public static var sendAction: UNNotificationAction {
        UNNotificationAction(
            identifier: send, title: "Send", options: [.authenticationRequired],
            icon: UNNotificationActionIcon(systemImageName: "paperplane"))
    }

    /// Fix it: opens the app on the fix.
    public static var fixAction: UNNotificationAction {
        UNNotificationAction(identifier: fix, title: "Fix it", options: [.foreground])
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
        _ requestForOwner: RequestForOwner, among eligible: [(id: String, option: RequestForOwner.Option)]? = nil
    ) -> (id: String, option: RequestForOwner.Option)? {
        guard let targetId = requestForOwner.recommended ?? requestForOwner.filled?.id else { return nil }
        return (eligible ?? eligibleActions(requestForOwner)).first { $0.option.id == targetId }
    }

    /// Up to 4 smart actions for the expanded notification: the recommended/main option first, then other eligible
    /// one-tap options (in card order), then Reply… (when the card takes his own words, drafts included), then Later
    /// (`takesLater`) while there is room. What got no button is named (`onlyInLife`).
    public static func actions(_ requestForOwner: RequestForOwner) -> [UNNotificationAction] {
        if requestForOwner.isPurchase { return [] }
        if requestForOwner.isBrokenSetup { return [fixAction] }
        let maxActions = 4
        let later = requestForOwner.takesLater ? [laterAction] : []
        let trailing: [UNNotificationAction] = (requestForOwner.takesOwnWords ? [replyAction] : []) + later

        let eligible = eligibleActions(requestForOwner)
        let main = mainButton(requestForOwner, among: eligible)
        let ordered = (main.map { [$0] } ?? []) + eligible.filter { item in main.map { $0.id != item.id } ?? true }

        let picked = ordered.prefix(maxActions).map { id, opt in
            var opts: UNNotificationActionOptions = [.authenticationRequired]
            if opt.icon == .drop { opts.insert(.destructive) }
            let symbol = id == send ? "paperplane" : opt.icon?.symbol
            let icon = symbol.map { UNNotificationActionIcon(systemImageName: $0) }
            return UNNotificationAction(identifier: id, title: opt.label, options: opts, icon: icon)
        }
        return Array((picked + trailing).prefix(maxActions))
    }

    /// The line under an expanded card for what it can do only in Life: the options with no button, then his own words
    /// and Later when they have none. Nil when every one is a button.
    public static func onlyInLife(_ requestForOwner: RequestForOwner) -> String? {
        if requestForOwner.isBrokenSetup { return nil }
        if requestForOwner.isMultiSelect { return "Pick several in Life" }
        let buttons = Set(actions(requestForOwner).map(\.identifier))
        var names = requestForOwner.optionsInOrder.filter {
            // A put-off is Later, button or named; a card with none keeps its own name.
            (!$0.isPutOff || !requestForOwner.takesLater) && !buttons.contains("\(optionPrefix)\($0.id)")
                && !(buttons.contains(send) && isSend($0, of: requestForOwner))
        }.map(\.label)
        let needsWords = requestForOwner.takesOwnWords && !buttons.contains(reply)
        if needsWords { names.append("your own words") }
        if requestForOwner.takesLater && !buttons.contains(later) {
            names.append(needsWords ? "or later" : "later")
        }
        return names.isEmpty ? nil : "In Life: " + names.joined(separator: ", ")
    }

    /// The expanded notification's actions, from what its `userInfo` kept: a draft-ready one's (no Send when what it
    /// kept doesn't read), else the kept card's; nil when it kept neither (its card couldn't be read in time), so its
    /// category's own Reply… and Later stay.
    public static func expandedActions(userInfo: [AnyHashable: Any]) -> [UNNotificationAction]? {
        if DraftReadyNotification.isDraftReady(userInfo) {
            return DraftReadyNotification.actions(
                DraftReadyNotification.kept(in: userInfo) ?? .init(digest: "", isSendable: false))
        }
        return card(in: userInfo).map(actions)
    }

    /// The answer a tapped action gives: one of `buttons`, or his words through `reply`; nil when the card can't be
    /// answered that way from its notification.
    public static func answer(_ action: String, typed: String?, to requestForOwner: RequestForOwner) -> AnswerRequest? {
        guard !requestForOwner.isPurchase else { return nil }
        if action == reply {
            guard requestForOwner.takesOwnWords, let typed,
                !typed.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            else { return nil }
            return requestForOwner.answer(words: typed)
        }
        if action == later {
            return !requestForOwner.takesLater || requestForOwner.isBrokenSetup ? nil : .later(requestForOwner.ref)
        }
        if action == send { return sendOption(requestForOwner).flatMap(requestForOwner.answer) }
        guard let option = requestForOwner.options.first(where: { "\(optionPrefix)\($0.id)" == action }),
            isOneTap(option, of: requestForOwner)
        else { return nil }
        return requestForOwner.answer(option)
    }

    /// Every part of the draft, one per line, as Life's nightly report writes it (`draftWords`): on the Watch it is all
    /// he sees before Send.
    private static func drafted(_ draft: RequestForOwner.Draft) -> String {
        let to = "To \(draft.to)" + (draft.channel.map { " on \(NetworkName.name($0))" } ?? "")
        if draft.replacesMessage != nil, let original = draft.quoted {
            return "Edit · \(to)\nOriginal: \(original.text)\nReplacement: \(draft.text ?? "")"
        }
        let reacts = draft.reaction.map { "Reaction \($0)" }
        // Each bubble whole on its own line, the first after who it goes to: never clipped, never "To Mai" alone.
        let words = draft.bubbleWords.map { "\"\($0)\"" }
        var lines: [String] = [to + (words.first.map { ": \($0)" } ?? "")] + words.dropFirst()
        lines += (draft.files ?? []).map { "File \($0.name) (\($0.size.formatted(.byteCount(style: .file))))" }
        let quote: String? = draft.quoted.map {
            let text: String = $0.text.isEmpty ? ($0.file?.name ?? "") : $0.text
            return "\(reacts.map { "\($0) to" } ?? "Reply to") \($0.sender): \"\(text)\""
        }
        if let context = quote ?? reacts { lines.append(context) }
        let names: [String] = draft.mentions?.map(\.name) ?? []
        if !names.isEmpty { lines.append("Mentions " + names.joined(separator: ", ")) }
        if let from = draft.from { lines.append("From \(from)") }
        if let copies = draft.cc { lines.append("Cc \(copies)") }
        if let subject = draft.subject { lines.append("Subject \(subject)") }
        return lines.joined(separator: "\n")
    }

    /// Builds the app's registered `life://open?ref=<ref>&life=<origin>&client=<clientID>[&kind=<kind>]` deep link for
    /// a decoded `life:` ref. Requires both `life` and `client` so an older notification or another Mac Link pairing
    /// sharing the same loopback origin never routes its ref into a different paired Life.
    public static func deepLink(ref: String, life: String?, client: String?, kind: String? = nil) -> URL? {
        guard !ref.isEmpty, let life, !life.isEmpty, let client, !client.isEmpty else { return nil }
        var components = URLComponents()
        (components.scheme, components.host) = ("life", "open")
        var items = [("ref", ref), ("life", life), ("client", client)]
        if let kind, !kind.isEmpty { items.append(("kind", kind)) }
        components.queryItems = items.map(URLQueryItem.init(name:value:))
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

    /// Custom wording cannot displace the recipient from the start of a sendable preview.
    public func displayTitle(using wording: NotificationWording?) -> String {
        guard let draftRecipient, let wording else { return title }
        return DraftReadyNotification.title(wording.title(of: title), over: title, to: draftRecipient)
    }
}

/// Asks opened from notifications, retained independently until a whole thread read asked after their tap.
