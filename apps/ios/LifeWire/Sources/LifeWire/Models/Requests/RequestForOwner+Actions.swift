import Foundation
import Wire

extension RequestForOwner {
    /// The agent that asks, in his words: its program's label (`AgentChoice.label`), else the asker's own name; nil when
    /// Life asks itself.
    public func agentName(runtime: String?) -> String? {
        if let runtime { return runtime }
        return asker.caseInsensitiveCompare("life") == .orderedSame ? nil : asker
    }

    /// Life asks it itself, or he asked it through his own app: no agent hears his words on it.
    public var isLifesOwn: Bool {
        agent == nil && ["life", "owner"].contains { asker.caseInsensitiveCompare($0) == .orderedSame }
    }

    /// Whether the card offers "Something else" as its last quiet answer: only on an agent's question with no draft,
    /// never on Life's own, sign-in, administrator, CAPTCHA, or Face ID / unlock cards.
    public var takesSomethingElse: Bool {
        group == .agentQuestion
            && draft == nil
            && !isLifesOwn
            && !isSignIn
            && !isAdminRun && !isPurchase
            && captchaSite == nil
            && !options.contains { $0.verifiesOwner == true || $0.unlocksHost == true }
    }

    /// Whether he can write its draft's words himself (`answer_request_for_owner` `edit`): any draft with words, its files and
    /// reply kept; never a reaction, which has none.
    public var canHandEdit: Bool { draft.map { !$0.bubbleWords.isEmpty && $0.reaction == nil } ?? false }

    /// The card's active visual, suppressed once the owner hand-edits the draft so a stale visual is never shown.
    public var activeVisual: LifeBlock.Visual? { isHandEdited ? nil : visual }

    /// Whether any option on this card closes its entire matter (`ends: "matter"`), requiring native evidence to remain visible.
    public var hasMatterEndingOption: Bool { options.contains { $0.ends == .matter } }

    /// Whether picking `optionId` requires inspecting attached review files first, read from the server's
    /// `requiresProofReview` option mark. Fails closed (`true`) when a card has `reviewFiles` and the option carries no
    /// mark (older computer).
    public func requiresProofReview(forOption optionId: String) -> Bool {
        guard let reviewFiles, !reviewFiles.isEmpty else { return false }
        guard let option = options.first(where: { $0.id == optionId }) else { return false }
        return option.requiresProofReview ?? true
    }

    /// Why picking `optionId` is blocked because a required review file is unavailable or failed to load; nil when
    /// allowed (ordinary file-free choices, declines/drops/put-offs, or options whose bound proof files are intact).
    public func unavailableProofReason(forOption optionId: String, failedFileIDs: Set<String> = []) -> String? {
        guard requiresProofReview(forOption: optionId), let reviewFiles else { return nil }
        let broken = reviewFiles.first { file in
            let applies = file.optionId == nil || file.optionId == optionId
            return applies && (!file.isAvailable || failedFileIDs.contains(file.id))
        }
        guard let broken else { return nil }
        return "Proof unavailable: \(broken.name). Retry loading it or ask for a revised file."
    }

    /// First unavailable proof reason across `optionIds` (e.g. multi-select picks submitted together); nil when all are allowed.
    public func unavailableProofReason<S: Sequence<String>>(
        forOptions optionIds: S, failedFileIDs: Set<String> = []
    ) -> String? {
        for optionId in optionIds {
            if let reason = unavailableProofReason(forOption: optionId, failedFileIDs: failedFileIDs) {
                return reason
            }
        }
        return nil
    }

    /// The matter whose conversation his words on it go to: an agent's card on a matter (its worker hears them); nil on
    /// Life's own question, which Ask Life answers.
    public var conversationMatter: String? { isLifesOwn ? nil : matterID }

    /// The words of what opens his own words on it: "Tell the agent…", or "Ask Life…" on Life's own question.
    public var ownWordsTitle: String { isLifesOwn ? "Ask Life…" : "Tell the agent…" }

    /// The person Life suggests for this card (`subject` when it matches a party in `likelyPeople` or `voiceGuesses`,
    /// falling back to `likelyPeople.first` for cards whose subject is not a person ref). A voice suggests only its
    /// `subject`: its likely people with no subject are people it may be, not Life's guess.
    public var suggestedParty: Party? {
        if let subject {
            if let match = likelyPeople.first(where: { $0.ref == subject }) { return match }
            if let match = voiceGuesses?.first(where: { $0.person.ref == subject })?.person { return match }
        }
        return group == .voice ? nil : likelyPeople.first
    }

    /// A card that asks who someone is: no Later, only Skip to the next, so it waits until he says (his ask of 7 Dec 2026).
    public var isAboutWho: Bool {
        switch group {
        case .guessedPerson, .name, .voice, .contactsCard, .samePerson, .atOrganization: true
        case .ending, .yourMove, .agentQuestion, .fix, .unknown: false
        }
    }

    /// The words of the link that opens its context: the code's, by what it asks, never the agent's (the context
    /// sheet's table, decision 81); nil with no context, so a card with none has no link.
    public var contextLinkTitle: String? {
        guard plugin == nil, context?.wordsOrNil != nil else { return nil }
        if draft != nil { return "Why this reply?" }
        switch group {
        case .ending: return "Why done?"
        case .yourMove: return "What Life saw"
        case .guessedPerson, .name, .voice, .contactsCard, .samePerson, .atOrganization:
            let name = networkIdentity?.shownName ?? askedName ?? contactsCard?.name ?? suggestedParty?.name
            return name.map { "Why \($0)?" } ?? "Why this person?"
        case .agentQuestion, .fix, .unknown: return "Why it asks"
        }
    }

    /// The options in the order the answers draw them: a plan's start first (its asker may send decline first), the
    /// rest as sent.
    public var optionsInOrder: [Option] {
        group == .yourMove ? options : options.filter { $0.role == .start } + options.filter { $0.role != .start }
    }

    /// The option the card fills (the first in order): the one answer it asks for, the others sit quieter.
    public var filled: Option? { optionsInOrder.first }

    /// The option he picks by naming someone (`takes` a person, or a person or a name), when the card has one.
    public var namingOption: Option? { options.first { $0.takes == .person || $0.takes == .personOrName } }

    /// Whether the card's own answer is the naming one: then its candidates are drawn as people.
    public var isNamingFilled: Bool { namingOption != nil && filled?.id == namingOption?.id }

    /// His answer by one tap on `option`: nil when that option needs more than the tap (a person, a name or his words).
    /// A your move card's "Hand over" hands over the goal it shows, as the agent's goal.
    /// An event with no calendar to go in can't be added yet.
    public func answer(_ option: Option) -> AnswerRequest? {
        guard option.pays != true, option.takes == nil, !needsCalendar(option),
            !options.contains(where: { $0.id == option.id && $0.pays == true })
        else { return nil }
        let goal = isHandOver(option) ? self.goal : nil
        let isLater = option.role == .later || option.role == .putOff
        return AnswerRequest(
            ref: ref, options: [option.id], note: goal, cardVersion: isLater ? nil : cardVersion)
    }

    /// No calendar is set for the card's event: only Life's typed word for it, never the event's line.
    public var isMissingCalendar: Bool {
        needs?.contains { $0.kind == .event && $0.missingCalendar == true } ?? false
    }

    /// The card's event has a calendar to go in.
    public var hasCalendar: Bool { !isMissingCalendar && needs?.contains { $0.kind == .event } == true }

    /// Whether `option` adds an event that has no calendar yet: its button chooses one, and answers nothing.
    public func needsCalendar(_ option: Option) -> Bool { option.adds == true && isMissingCalendar }

    /// Whether `option` starts an agent on the card's matter: a your move's Hand over.
    public func isHandOver(_ option: Option) -> Bool {
        option.role == .start && group == .yourMove
    }

    /// His answer naming who it is, through the option that takes it: a person Life knows, or a typed name, which is a
    /// new person where the option takes a name (a voice) and someone Life knows by it otherwise.
    public func answer(naming choice: Naming) -> AnswerRequest? {
        guard let option = namingOption else { return nil }
        switch choice {
        case .person(let id): return AnswerRequest(ref: ref, options: [option.id], person: id, cardVersion: cardVersion)
        case .name(let name) where option.takes == .personOrName:
            return AnswerRequest(ref: ref, options: [option.id], name: name, cardVersion: cardVersion)
        case .name(let name):
            return AnswerRequest(ref: ref, options: [option.id], person: name, cardVersion: cardVersion)
        }
    }

    /// Who naming offers first: the card's likely people, then a guessed person's suggested ones.
    public var namingSuggestions: [Party] { likelyPeople + (suggestedPeople ?? []) }

    /// Who "Someone else…" offers (the people sheet): its suggestions first (`namingSuggestions`), then everyone else he
    /// knows (`everyone`, the People list: his directory and everyone with a page), never him, and no organization on a voice.
    public func peopleToPick(among everyone: [Party]) -> [Party] {
        let first = namingSuggestions
        let rest = everyone.filter { party in
            !party.isOwner && !first.contains { $0.ref == party.ref }
                && (group != .voice || party.kind != .organization)
        }
        return first + rest
    }

    /// The name a name card asks about, whole: the longest of `about`, as said. Only a name card's `about` is a name (a
    /// Contacts card's holds its handles).
    public var askedName: String? { group == .name ? about?.max { $0.count < $1.count } : nil }

    /// A name card whose new name is a party he adds (`partyNamed`): a new name opens the create sheet. A voice's new
    /// name goes to the voice server alone, so it is answered by the name as typed.
    public var createsBySheet: Bool { group == .name && namingOption?.takes == .personOrName }

    /// A name card with no one to suggest: its answer is "Create <name>", which opens the create sheet.
    public var createsByName: Bool { createsBySheet && likelyPeople.isEmpty && askedName != nil }

    /// The option that says the name is an organization (`organization`, `memory/owner-requests/requests-for-owner.ts`), on a name card.
    public var organizationOption: Option? { group == .name ? options.first { $0.role == .organization } : nil }
    /// Whether his tap on `option` opens the create sheet set to an organization instead of answering: "Organization" on a
    /// card that creates by sheet, so its name and what it is are his to see first. It takes nothing more on the wire.
    public func createsOrganizationBySheet(_ option: Option) -> Bool {
        createsBySheet && option.id == organizationOption?.id
    }

    /// Whether `text` is still Life's `guess`: the same words, whatever the spaces around and between them. The one
    /// test, for the sheet's "Life's guess" and for the note it sends.
    public static func isGuess(_ text: String, _ guess: String?) -> Bool {
        let words = { (text: String) in text.split(whereSeparator: \.isWhitespace) }
        guard let guess, !words(text).isEmpty else { return false }
        return words(text) == words(guess)
    }

    /// His answer from the create sheet: the person (through the naming option that takes a name) or the organization
    /// he named, with his words for who or what it is only when he wrote them: `note` goes, trimmed, only when it is not
    /// empty and not Life's `guess` (`isGuess`).
    public func answer(creating name: String, note: String?, guess: String? = nil, asOrganization: Bool)
        -> AnswerRequest?
    {
        guard createsBySheet, let name = name.wordsOrNil else { return nil }
        let note = note?.wordsOrNil.flatMap { Self.isGuess($0, guess) ? nil : $0 }
        let option = asOrganization ? organizationOption : namingOption
        return option.map {
            AnswerRequest(ref: ref, options: [$0.id], note: note, name: name, cardVersion: cardVersion)
        }
    }

    /// His own words: with the option he picked that takes them (`option`), else a request's note (no option).
    public func answer(words: String, option: String? = nil) -> AnswerRequest? {
        // These cards take no words of his, anywhere: a password typed as words would be an ordinary answer.
        guard !takesNoWords else { return nil }
        let picked = options.first { $0.takes == .note && (group == .agentQuestion ? $0.id == option : true) }
        if let picked { return AnswerRequest(ref: ref, options: [picked.id], note: words, cardVersion: cardVersion) }
        return group == .agentQuestion
            ? AnswerRequest(ref: ref, options: [], note: words, cardVersion: cardVersion) : nil
    }

    /// Whether "Something else" is offered: an agent reads a request's own words; Life's own requests take only their
    /// options.
    public var takesOwnWords: Bool { group == .agentQuestion && !takesNoWords }

    /// A card that asks for a password in its own form (a sign-in or an admin command), or for a CAPTCHA's solution.
    public var takesNoWords: Bool { isSignIn || isAdminRun || isPurchase || captchaSite != nil }

    /// Whether it can wait for Later: never a card about who someone is (it waits until he says), nor a browser turn,
    /// whose page waits only minutes.
    public var takesLater: Bool { !isAboutWho && captchaSite == nil && browserPageSite == nil }

    /// An admin command card (an `admin` need, or its `runsAdmin` option).
    public var isAdminRun: Bool {
        needs?.contains { $0.kind == .admin } == true || options.contains { $0.runsAdmin == true }
    }

    /// A sign-in card (a `signin` need, or its `signsIn` option): its form signs in, and it takes no words of his.
    public var isSignIn: Bool {
        needs?.contains { $0.kind == .signin } == true || options.contains { $0.signsIn == true }
    }

    /// The site of the public page whose CAPTCHA the card asks him to solve (`browser` with `mode == .captcha`).
    public var captchaSite: String? { needs?.lazy.compactMap(\.captchaSite).first }

    /// The site of the handed-over page the card opens full screen (`browser` with `mode == .page`).
    public var browserPageSite: String? { needs?.lazy.compactMap(\.browserPageSite).first }

    /// The handed-over page's address, when his own browser can open it (`browser` with `checkoutUrl`).
    public var browserCheckoutURL: URL? { needs?.lazy.compactMap(\.browserCheckoutURL).first }

    /// Whether the handed-over page opens in Life's clean in-app web view (`browser` with `inAppCheckout: true` and no
    /// `checkoutUrl`).
    public var hasInAppCheckout: Bool {
        browserCheckoutURL == nil && needs?.contains(where: \.hasInAppCheckout) == true
    }

    /// Whether `request` picks an option marked `verifiesOwner` (requiring Face ID or passcode before sending).
    public func verifiesOwner(for request: AnswerRequest) -> Bool {
        request.options.contains { id in
            options.contains { $0.id == id && $0.verifiesOwner == true }
        }
    }

    /// Whether `request` picks an option marked `unlocksHost` (his computer unlocked from this iPhone before sending).
    public func unlocksHost(for request: AnswerRequest) -> Bool {
        request.options.contains { id in
            options.contains { $0.id == id && $0.unlocksHost == true }
        }
    }

    /// Whether `request` is his word that the step or matter is done: one option that `ends`, alone, with no words.
    public func isEnding(_ request: AnswerRequest) -> Bool {
        guard request.note == nil, request.options.count == 1 else { return false }
        return options.contains { $0.id == request.options[0] && $0.ends != nil }
    }

    /// The program of the registered agent that asked it (`agent`), while the phone still lists that agent; nil for
    /// any other ask, which then shows no program rather than a guessed one.
    public func askingRuntime(among agents: [RegisteredAgent]) -> String? {
        agent.flatMap { id in agents.first { $0.id == id }?.runtime }
    }

    /// Its draft goes to someone Life only guesses: the guess is asked beside it (`confirm`).
    public var isRecipientGuessed: Bool { !(confirm ?? []).isEmpty }

    /// Who its draft goes to, as Life resolved its chat or its mail address: nil for a group, several addresses, and a
    /// recipient Life only guesses.
    public var draftParty: Party? {
        guard let draft, draft.people == nil, !isRecipientGuessed, networkIdentity?.isPartyGuessed != true
        else { return nil }
        return networkIdentity?.party ?? mailParty
    }

    /// The one person or organization it directly concerns, whose picture its notification shows: who its draft goes to,
    /// else the only one its matter is with (a payment's never: that is not who is paid). Nil for a question about who someone is, and
    /// whenever Life names several, no one, or him.
    public var concernedParty: Party? {
        guard !isAboutWho, !isSignIn else { return nil }
        let party = draft != nil ? draftParty : isPayment ? namedPayee : matter?.onlyParty
        return party?.isOwner == true ? nil : party
    }

    /// The `kind` Life recorded for `ref` in `lifeLinks`; shared by in-app card links and expanded notifications.
    public func linkKind(for ref: String) -> String? { lifeLinks?.first { $0.ref == ref }?.kind.rawValue }

    /// Rule 10 voice option IDs as sent by `LIFE_OWNER_REQUESTS.voice` (`requests-for-owner.ts`).
    public enum VoiceOptionID {
        public static let isThem = "is-them"
        public static let thisIs = "this-is"
        public static let stranger = "not-anyone-i-know"
        public static let media = "media"
        public static let differentPeople = "different-people"
        public static let notRelevant = "not-relevant"
    }

    /// Index of the latest clip recorded for a voice card, by `at` timestamp (`0` when `clips` is empty).
    public var latestVoiceClipIndex: Int {
        clips.enumerated().max { ($0.element.at ?? .distantPast) < ($1.element.at ?? .distantPast) }?.offset ?? 0
    }

    /// The latest clip recorded for a voice card, by `at` timestamp.
    public var latestVoiceClip: Clip? {
        clips.isEmpty ? nil : clips[latestVoiceClipIndex]
    }

    /// Life’s reason for its guess, shown only when a person is actually guessed (`suggestedParty != nil`).
    public var voiceGuessReason: String? {
        guard let guess = suggestedParty else { return nil }
        return voiceGuesses?.first { $0.person.ref == guess.ref }?.why
    }

    /// The option Life fills (cream) on a voice card: Life’s guess of a person (`is-them`), TV (`media`), or a
    /// stranger (`not-anyone-i-know`). Returns `nil` when Life has no guess (`"Who is this?"`, where `filled` takes a
    /// name), so no pill is cream on an unguessed voice (SHARED-RULES §3, §10).
    public var voiceGuessedOption: Option? {
        guard group == .voice, let first = filled, first.takes == nil else { return nil }
        return first
    }

    /// The voices of `taken` that are out: none once no clip would be left, so an answer always has a voice to go to.
    public func voicesLeftOut(_ taken: [String]) -> [String] {
        clips.contains { !$0.isOf(taken) } ? taken : []
    }

    /// Whether he can take `clip`'s voice out as someone else's: Life can tell it from a voice that stays. Clips of one
    /// recording's speaker are one voice, named or left out together.
    public func canTakeOut(_ clip: Clip, leftOut taken: [String]) -> Bool {
        guard let key = clip.voiceKey, !taken.contains(key) else { return false }
        return !voicesLeftOut(taken + [key]).isEmpty
    }

    /// The card's question, asked of the clips he kept once some are left out ("Are the other 2 Nina?").
    public func voiceQuestion(keptCount: Int, totalCount: Int) -> String {
        guard keptCount > 0, keptCount < totalCount else { return question.isEmpty ? "Who is this?" : question }
        let isOne = keptCount == 1
        let others = isOne ? "Is the other one" : "Are the other \(keptCount)"
        switch voiceGuessedOption?.id {
        case VoiceOptionID.isThem:
            guard let guess = suggestedParty else { break }
            return "\(others) \(guess.isOwner ? "you" : guess.name)?"
        case VoiceOptionID.media:
            return "\(others) TV or video?"
        case VoiceOptionID.stranger:
            return isOne ? "\(others) a stranger?" : "\(others) from a stranger?"
        default:
            break
        }
        return isOne ? "Who is the other one?" : "Who are the other \(keptCount)?"
    }

    /// Button copy for a voice option keyed strictly by wire option ID, never label text (SHARED-RULES §10).
    /// `keptCount`: how many clips its Yes is for once some are left out; nil, the whole card.
    public func voiceDisplayLabel(for option: Option, isPrimary: Bool, keptCount: Int? = nil) -> String {
        switch option.id {
        case VoiceOptionID.isThem:
            if let guess = suggestedParty {
                if let keptCount, keptCount > 1 {
                    return "Yes, \(keptCount == 2 ? "both" : "all") \(guess.isOwner ? "me" : guess.name)"
                }
                return guess.isOwner ? "Yes, it’s me" : "Yes, it’s \(guess.name)"
            }
            return option.label
        case VoiceOptionID.thisIs:
            return "Someone else"
        case VoiceOptionID.stranger:
            return isPrimary ? "Yes, a stranger" : "A stranger"
        case VoiceOptionID.media:
            return isPrimary ? "Yes, TV or video" : "TV or video"
        case VoiceOptionID.differentPeople:
            return "Different people"
        case VoiceOptionID.notRelevant:
            return "Don’t ask again"
        default:
            return option.label
        }
    }

    /// Compact conversation count for the voice card's single subtitle line ("3 conversations"), or nil when absent.
    public var voiceConversationCountLine: String? {
        guard group == .voice, let count = conversations, count > 0 else { return nil }
        return count == 1 ? "1 conversation" : "\(count) conversations"
    }

}
