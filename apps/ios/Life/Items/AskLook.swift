import LifeWire
import LifeUI
import SwiftUI

/// How one ask of Life's own is drawn, from what the wire already sends (the owner's lab picks, 26 Nov 2026): its
/// title, who it is about, which answers show and in what words, and its body. No agent word reaches him, and what
/// the server sends no data for (a link's key fact) is left out, never invented.
struct AskLook {
    let requestForOwner: RequestForOwner

    /// A yes/no question to him (a guessed person, a done step): its answers share one row. A voice card
    /// only while it offers its Yes: else its four answers would be squeezed into one row.
    var isYesNo: Bool {
        if requestForOwner.group == .voice { return requestForOwner.suggestedParty != nil }
        return [.samePerson, .contactsCard, .atOrganization, .ending].contains(requestForOwner.group)
    }

    /// The row's title: the question a card of Life's puts, as a person's own sentence; else Life's title as written.
    func title(fallback: String) -> String {
        switch requestForOwner.group {
        case .voice:
            if requestForOwner.suggestedParty != nil, let guess = requestForOwner.suggestedParty {
                return guess.isOwner ? "Is this you?" : "Is this \(guess.name)?"
            }
            return requestForOwner.question.isEmpty ? fallback : requestForOwner.question
        case .samePerson: return requestForOwner.question.isEmpty ? "Same person?" : requestForOwner.question
        case .guessedPerson: return requestForOwner.question.isEmpty ? fallback : requestForOwner.question
        case .contactsCard, .atOrganization:
            return requestForOwner.question.isEmpty ? fallback : requestForOwner.question
        default: return fallback.withoutRawDate
        }
    }

    /// Who the ask is about, when its answer is a person: the guess leads, but never on a voice card, whose question is
    /// who it is (a guessed face before his answer reads as settled). A draft shows who it goes to; a payment only the
    /// payee an account names (`RequestForOwner.namedPayee`), never a guess.
    var face: ItemFace? {
        if let network = requestForOwner.signInNetwork { return .network(network) }
        if requestForOwner.group == .guessedPerson {
            // Never a likely person: those are its matter's people, suggested instead of the guess.
            return requestForOwner.networkIdentity?.party.map { .party($0) }
        }
        if [.contactsCard, .atOrganization, .samePerson].contains(requestForOwner.group) {
            return requestForOwner.likelyPeople.first.map { .party($0) }
        }
        // A draft's chat as Life resolved it: who it goes to, never a guessed recipient.
        if requestForOwner.draft != nil {
            return requestForOwner.draftParty.map { .party($0) }
        }
        return forWhom.map { .party($0) }
    }

    /// Who an ask of his agents is for (the prototype's face): a payment's payee its account names, never a guess
    /// beside an amount; else the one person it is about, when he is not one of them.
    private var forWhom: Party? {
        if requestForOwner.isPayment { return requestForOwner.namedPayee }
        guard [.agentQuestion, .yourMove].contains(requestForOwner.group), requestForOwner.likelyPeople.count == 1
        else { return nil }
        return requestForOwner.likelyPeople.first { !$0.isOwner }
    }

    /// An answer in the words of the lab: plain, never "agent".
    func label(_ option: RequestForOwner.Option) -> String {
        option.label
    }

    /// Whether an answer shows as a bottom pill: put-offs live in the dedicated Later control, Drop / "No reply needed" /
    /// draft plain-no live in •••, and unbacked `not-yet` stays hidden until `askAgainAt` exists (SHARED-RULES §2, §11).
    func shows(_ option: RequestForOwner.Option) -> Bool {
        guard requestForOwner.showsInMainRow(option) else { return false }
        // Its Yes is Life's guess, drawn by the card; only "Someone else" stays beside it.
        if requestForOwner.group == .contactsCard, option.takes != .person { return false }
        return true
    }

    /// The answers drawn as bottom pills: no put-off, no ••• overflow action, and no person the card picks.
    var answers: [RequestForOwner.Option] {
        requestForOwner.options.filter { $0.takes != .person && shows($0) }
    }

    /// The answers that live in the card’s top-right ••• menu (SHARED-RULES §2); see `RequestForOwner.overflowMenuOptions`.
    var overflowAnswers: [RequestForOwner.Option] { requestForOwner.overflowMenuOptions }

    /// A contacts card's guess of who it is, drawn as its "Yes".
    var guess: Party? { requestForOwner.group == .contactsCard ? requestForOwner.likelyPeople.first : nil }

    /// The body between the title and the answers: the card's own (`RequestCard`), with the app's people, its links as
    /// cards, its places as the shared `PlaceAnswer`, and its bank app.
    func body(pick: @escaping (Party) -> Void) -> some View {
        RequestCard(requestForOwner: requestForOwner) {
            people(pick: pick)
        } link: { need in
            if case .open(let url, _)? = need.rows.first?.action {
                LinkCard(url: url, line: need.rows.first?.text)
            } else {
                NeedRows(rows: need.rows)
            }
        } place: { need in
            if let place = need.placeBlock {
                PlaceAnswer(
                    place: place,
                    googleMapsURL: need.httpsGoogleMapsURL,
                    appleMapsURL: need.httpsAppleMapsURL,
                    boltURL: need.httpsBoltURL
                )
            } else {
                NeedRows(rows: need.rows)
            }
        } bankApp: { app in
            BankAppCard(app: app)
        }
    }

    /// The words to read along, then whom the card is about: a voice's guesses and him, a guessed person's network
    /// identity, or the people an answer may name.
    @ViewBuilder private func people(pick: @escaping (Party) -> Void) -> some View {
        ForEach(Array(requestForOwner.clips.enumerated()), id: \.offset) { _, clip in ReadAlong(source: .init(clip)) }
        switch requestForOwner.group {
        case .voice:
            // The guesses (drawn by the card's Yes when it has one), and always him: "It's me".
            if requestForOwner.namingOption != nil {
                let guesses: [Party] =
                    isYesNo ? [] : Array(requestForOwner.likelyPeople.filter { !$0.isOwner }.prefix(6))
                PersonChips(people: guesses + [.owner], pick: pick)
            }
        case .guessedPerson:
            // Who it is, as their network shows them; the message the guess rests on is the card's words.
            if let identity = requestForOwner.networkIdentity { NetworkIdentityRow(identity: identity) }
        case .ending:
            EmptyView()
        default:
            // An answer that takes a person: the people it may be, as cards in the thread.
            if requestForOwner.options.contains(where: { $0.takes == .person }) {
                if !requestForOwner.question.isEmpty { Text(requestForOwner.question).font(.bodyBold) }
                PersonCards(people: Array(requestForOwner.likelyPeople.prefix(3)), pick: pick)
            }
        }
    }
}

/// The card's bank app (`RequestForOwner.bankApp`) as a link card: his tap tries its links in turn, the App Store page last.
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
