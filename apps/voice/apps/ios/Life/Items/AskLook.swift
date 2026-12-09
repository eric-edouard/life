import LifeConnector
import LifeUI
import SwiftUI

/// How one ask of Life's own is drawn, from what the wire already sends (the owner's lab picks, 26 Nov 2026): its
/// title, who it is about, which answers show and in what words, and its body. No agent word reaches him, and what
/// the server sends no data for (a link's key fact) is left out, never invented.
struct AskLook {
    let decision: Decision

    private func has(_ id: String) -> Bool { decision.options.contains { $0.id == id } }
    /// A yes/no question to him (a guessed person, a done step, a new matter): its answers share one row. A voice card
    /// only while it offers its Yes: else its four answers would be squeezed into one row.
    var isYesNo: Bool {
        if decision.group == .voice { return has("is-them") }
        return [.samePerson, .contactsCard, .atOrganization, .ending, .newMatter].contains(decision.group)
    }

    /// The row's title: the question a card of Life's puts, as a person's own sentence.
    func title(fallback: String) -> String {
        switch decision.group {
        case .voice:
            if has("is-them"), let guess = decision.suggestedParty {
                return guess.isOwner ? "Is this you?" : "Is this \(guess.name)?"
            }
            return decision.question.isEmpty ? fallback : decision.question
        case .samePerson: return decision.question.isEmpty ? "Same person?" : decision.question
        case .guessedPerson: return decision.question.isEmpty ? fallback : decision.question
        case .contactsCard, .atOrganization:
            return decision.question.isEmpty ? fallback : decision.question
        case .newMatter:
            return fallback.components(separatedBy: ": ").dropFirst().joined(separator: ": ").nilIfEmpty ?? fallback
        default: return fallback.withoutRawDate
        }
    }

    /// Who the ask is about, when its answer is a person: the guess leads, but never on a voice card, whose question is
    /// who it is (a guessed face before his answer reads as settled). A draft shows who it goes to; a payment only the
    /// payee an account names (`Decision.namedPayee`), never a guess.
    var face: ItemFace? {
        if let network = decision.signInNetwork { return .network(network) }
        if decision.group == .guessedPerson {
            // Never a likely person: those are its matter's people, suggested instead of the guess.
            return decision.networkIdentity?.party.map { .party($0) }
        }
        if [.contactsCard, .atOrganization, .samePerson].contains(decision.group) {
            return decision.likelyPeople.first.map { .party($0) }
        }
        // A draft's chat as Life resolved it: who it goes to, never a guessed recipient.
        if decision.draft != nil {
            return decision.isRecipientGuessed ? nil : decision.networkIdentity?.party.map { .party($0) }
        }
        return forWhom.map { .party($0) }
    }

    private var isPayment: Bool { decision.needs?.contains { [.amount, .account].contains($0.kind) } == true }
    /// Who an ask of his agents is for (the prototype's face): a payment's payee its account names, never a guess
    /// beside an amount; else the one person it is about, when he is not one of them.
    private var forWhom: Party? {
        if isPayment { return decision.namedPayee }
        guard [.agentQuestion, .yourMove].contains(decision.group), decision.likelyPeople.count == 1 else { return nil }
        return decision.likelyPeople.first { !$0.isOwner }
    }
    /// "For you and Nora": an ask about him and others shows its mark, and who it is for under its title.
    private var forHimAndOthers: String? {
        guard [.agentQuestion, .yourMove].contains(decision.group), decision.likelyPeople.contains(where: \.isOwner)
        else {
            return nil
        }
        let others = decision.likelyPeople.filter { !$0.isOwner }.map {
            String($0.name.split(separator: " ").first ?? "")
        }
        return others.isEmpty ? nil : "For you and " + others.formatted(.list(type: .and))
    }

    /// Who the row is about, under its title (the prototype's `sub`): the person's own line ("Your landlord"), what a
    /// broken network means for him, his own step, else the chat or matter it comes through.
    var line: String? {
        if decision.group == .samePerson { return decision.question.nilIfEmpty }
        if [.contactsCard, .atOrganization].contains(decision.group) { return decision.likelyPeople.first?.line }
        if decision.signInNetwork != nil {
            return decision.ref.hasPrefix("fix:signed-out/") ? "Messages stop reaching Life" : "Not connected yet"
        }
        // A draft's network is its chat head's: the row names only who it goes to, a guessed one with a "~".
        if let draft = decision.draft {
            let name = decision.networkIdentity?.shownName ?? draft.to
            return decision.isRecipientGuessed ? "~ " + name : name
        }
        // His own step, under its matter's name.
        if decision.group == .yourMove, decision.question != decision.title, let step = decision.question.nilIfEmpty {
            return step
        }
        // Who it is for, unless it goes into a chat, which names them.
        if decision.networkIdentity == nil,
            let who = forHimAndOthers ?? forWhom.map({ isPayment ? $0.line ?? $0.name : $0.name })
        {
            return who
        }
        return decision.rowWho()
    }

    /// An answer in the words of the lab: plain, never "agent".
    func label(_ option: Decision.Option) -> String {
        switch (decision.group, option.id) {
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
        if decision.group == .newMatter, option.id == "edit-goal" { return false }
        // One quiet answer to a card: Later. A second put-off ("Not now", "Not yet", "Later") is never drawn.
        if option.isPutOff { return false }
        // Its Yes is Life's guess, drawn by the card; only "Someone else" stays beside it.
        if decision.group == .contactsCard, option.takes != .person { return false }
        return true
    }

    /// The answers drawn as pills: no put-off (Later is a pill of its own) and no person the card picks.
    var answers: [Decision.Option] {
        decision.options.filter { $0.takes != .person && shows($0) }
    }

    /// A contacts card's guess of who it is, drawn as its "Yes".
    var guess: Party? { decision.group == .contactsCard ? decision.likelyPeople.first : nil }

    /// The body between the title and the answers.
    func body(pick: @escaping (Party) -> Void) -> some View { AskBody(decision: decision, look: self, pick: pick) }
}

/// What a card holds beyond its answers: the words to read along, then its own part by kind.
private struct AskBody: View {
    let decision: Decision
    let look: AskLook
    var pick: (Party) -> Void = { _ in }

    var body: some View {
        // Nothing to show takes no room: an empty stack would still take its gap on the page.
        Group(subviews: parts) { parts in
            if !parts.isEmpty { VStack(alignment: .leading, spacing: Metrics.Spacing.m) { parts } }
        }
    }

    @ViewBuilder private var parts: some View {
        ForEach(Array(decision.clips.enumerated()), id: \.offset) { _, clip in ReadAlong(source: .init(clip)) }
        groupPart
        needsPart
        if decision.isPlan == true, !decision.planSteps.isEmpty { PlanSentence(steps: decision.planSteps) }
    }

    @ViewBuilder private var groupPart: some View {
        switch decision.group {
        case .voice:
            // The guesses (drawn by the card's Yes when it has one), and always him: "It's me".
            if decision.options.contains(where: { $0.id == "this-is" }) {
                let guesses: [Party] = look.isYesNo ? [] : Array(decision.likelyPeople.filter { !$0.isOwner }.prefix(6))
                PersonChips(people: guesses + [.owner], pick: pick)
            }
        case .guessedPerson:
            // Who it is, as their network shows them, then the message Life's guess rests on, translated when in
            // another language.
            if let identity = decision.networkIdentity { NetworkIdentityRow(identity: identity) }
            if let said = decision.said { SaidMessage(text: said.text, line: said.line().nilIfEmpty) }
        case .newMatter:
            if let goal = decision.goal?.trimmingCharacters(in: .whitespacesAndNewlines), !goal.isEmpty {
                MarkdownView(text: goal, paragraph: .body15, tone: Palette.fg)
            }
        case .ending:
            if let since = decision.since {
                AskSentence(
                    markdown: "\(since.by.map { "\($0) wrote " } ?? "")“\(since.text)”"
                        + (decision.said.map { ". Is **\($0.text)** done?" } ?? ""))
            }
        default:
            // An answer that takes a person: the people it may be, as cards in the thread.
            if decision.options.contains(where: { $0.takes == .person }) {
                if !decision.question.isEmpty { Text(decision.question).font(.bodyBold) }
                PersonCards(people: Array(decision.likelyPeople.prefix(3)), pick: pick)
            }
        }
    }

    @ViewBuilder private var needsPart: some View {
        CardNeedsView(decision: decision) { need in
            if case .open(let url, _)? = need.rows.first?.action {
                LinkCard(url: url, line: need.rows.first?.text)
            } else {
                NeedRows(rows: need.rows)
            }
        }
        if let app = decision.bankApp { BankAppCard(app: app) }
        if let foot = decision.needsFoot { AskFoot(text: foot) }
    }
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
