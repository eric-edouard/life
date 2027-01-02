package com.ericedouard.life.answers

import com.ericedouard.life.answers.RequestForOwner.ComputerHandoff
import com.ericedouard.life.answers.RequestForOwner.DesktopSurface
import com.ericedouard.life.answers.RequestForOwner.DoneSeen
import com.ericedouard.life.answers.RequestForOwner.DoneSeenBy
import com.ericedouard.life.answers.RequestForOwner.Option
import com.ericedouard.life.answers.RequestForOwner.Option.Closure
import com.ericedouard.life.answers.RequestForOwner.Option.Role
import com.ericedouard.life.answers.RequestForOwner.Option.Takes
import com.ericedouard.life.answers.RequestForOwnerGroup.AGENT_QUESTION
import com.ericedouard.life.answers.RequestForOwnerGroup.NAME
import com.ericedouard.life.answers.RequestForOwnerGroup.VOICE
import com.ericedouard.life.answers.RequestForOwnerGroup.YOUR_MOVE
import java.time.Instant

// What a card's answers are and do, from the wire's marks alone, never from an option's id or words
// (`RequestForOwner.swift`).

// Sending

/** Its draft goes to someone Life only guesses: the guess is asked beside it. */
val RequestForOwner.isRecipientGuessed: Boolean get() = confirm.isNotEmpty()

/** Why Send waits while Life only guesses who it goes to. His answer on who it is sends nothing: Send needs its own tap after. */
const val CHECK_WHO_FIRST = "Life isn’t sure who this goes to. Check who it is, then send."

/** While its draft is redone, Send waits (Life refuses it too). */
val RequestForOwner.isRedoing: Boolean get() = revision?.state == RequestForOwner.Revision.State.REDOING

/** Whether picking `option` requires inspecting attached review files first, read from the server's
 * `requiresProofReview` option mark. Fails closed (`true`) when a card has `reviewFiles` and the option carries no
 * mark (older computer). */
fun RequestForOwner.requiresProofReview(option: Option): Boolean {
    if (reviewFiles.isEmpty()) return false
    return option.requiresProofReview ?: true
}

fun RequestForOwner.requiresProofReview(optionId: String): Boolean =
    options.firstOrNull { it.id == optionId }?.let(::requiresProofReview) == true

/** The review files bound to `option` (either global `optionId == null` or bound specifically to `option.id`). */
fun RequestForOwner.boundReviewFiles(option: Option): List<RequestForOwner.ReviewFile> =
    if (!requiresProofReview(option)) emptyList()
    else reviewFiles.filter { it.optionId == null || it.optionId == option.id }

/**
 * Why picking `optionId` is blocked because a required review file is unavailable or failed to load; null when
 * allowed (ordinary file-free choices, declines/drops/put-offs, or options whose bound proof files are intact).
 * Matches Swift `RequestForOwner.unavailableProofReason(forOption:failedFileIDs:)`.
 */
fun RequestForOwner.unavailableProofReason(optionId: String, failedFileIDs: Set<String> = emptySet()): String? {
    if (!requiresProofReview(optionId)) return null
    val broken = reviewFiles.firstOrNull { file ->
        val applies = file.optionId == null || file.optionId == optionId
        applies && (!file.isAvailable || (file.id.isNotEmpty() && file.id in failedFileIDs))
    } ?: return null
    val name = broken.name.ifBlank { "file" }
    return "Proof unavailable: $name. Retry loading it or ask for a revised file."
}

/** First unavailable proof reason across `optionIds` (e.g. multi-select picks submitted together); null when all are allowed. */
fun RequestForOwner.unavailableProofReason(optionIds: Iterable<String>, failedFileIDs: Set<String> = emptySet()): String? {
    for (optionId in optionIds) {
        unavailableProofReason(optionId, failedFileIDs)?.let { return it }
    }
    return null
}

/**
 * Whether `option` is currently blocked by bound review files.
 * `loadedReviewFileIDs == null` fails closed (caller has not verified/rendered review files yet, e.g. notifications).
 * Non-null `loadedReviewFileIDs` unblocks `option` once every bound review file is available, loaded intact, and not in `failedReviewFileIDs`.
 */
fun RequestForOwner.isProofBlocked(
    option: Option,
    failedReviewFileIDs: Set<String> = emptySet(),
    loadedReviewFileIDs: Set<String>? = null,
): Boolean {
    val bound = boundReviewFiles(option)
    if (bound.isEmpty()) return false
    if (loadedReviewFileIDs == null) return true
    return bound.any { file ->
        !file.isAvailable ||
            file.id.isEmpty() ||
            file.id in failedReviewFileIDs ||
            file.id !in loadedReviewFileIDs
    }
}

/** Whether `request` is blocked by bound review files (`loadedReviewFileIDs == null` fails closed). */
fun RequestForOwner.requiresProofReview(
    request: AnswerRequest,
    failedReviewFileIDs: Set<String> = emptySet(),
    loadedReviewFileIDs: Set<String>? = null,
): Boolean = picked(request).any { isProofBlocked(it, failedReviewFileIDs, loadedReviewFileIDs) }

/** Whether an outgoing answer may go from a screen that draws the draft's fields `drawn`: he saw all it sends, Life
 * knows who it goes to, bound review files are verified, and no newer draft is on its way. */
fun RequestForOwner.canSend(
    drawn: Set<String>,
    failedReviewFileIDs: Set<String> = emptySet(),
    loadedReviewFileIDs: Set<String>? = null,
): Boolean =
    !isPurchase && !isRecipientGuessed && !isRedoing &&
        options.none { it.outgoing && isProofBlocked(it, failedReviewFileIDs, loadedReviewFileIDs) } &&
        draft?.isShownWhole(drawn) != false

/** Why its Send is off on a screen that draws the draft's fields `drawn`; null when it may go. */
fun RequestForOwner.whyNotSend(
    drawn: Set<String>,
    failedReviewFileIDs: Set<String> = emptySet(),
    loadedReviewFileIDs: Set<String>? = null,
): String? {
    if (canSend(drawn, failedReviewFileIDs, loadedReviewFileIDs)) return null
    if (draft?.sendBlocked != null) return null
    if (isRedoing) return "Life is changing it. Send waits for the new words."
    if (isRecipientGuessed) return CHECK_WHO_FIRST
    options.firstOrNull { it.outgoing && requiresProofReview(it) }?.let { sendOption ->
        unavailableProofReason(sendOption.id, failedReviewFileIDs)?.let { return it }
        if (loadedReviewFileIDs == null || isProofBlocked(sendOption, failedReviewFileIDs, loadedReviewFileIDs)) {
            return "Loading attached files…"
        }
    }
    return "Review and send on your computer"
}

fun RequestForOwner.picked(request: AnswerRequest): List<Option> = options.filter { it.id in request.options }

/** His answer sends what the card holds. Words beside the option go to the asker instead. */
fun RequestForOwner.isSend(request: AnswerRequest): Boolean = picked(request).any { it.outgoing }

/** A send of the card's version `cardVersion` that left and may have gone. `isLifesWord`: Life itself is not sure, which
 * no read of the card settles. */
data class UnsureSend(val cardVersion: String?, val isLifesWord: Boolean)

/** Whether his answer may have gone already, so only Life's record tells and nothing offers or sends it again: this very
 * answer ended unsure (`state`, of the `given` one), or a send of this version did (`Answers.unsureSends`). */
fun RequestForOwner.mayHaveGone(request: AnswerRequest, state: ActionState?, given: AnswerRequest?, unsureSends: Map<String, UnsureSend>): Boolean {
    if (isSend(request) && unsureSends[request.ref]?.let { it.cardVersion == request.cardVersion } == true) return true
    if (state !is ActionState.Failed || given?.copy(ownerVerified = null) != request) return false
    return state.failure.mayHaveHappened || (isSend(request) && DraftDelivery.of(state) is DraftDelivery.MayHaveGone)
}

/** Whether his send of this version stopped partway (`state`, of the `given` answer): its first messages went, so nothing is
 * answered here again. Life asks the unsent ones on a card of their own, whose Send shows exactly what goes. */
fun RequestForOwner.isSentInPart(state: ActionState?, given: AnswerRequest?): Boolean =
    state != null && DraftDelivery.of(state) is DraftDelivery.PartlySent &&
        given != null && given.ref == ref && given.cardVersion == cardVersion

fun RequestForOwner.verifiesOwner(request: AnswerRequest): Boolean = picked(request).any { it.verifiesOwner }

fun RequestForOwner.unlocksHost(request: AnswerRequest): Boolean = picked(request).any { it.unlocksHost }

/** His word that the step or matter is done: one option that ends it, alone, with no words. */
fun RequestForOwner.isEnding(request: AnswerRequest): Boolean =
    request.note == null && request.options.size == 1 && picked(request).any { it.ends != null }

// Answering

/** His answer by one tap; null when the option needs more (a person, a name, his words, a calendar). Handing over hands
 * the goal the card shows, and a put-off names no version. */
fun RequestForOwner.answer(option: Option): AnswerRequest? =
    if (option.pays || option.takes != null || needsCalendar(option)) null
    else AnswerRequest(ref, listOf(option.id), cardVersion.takeIf { !option.isPutOff }, note = goal.takeIf { isHandOver(option) })

/** His answer on a card of several picks: every option he ticked, in the card's order; null with none, or with one
 * that needs more than a tick. */
fun RequestForOwner.answer(ticked: Set<String>): AnswerRequest? =
    options.filter { it.id in ticked }.takeIf { multiSelect && it.isNotEmpty() && it.all { pick -> !pick.pays && pick.takes == null } }
        ?.let { AnswerRequest(ref, it.map(Option::id), cardVersion) }

/** Something that worked stopped, and Life could not repair it: the only fix that waits on him. */
val RequestForOwner.isBrokenSetup: Boolean get() = group == RequestForOwnerGroup.FIX && isWaitingOnOwner

/** Whether `option` starts an agent on the card's matter. */
fun RequestForOwner.isHandOver(option: Option): Boolean = option.role == Role.START && group == YOUR_MOVE

/** His own words: with the option he picked that takes them, else a request's note. Sign-in and admin cards take none,
 * anywhere: a password typed as words would be an ordinary answer. */
fun RequestForOwner.answer(words: String, option: String? = null): AnswerRequest? {
    if (isPurchase || isSignIn || isAdmin) return null
    val pick = options.firstOrNull { it.takes == Takes.NOTE && (group != AGENT_QUESTION || it.id == option) }
    if (pick == null && group != AGENT_QUESTION) return null
    return AnswerRequest(ref, listOfNotNull(pick?.id), cardVersion, note = words)
}

val RequestForOwner.takesOwnWords: Boolean get() = group == AGENT_QUESTION && !isPurchase && !isSignIn && !isAdmin && captchaSite == null

/** Whether it can wait for Later: never a card about who someone is (it waits until he says), nor an active browser
 * turn whose page waits only minutes. */
val RequestForOwner.takesLater: Boolean get() = !isAboutWho && captchaSite == null && browserPageSite == null

/** Whether the card offers "Something else" as its last quiet answer: only on an agent's question with no draft,
 * never on Life's own, sign-in, administrator, CAPTCHA, or Face ID / unlock cards. */
val RequestForOwner.takesSomethingElse: Boolean
    get() = group == AGENT_QUESTION && draft == null && !isLifesOwn && !isPurchase && !isSignIn && !isAdmin && captchaSite == null &&
        options.none { it.verifiesOwner || it.unlocksHost }

val RequestForOwner.isSignIn: Boolean get() = needs.any { it.kind == Need.Kind.SIGNIN } || options.any { it.signsIn }

/** The site of the public page whose CAPTCHA the card asks him to solve (`browser`, `mode: "captcha"`). */
val RequestForOwner.captchaSite: String? get() = needs.firstNotNullOfOrNull { it.captchaSite }

/** The site handed over full-screen (`browser`, `mode: "page"`), such as checkout or a bank check. */
val RequestForOwner.browserPageSite: String? get() = needs.firstNotNullOfOrNull { it.browserPageSite }

/** The handed-over page's address, when his own browser can open it (`browser` with `checkoutUrl`). */
val RequestForOwner.browserCheckoutUrl: String? get() = needs.firstNotNullOfOrNull { it.browserCheckoutUrl }

/** Whether a handed-over `page` without `checkoutUrl` can open in Life's clean in-app checkout (`browser`, `inAppCheckout: true`). */
val RequestForOwner.hasInAppCheckout: Boolean
    get() = browserCheckoutUrl == null && needs.any { it.browserPageSite != null && it.inAppCheckout == true }

/** The single plain completion answer on a `mode: "page"` card (e.g. `I paid`), ignoring decline and fallback options. */
val RequestForOwner.browserPageDone: Option?
    get() {
        if (draft != null || multiSelect) return null
        val plain = options.filter { o ->
            !o.showsComputer && !o.outgoing && !o.adds && !o.looks && !o.signsIn && !o.runsAdmin && !o.pays &&
                !o.verifiesOwner && !o.unlocksHost && !o.plainNo && !o.discards &&
                o.role == null && o.takes == null && o.ends == null && o.closes == null &&
                o.icon != AnswerIcon.DROP && o.icon != AnswerIcon.NO
        }
        return plain.singleOrNull()
    }

/** An admin command card (an `admin` need, or its `runsAdmin` option). */
val RequestForOwner.isAdmin: Boolean get() = needs.any { it.kind == Need.Kind.ADMIN } || options.any { it.runsAdmin }

/** Life asks it itself, or he asked it through his own app: no agent hears his words on it. */
val RequestForOwner.isLifesOwn: Boolean
    get() = agent == null && (asker.equals("life", ignoreCase = true) || asker.equals("owner", ignoreCase = true))

/** Whether he can write its draft's words himself: never a reaction, which has none. */
val RequestForOwner.canHandEdit: Boolean get() = draft != null && draft.bubbleWords.isNotEmpty() && draft.reaction == null

/** Whether he can ask for the draft redone: an agent's, not while it is. */
val RequestForOwner.canRevise: Boolean get() = draft != null && !isLifesOwn && !isRedoing

val RequestForOwner.isHandEdited: Boolean get() = handEditedAt != null || RequestForOwner.Change.EDIT_HAND in changed

/** His "Change something…" on a draft and where it stands. */
data class DraftChange(val words: String, val state: State) { enum class State { REDOING, NOT_CHANGED, CHANGED } }

/** His newest change first: `sent`, his words still on their way, then Life's `revision`, then the new card's `revised`. */
fun RequestForOwner.change(sent: String?): DraftChange? =
    sent?.let { DraftChange(it, DraftChange.State.REDOING) }
        ?: revision?.change
        ?: revised?.let { DraftChange(it.words, DraftChange.State.CHANGED) }

internal val RequestForOwner.Revision.change: DraftChange
    get() = DraftChange(
        words, if (state == RequestForOwner.Revision.State.NOT_CHANGED) DraftChange.State.NOT_CHANGED else DraftChange.State.REDOING,
    )

// Naming someone

/** Who he says it is: someone Life knows, or a new name. */
sealed interface Naming {
    data class Person(val ref: String) : Naming
    data class Name(val name: String) : Naming
}

val RequestForOwner.namingOption: Option? get() = options.firstOrNull { it.takes == Takes.PERSON || it.takes == Takes.PERSON_OR_NAME }

fun RequestForOwner.answer(naming: Naming): AnswerRequest? {
    val option = namingOption ?: return null
    return when {
        naming is Naming.Person -> AnswerRequest(ref, listOf(option.id), cardVersion, person = naming.ref)
        naming is Naming.Name && option.takes == Takes.PERSON_OR_NAME -> AnswerRequest(ref, listOf(option.id), cardVersion, name = naming.name)
        else -> AnswerRequest(ref, listOf(option.id), cardVersion, person = (naming as Naming.Name).name)
    }
}

/** Who naming offers first: the likely people, then a guessed person's suggested ones. */
val RequestForOwner.namingSuggestions: List<Party> get() = likelyPeople + suggestedPeople

/** Who "Someone else…" offers: the suggestions, then everyone he knows, never him, and no organization on a voice. */
fun RequestForOwner.peopleToPick(everyone: List<Party>): List<Party> = namingSuggestions + everyone.filter { party ->
    !party.isOwner && namingSuggestions.none { it.ref == party.ref } && (group != VOICE || party.kind != Party.Kind.ORGANIZATION)
}

/** The name a name card asks about, whole. */
val RequestForOwner.askedName: String? get() = if (group == NAME) about.maxByOrNull(String::length) else null

/** A name card whose new name is someone he adds: it opens the create sheet. */
val RequestForOwner.createsBySheet: Boolean get() = group == NAME && namingOption?.takes == Takes.PERSON_OR_NAME

val RequestForOwner.organizationOption: Option? get() = options.firstOrNull { group == NAME && it.role == Role.ORGANIZATION }

/** "Organization" on a card that creates by sheet: the sheet opens first, so its name is his to see. */
fun RequestForOwner.createsOrganizationBySheet(option: Option): Boolean = createsBySheet && option.id == organizationOption?.id

/** His answer from the create sheet. His words for who it is go only when he wrote them: never Life's `guess`. */
fun RequestForOwner.answer(creating: String, note: String?, guess: String? = null, asOrganization: Boolean): AnswerRequest? {
    val name = creating.wordsOrNull()?.takeIf { createsBySheet } ?: return null
    val option = (if (asOrganization) organizationOption else namingOption) ?: return null
    return AnswerRequest(ref, listOf(option.id), cardVersion, note = note?.wordsOrNull()?.takeIf { !isGuess(it, guess) }, name = name)
}

private fun isGuess(text: String, guess: String?): Boolean {
    fun words(s: String) = s.split(Regex("\\s+")).filter { it.isNotEmpty() }
    return guess != null && words(text) == words(guess)
}

/** The person Life suggests: the card's `subject` among the people it names, else its likeliest (never on a voice,
 * whose likely people are people it may be). */
val RequestForOwner.suggestedParty: Party?
    get() = (likelyPeople + voiceGuesses.map { it.person }).firstOrNull { subject != null && it.ref == subject }
        ?: likelyPeople.firstOrNull().takeIf { group != VOICE }

/** A card that asks who someone is: no Later, only Skip, so it waits until he says. */
val RequestForOwner.isAboutWho: Boolean
    get() = when (group) {
        RequestForOwnerGroup.GUESSED_PERSON, NAME, VOICE, RequestForOwnerGroup.CONTACTS_CARD, RequestForOwnerGroup.SAME_PERSON,
        RequestForOwnerGroup.AT_ORGANIZATION -> true
        else -> false
    }

// Where each option is drawn, and what it says it does

/** The options as the answers draw them: a plan's start first, the rest as sent. */
val RequestForOwner.optionsInOrder: List<Option>
    get() = if (group == YOUR_MOVE) options else options.sortedBy { it.role != Role.START }

val RequestForOwner.filled: Option? get() = optionsInOrder.firstOrNull()

/** Life's "No reply needed" on a draft card, by its role alone: ids are minted and words are the asker's. */
fun RequestForOwner.isNoReplyNeeded(option: Option): Boolean = option.isNoReplyNeeded(draft != null)
fun RequestForOwner.isDraftPlainNo(option: Option): Boolean = option.isDraftPlainNo(draft != null)
fun RequestForOwner.isDrop(option: Option): Boolean = option.isDrop(draft != null)
fun RequestForOwner.isOverflowMenuAction(option: Option): Boolean = option.isOverflowMenuAction(draft != null)

internal fun Option.isNoReplyNeeded(isDraft: Boolean) = isDraft && !isDiscard && !outgoing && role == Role.NO_REPLY
internal fun Option.isDraftPlainNo(isDraft: Boolean) = isDraft && !isDiscard && !outgoing && !isNoReplyNeeded(true) && plainNo
internal fun Option.isDrop(isDraft: Boolean) =
    !isNoReplyNeeded(isDraft) && (icon == AnswerIcon.DROP || closes?.action == Closure.Action.DROP)
internal fun Option.isOverflowMenuAction(isDraft: Boolean) = isNoReplyNeeded(isDraft) || isDrop(isDraft) || isDraftPlainNo(isDraft)

/** Whether `option` stands in the main answers: put-offs belong to Later, some to the ••• menu, and "Not yet" waits
 * for Life's return time. */
fun RequestForOwner.showsInMainRow(option: Option): Boolean =
    !option.isPutOff && !isOverflowMenuAction(option) && !(option.role == Role.NOT_YET && (option.askAgainAt ?: askAgainAt) == null)

val RequestForOwner.overflowMenuOptions: List<Option> get() = overflowMenuOptions(options, draft != null)

/** What ••• holds: beside "No reply needed" the asker's own drop and plain no are gone, and a drop comes last. */
internal fun overflowMenuOptions(options: List<Option>, isDraft: Boolean): List<Option> {
    val items = options.filter { it.takes != Takes.PERSON && !it.isPutOff && it.isOverflowMenuAction(isDraft) }
    val hasNoReply = items.any { it.isNoReplyNeeded(isDraft) }
    return items.filter { !hasNoReply || (!it.isDrop(isDraft) && !it.isDraftPlainNo(isDraft)) }.sortedBy { it.isDrop(isDraft) }
}

val RequestForOwner.isPayment: Boolean get() = needs.any { it.kind == Need.Kind.AMOUNT || it.kind == Need.Kind.ACCOUNT }

/** The one line on what an option does; null when the wire says nothing: never guessed from its words. */
fun RequestForOwner.effect(option: Option, now: Instant, clock: HisClock): String? =
    effect(option, isNoReplyNeeded(option), isDrop(option), isPayment, desktopSurface, askAgainAt, now, clock)

internal fun effect(
    option: Option, isNoReply: Boolean, isDrop: Boolean, isDebt: Boolean, desktopSurface: DesktopSurface?, askAgainAt: Instant?,
    now: Instant, clock: HisClock,
): String? {
    option.closes?.let { return closureEffect(it, isNoReply, isDebt) }
    val back = option.askAgainAt ?: askAgainAt
    return when {
        option.role == Role.RUN_CHECK -> "If access is ready, Life sends you a test message and unsends it."
        option.role == Role.SHOW_ON_COMPUTER -> when (desktopSurface) {
            DesktopSurface.MENU_BAR -> "Puts this in Life’s menu bar on your computer."
            DesktopSurface.TRAY -> "Puts this in Life’s tray on your computer."
            else -> "Puts this in Life on your computer."
        }
        option.role == Role.NOT_YET && back != null -> "Life asks again ${clock.nearMoment(back, now)}"
        option.isPutOff && back != null -> clock.back(back, now)
        isDrop && isDebt -> "The debt stays owed."
        else -> null
    }
}

private fun closureEffect(closure: Closure, isNoReply: Boolean, isDebt: Boolean): String? {
    val todos = when (val count = closure.todoItems.size) { 0 -> ""; 1 -> " and its to-do"; else -> " and its $count to-dos" }
    val left = when (val steps = closure.remainingSteps) { in Int.MIN_VALUE..0 -> ""; 1 -> " 1 step left."; else -> " $steps steps left." }
    val isDrop = when (closure.action) {
        Closure.Action.DONE -> false
        Closure.Action.DROP -> true
        Closure.Action.UNKNOWN -> return null
    }
    val verb = if (isDrop && !isNoReply) "Drops" else "Closes"
    val what = when (closure.matterOutcome) {
        Closure.MatterOutcome.CLOSES_MATTER -> "Closes ${closure.matter?.name?.wordsOrNull() ?: "this"}$todos."
        Closure.MatterOutcome.KEEPS_MATTER_OPEN -> "$verb this step$todos.$left"
        else -> "$verb this$todos."
    }
    return what + if (!isDrop) "" else if (isNoReply) " Nothing is sent." else if (isDebt) " The debt stays owed." else ""
}

/** "Back tomorrow 09:00" under Later, once Life has named when. */
fun RequestForOwner.laterEffect(now: Instant, clock: HisClock): String? =
    (options.firstOrNull { it.isPutOff }?.askAgainAt ?: askAgainAt)?.let { clock.back(it, now) }

/** An event to add with no calendar to go in: only Life's typed word for it, never the event's line. */
val RequestForOwner.isMissingCalendar: Boolean
    get() = options.any { it.adds } && needs.any { it.kind == Need.Kind.EVENT && it.missingCalendar == true }

/** The card's event has a calendar to go in. */
val RequestForOwner.hasCalendar: Boolean
    get() = !isMissingCalendar && needs.any { it.kind == Need.Kind.EVENT }

/** Whether `option` adds an event that has no calendar yet: its button chooses one, and answers nothing. */
fun RequestForOwner.needsCalendar(option: Option): Boolean = option.adds && isMissingCalendar

/** One muted line on what a tap leads to. */
val RequestForOwner.needsFoot: String?
    get() = when {
        options.any { it.adds } -> "Add blocks busy time with popup reminders. No guests or email."
        doneSeenBy != DoneSeenBy.PAYMENT -> null
        doneSeen?.state == DoneSeen.State.MAYBE && doneSeen.line != null -> doneSeen.line
        else -> "I watch your bank and close this when the transfer shows."
    }

/** The step handed to his computer, as it stands: Life's word wins. The phone's own `live` answer stands in only before
 * the first read after it, or for the very handoff Life still says is waiting. */
fun RequestForOwner.resolvedComputerHandoff(live: ComputerHandoff?, isBeforeFirstRefresh: Boolean = false): ComputerHandoff? {
    val local = live?.takeIf { it.state != ComputerHandoff.State.UNKNOWN }
    val sent = computerHandoff?.takeIf { it.state != ComputerHandoff.State.UNKNOWN } ?: return local.takeIf { isBeforeFirstRefresh }
    val isSame = local?.id == sent.id && local.requestedAt == sent.requestedAt
    return if (isSame && sent.state == ComputerHandoff.State.PENDING && local.state == ComputerHandoff.State.SHOWN) local else sent
}

/** The network a sign-in fix names (`fix:signed-out/<network>`, `fix:not-linked/<network>`). */
val RequestForOwner.signInNetwork: String?
    get() = listOf("fix:signed-out/", "fix:not-linked/").firstOrNull(ref::startsWith)?.let(ref::removePrefix)

/** This phone opens the network's sign-in directly, unless a PIN already waits on the card. */
val RequestForOwner.phoneSignInNetwork: String? get() = signInNetwork.takeIf { needs.isEmpty() }

/** The card holding `source`'s sign-in already under way. */
fun RequestForOwner.signInPINRef(source: String): String? = ref.takeIf { signInNetwork == source && needs.isNotEmpty() }

/** "Answer by Thu 18:00", or what its asker goes on with by itself. A draft never goes by itself. */
fun RequestForOwner.deadlineLine(clock: HisClock): String? {
    val by = clock.deadline(deadline ?: return null)
    val chosen = options.firstOrNull { draft == null && it.id == onSilence } ?: return "Answer by $by"
    return "After $by it goes " + if (chosen.id == filled?.id) "ahead" else "with ${chosen.label}"
}

/** The app's own pills beside an agent's options: its reserved `life.` ids, so an agent's "skip" is an answer. */
object AppPillId {
    const val SKIP = "life.skip"
    const val GUESS = "life.guess"
    const val DONE_PICKS = "life.done-picks"
    const val SIGN_IN_HERE = "life.sign-in-here"
}

/** Going through cards one after the other: his place in the list he opened, never looked up from the card shown (a
 * newer one may have replaced it). */
data class CardWalk(val refs: List<String>, val at: Int) {
    val ref: String get() = refs[at]
    val counter: String get() = "${at + 1} of ${refs.size}"
    fun adding(more: List<String>): CardWalk = copy(refs = (refs + more.filter { it !in refs }.distinct()))
    fun next(isOpen: (String) -> Boolean): CardWalk? = (at + 1..refs.lastIndex).firstOrNull { isOpen(refs[it]) }?.let { copy(at = it) }

    companion object {
        fun of(refs: List<String>, isOpen: (String) -> Boolean): CardWalk? =
            refs.indexOfFirst(isOpen).takeIf { it >= 0 }?.let { CardWalk(refs, it) }
    }
}
