import LifeConnector
import SwiftUI

/// How one ask of Life's own is drawn, from what the wire already sends (the owner's lab picks, 26 Nov 2026): its
/// title, who it is about, which answers show and in what words, and its body. No agent word reaches him, and what
/// the server sends no data for (a link's key fact) is left out, never invented.
struct AskLook {
    let check: Decision

    private func has(_ id: String) -> Bool { check.options.contains { $0.id == id } }
    /// A yes/no question to him (a guessed person, a done step, a new matter): its answers share one row. A voice card
    /// only while it offers its Yes: else its four answers would be squeezed into one row.
    var isYesNo: Bool {
        if check.group == .voice { return has("is-them") }
        return [.samePerson, .contactsCard, .atOrganization, .ending, .newMatter].contains(check.group)
    }

    /// The row's title: the question a card of Life's puts, as a person's own sentence.
    func title(fallback: String) -> String {
        switch check.group {
        case .voice:
            if has("is-them"), let guess = check.suggestedParty {
                return guess.isOwner ? "Is this you?" : "Is this \(guess.name)?"
            }
            return check.question.isEmpty ? fallback : check.question
        case .samePerson: return "Same person?"
        case .guessedPerson: return check.question.isEmpty ? fallback : check.question
        case .contactsCard, .atOrganization:
            return check.question.isEmpty ? fallback : check.question
        case .newMatter:
            return fallback.components(separatedBy: ": ").dropFirst().joined(separator: ": ").nilIfEmpty ?? fallback
        default: return fallback.withoutRawDate
        }
    }

    /// Who the ask is about, when its answer is a person: the guess leads, but never on a voice card, whose question is
    /// who it is (a guessed face before his answer reads as settled). A draft shows who it goes to; a payment only the
    /// payee an account names (`Decision.namedPayee`), never a guess.
    var face: ItemFace? {
        if let network = check.signInNetwork { return .network(network) }
        if check.group == .guessedPerson {
            // Never a likely person: those are its matter's people, suggested instead of the guess.
            return check.networkIdentity?.party.map { .party($0) }
        }
        if [.contactsCard, .atOrganization, .samePerson].contains(check.group) {
            return check.likelyPeople.first.map { .party($0) }
        }
        // A draft's chat as Life resolved it: who it goes to, never a guessed recipient.
        if check.draft != nil {
            return check.isRecipientGuessed ? nil : check.networkIdentity?.party.map { .party($0) }
        }
        return forWhom.map { .party($0) }
    }

    private var isPayment: Bool { check.needs?.contains { [.amount, .account].contains($0.kind) } == true }
    /// Who an ask of his agents is for (the prototype's face): a payment's payee its account names, never a guess
    /// beside an amount; else the one person it is about, when he is not one of them.
    private var forWhom: Party? {
        if isPayment { return check.namedPayee }
        guard [.agentQuestion, .yourMove].contains(check.group), check.likelyPeople.count == 1 else { return nil }
        return check.likelyPeople.first { !$0.isOwner }
    }
    /// "For you and Nora": an ask about him and others shows its mark, and who it is for under its title.
    private var forHimAndOthers: String? {
        guard [.agentQuestion, .yourMove].contains(check.group), check.likelyPeople.contains(where: \.isOwner) else {
            return nil
        }
        let others = check.likelyPeople.filter { !$0.isOwner }.map { String($0.name.split(separator: " ").first ?? "") }
        return others.isEmpty ? nil : "For you and " + others.formatted(.list(type: .and))
    }

    /// Who the row is about, under its title (the prototype's `sub`): the person's own line ("Your landlord"), what a
    /// broken network means for him, his own step, else the chat or matter it comes through.
    var line: String? {
        if check.group == .samePerson { return check.question.nilIfEmpty }
        if [.contactsCard, .atOrganization].contains(check.group) { return check.likelyPeople.first?.line }
        if check.signInNetwork != nil {
            return check.ref.hasPrefix("fix:signed-out/") ? "Messages stop reaching Life" : "Not connected yet"
        }
        // A draft's network is its chat head's: the row names only who it goes to, a guessed one with a "~".
        if let draft = check.draft {
            let name = check.networkIdentity?.shownName ?? draft.to
            return check.isRecipientGuessed ? "~ " + name : name
        }
        // His own step, under its matter's name.
        if check.group == .yourMove, check.question != check.title, let step = check.question.nilIfEmpty { return step }
        // Who it is for, unless it goes into a chat, which names them.
        if check.networkIdentity == nil,
            let who = forHimAndOthers ?? forWhom.map({ isPayment ? $0.line ?? $0.name : $0.name })
        {
            return who
        }
        return check.rowWho()
    }

    /// An answer in the words of the lab: plain, never "agent".
    func label(_ option: Decision.Option) -> String {
        switch (check.group, option.id) {
        case (.voice, "is-them"): "Yes, that’s her"
        case (.newMatter, "start"): "Yes, start on it"
        case (.newMatter, "dismiss"): "No"
        case (.ending, "outdated"): "Yes, it’s done"
        case (.samePerson, "same-person"): "One"
        case (.samePerson, "not-this-person"): "Two"
        case (.contactsCard, "same-person"): "Someone else"
        default: option.label
        }
    }

    /// Whether an answer shows: a goal's edit stays with Start. "I've paid" always shows: Life also watches his bank,
    /// but his tap makes it look at once.
    func shows(_ option: Decision.Option) -> Bool {
        if check.group == .newMatter, option.id == "edit-goal" { return false }
        // One quiet answer to a card: Later. A second put-off ("Not now", "Not yet") is never drawn.
        if ["Not now", "Not yet"].contains(option.label) || option.id == "wait" { return false }
        // Its Yes is Life's guess, drawn by the card; only "Someone else" stays beside it.
        if check.group == .contactsCard, option.takes != .person { return false }
        return true
    }

    /// The answers drawn as pills: no put-off (Later is a pill of its own) and no person the card picks.
    var answers: [Decision.Option] {
        check.options.filter { $0.icon != .later && $0.id != "not-now" && $0.takes != .person && shows($0) }
    }

    /// A contacts card's guess of who it is, drawn as its "Yes".
    var guess: Party? { check.group == .contactsCard ? check.likelyPeople.first : nil }

    /// The body between the title and the answers.
    func body(pick: @escaping (Party) -> Void) -> some View { AskBody(check: check, look: self, pick: pick) }
}

/// What a card holds beyond its answers: the words to read along, then its own part by kind.
private struct AskBody: View {
    let check: Decision
    let look: AskLook
    var pick: (Party) -> Void = { _ in }

    private var specials: [Decision.Need] {
        (check.needs ?? []).filter { [.link, .event, .apify].contains($0.kind) }
    }

    var body: some View {
        // Nothing to show takes no room: an empty stack would still take its gap on the page.
        Group(subviews: parts) { parts in
            if !parts.isEmpty { VStack(alignment: .leading, spacing: Metrics.Spacing.m) { parts } }
        }
    }

    @ViewBuilder private var parts: some View {
        ForEach(Array(check.clips.enumerated()), id: \.offset) { _, clip in ReadAlong(clip: clip) }
        groupPart
        needsPart
        if check.isPlan == true, !check.planSteps.isEmpty { PlanSentence(steps: check.planSteps) }
    }

    @ViewBuilder private var groupPart: some View {
        switch check.group {
        case .voice:
            // The guesses (drawn by the card's Yes when it has one), and always him: "It's me".
            if check.options.contains(where: { $0.id == "this-is" }) {
                let guesses: [Party] = look.isYesNo ? [] : Array(check.likelyPeople.filter { !$0.isOwner }.prefix(6))
                PersonChips(people: guesses + [.owner], pick: pick)
            }
        case .guessedPerson:
            // Who it is, as their network shows them, then the message Life's guess rests on, translated when in
            // another language.
            if let identity = check.networkIdentity { NetworkIdentityRow(identity: identity) }
            if let said = check.said { SaidMessage(text: said.text, line: said.line().nilIfEmpty) }
        case .yourMove:
            // What raised his step: the words it rests on, who said them and when.
            if let said = check.said { SaidMessage(text: said.text, line: said.line().nilIfEmpty) }
        case .newMatter:
            if let goal = check.goal { AskSentence(markdown: goal) }
        case .ending:
            if let since = check.since {
                AskSentence(
                    markdown: "\(since.by.map { "\($0) wrote " } ?? "")“\(since.text)”"
                        + (check.said.map { ". Is **\($0.text)** done?" } ?? ""))
            }
        default:
            // An answer that takes a person: the people it may be, as cards in the thread.
            if check.options.contains(where: { $0.takes == .person }) {
                if !check.question.isEmpty { Text(check.question).font(.bodyBold) }
                PersonCards(people: Array(check.likelyPeople.prefix(3)), pick: pick)
            }
        }
    }

    @ViewBuilder private var needsPart: some View {
        if let code = check.payCode {
            PayCodeBox(code: code)
            let rows = check.shownNeedRows
            if !rows.isEmpty { NeedRows(rows: rows) }
        } else if let needs = check.needs, !needs.isEmpty {
            ForEach(Array(specials.enumerated()), id: \.offset) { _, need in special(need) }
            let rows = needs.filter { ![.link, .event, .apify].contains($0.kind) }.flatMap(\.rows)
            ForEach(Array(rows.filter { $0.glyph == .amount }.enumerated()), id: \.offset) { _, row in
                if case .copy(let figure, _)? = row.action {
                    AmountBox(text: row.text, copy: figure)
                } else {
                    AmountBox(text: row.text)
                }
            }
            let others = rows.filter { $0.glyph != .amount }
            if !others.isEmpty { NeedRows(rows: others) }
        }
        if let app = check.bankApp { BankAppCard(app: app) }
        if let foot { AskFoot(text: foot) }
    }

    @ViewBuilder private func special(_ need: Decision.Need) -> some View {
        switch need.kind {
        case .link:
            if case .open(let url, _)? = need.rows.first?.action {
                LinkCard(url: url, line: need.rows.first?.text)
            } else {
                NeedRows(rows: need.rows)
            }
        case .event: EventBox(rows: need.rows)
        case .apify: SpendLine(line: need.line)
        default: EmptyView()
        }
    }

    /// One muted line on what a tap leads to.
    private var foot: String? {
        if check.options.contains(where: { $0.adds == true }) {
            return "Add: it goes in your calendar with these reminders."
        }
        if check.options.contains(where: { $0.runs == true }) { return "I search once and stop at the limit." }
        if check.isPaymentLookedFor {
            if check.doneSeen?.state == .maybe, let line = check.doneSeen?.line { return line }
            return "I watch your bank and close this when the transfer shows."
        }
        return nil
    }
}

extension String {
    /// A title without the date as the server wrote it ("Parents' meeting, 2026-11-19 18:00"): the slot says when.
    var withoutRawDate: String {
        replacingOccurrences(of: #",?\s*\d{4}-\d{2}-\d{2}(\s+\d{2}:\d{2})?"#, with: "", options: .regularExpression)
    }
    var nilIfEmpty: String? { isEmpty ? nil : self }
}

/// The card's bank app (`Decision.bankApp`) as a link card: his tap tries its links in turn, the App Store page last.
private struct BankAppCard: View {
    let app: BankApp

    var body: some View {
        if let first = app.links.first {
            LinkCard(url: first, line: "Pay here, then come back")
                .environment(
                    \.openURL,
                    OpenURLAction { _ in
                        Self.open(app.links[...])
                        return .handled
                    })
        }
    }

    private static func open(_ links: ArraySlice<URL>) {
        guard let url = links.first else { return }
        UIApplication.shared.open(url) { opened in
            if !opened { open(links.dropFirst()) }
        }
    }
}
