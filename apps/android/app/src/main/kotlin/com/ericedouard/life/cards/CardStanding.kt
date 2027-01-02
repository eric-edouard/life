package com.ericedouard.life.cards

import com.ericedouard.life.answers.captchaSite
import com.ericedouard.life.answers.ActionFailure
import com.ericedouard.life.answers.ActionState
import com.ericedouard.life.answers.AdminCommand
import com.ericedouard.life.answers.AnswerIcon
import com.ericedouard.life.answers.AnswerOutcome
import com.ericedouard.life.answers.AnswerRequest
import com.ericedouard.life.answers.AnswerResult
import com.ericedouard.life.answers.CardNotification
import com.ericedouard.life.answers.CardsSnapshot
import com.ericedouard.life.answers.DraftAnswers
import com.ericedouard.life.answers.DraftChange
import com.ericedouard.life.answers.DraftDelivery
import com.ericedouard.life.answers.HisClock
import com.ericedouard.life.answers.Need
import com.ericedouard.life.answers.NetworkName
import com.ericedouard.life.answers.RequestForOwner
import com.ericedouard.life.answers.RequestForOwner.Option
import com.ericedouard.life.answers.RequestForOwnerGroup
import com.ericedouard.life.answers.RequestThreadItem
import com.ericedouard.life.answers.RequestThreadItem.State
import com.ericedouard.life.answers.SendTap
import com.ericedouard.life.answers.UnsureSend
import com.ericedouard.life.answers.answer
import com.ericedouard.life.answers.canRevise
import com.ericedouard.life.answers.canSend
import com.ericedouard.life.answers.change
import com.ericedouard.life.answers.createsOrganizationBySheet
import com.ericedouard.life.answers.heldAnswerWords
import com.ericedouard.life.answers.isHandEdited
import com.ericedouard.life.answers.isProofBlocked
import com.ericedouard.life.answers.isRecipientGuessed
import com.ericedouard.life.answers.isSend
import com.ericedouard.life.answers.isSentInPart
import com.ericedouard.life.answers.mayHaveGone
import com.ericedouard.life.answers.optionsInOrder
import com.ericedouard.life.answers.isPurchase
import com.ericedouard.life.answers.overflowMenuOptions
import com.ericedouard.life.answers.picked
import com.ericedouard.life.answers.sendOutcome
import com.ericedouard.life.answers.showsInMainRow
import com.ericedouard.life.blocks.LifeBlock
import com.ericedouard.life.screen.ComputerScreenLaunch
import java.time.Instant

/** Distinct full-page states for a card opened by ref (A110): never conflate handled, discarded, not found, and out of reach. */
sealed interface CardLoadPhase {
    data object Loading : CardLoadPhase
    data class Ask(val ref: String) : CardLoadPhase
    data object DraftDiscarded : CardLoadPhase
    data object AlreadyHandled : CardLoadPhase
    data object NotFound : CardLoadPhase
    data object OutOfReach : CardLoadPhase
    data class Failed(val reason: String) : CardLoadPhase
}

/** Resolves a card page's phase, separating discarded, already-handled, not-found, failed, and out-of-reach cleanly. */
fun cardLoadPhase(
    ask: RequestThreadItem?,
    isOutOfReach: Boolean,
    isDiscarded: Boolean,
    hasLoadedThread: Boolean,
    failureReason: String? = null,
): CardLoadPhase = when {
    ask != null && isDiscarded -> CardLoadPhase.DraftDiscarded
    ask != null && (ask.closed?.purchaseResult != null || ask.asked?.isPurchase == true) -> CardLoadPhase.Ask(ask.ref)
    ask != null && !ask.isAnswerable && (ask.state == State.SETTLED || ask.state == State.OUTDATED) && !ask.isSendUnconfirmed ->
        CardLoadPhase.AlreadyHandled
    ask != null -> CardLoadPhase.Ask(ask.ref)
    isOutOfReach -> CardLoadPhase.OutOfReach
    failureReason != null -> CardLoadPhase.Failed(failureReason)
    !hasLoadedThread -> CardLoadPhase.Loading
    else -> CardLoadPhase.NotFound
}

/** Tickable options on a multi-select card (never `plainNo`, which stays a single tap). */
fun RequestForOwner.multiSelectRows(
    isOutOfReach: Boolean,
    failedReviewFileIDs: Set<String> = emptySet(),
    loadedReviewFileIDs: Set<String>? = null,
): List<Option> =
    if (!multiSelect) emptyList() else optionsInOrder.filter { option ->
        !option.plainNo && option.takes == null && !option.pays && !option.signsIn && !option.runsAdmin && !option.unlocksHost &&
            !option.showsComputer && !option.adds &&
            !isProofBlocked(option, failedReviewFileIDs, loadedReviewFileIDs) &&
            !(isOutOfReach && SendTap.isOutwardAction(option, this))
    }

/** Initial ticked ids on a multi-select card: `recommended` only when it is a tickable row. */
fun RequestForOwner.initialTicks(rows: List<Option>): Set<String> =
    recommended?.takeIf { pick -> rows.any { it.id == pick } }?.let(::setOf).orEmpty()

/** Binary non-multiSelect answers share one equal-width row (A118). Unlock takes the whole width, as on iPhone: its line doesn't fit under half. */
fun isYesNoRow(options: List<Option>, isMultiSelect: Boolean): Boolean =
    !isMultiSelect && options.size == 2 && options.none { it.unlocksHost }

/** A reply to someone else's Life, waiting for his yes (`reply_to_peer`): Send answer, then Don't share beside Later. */
val RequestForOwner.isReplyToALife: Boolean
    get() = draft == null && !multiSelect && options.any { it.id == "send" && it.outgoing } && options.any { it.id == "decline" }

/** Main-row options excluding overflow (`•••`) menu items (`CardRules.kt` decides strictly by role & marks). */
fun RequestForOwner.mainRowOptions(offered: List<Option>): List<Option> =
    offered.filter { showsInMainRow(it) && it !in overflowMenuOptions }

/** Options split cleanly between primary rows and the `•••` overflow menu (using `DraftAnswers.menu` for drafts). */
data class CardButtons(val main: List<Option>, val overflow: List<Option>)

fun RequestForOwner.splitButtons(offered: List<Option>, draftAnswers: DraftAnswers?): CardButtons {
    val overflow = (draftAnswers?.menu ?: overflowMenuOptions).filter { it in offered }
    val overflowIds = overflow.mapTo(mutableSetOf()) { it.id }
    val main = if (draftAnswers != null) offered.filter { it.id !in overflowIds } else mainRowOptions(offered)
    return CardButtons(main = main, overflow = overflow)
}

/** True only when own-words input was accepted for submission; false leaves the owner's typed words intact. */
fun submitOwnWords(
    words: String,
    card: RequestForOwner,
    isRunning: Boolean,
    option: String? = null,
    submit: (AnswerRequest) -> Boolean,
): Boolean {
    if (isRunning) return false
    val trimmed = words.trim()
    if (trimmed.isEmpty()) return false
    val request = card.answer(trimmed, option) ?: return false
    if (option != null && request.options != listOf(option)) return false
    return submit(request)
}

/** Whether a completed answer shows a confirmed tick and auto-returns. Never true for uncertain (`MayHaveGone`) sends or answers that leave the draft open (hand edits, Later, revision). */
fun shouldAutoReturn(state: ActionState?, given: AnswerRequest?, card: RequestForOwner?): Boolean {
    if (state !is ActionState.Succeeded || card == null || given == null) return false
    // Scheduled: its tick, until Life's read says when it goes.
    if (state.result?.scheduledFor != null) return card.isSend(given) && card.scheduledFor == null
    if (given.leavesOpen || state.result?.keepsDraftOpen == true) return false
    return state.isConfirmed(card.isSend(given))
}

/** Label for a confirmed completion tick; null while running, failed, uncertain, or left open. */
fun doneTickLabel(state: ActionState?, given: AnswerRequest?, card: RequestForOwner?): String? {
    if (!shouldAutoReturn(state, given, card)) return null
    if (card?.plugin != null && given != null) {
        return "✓ ${card.plugin.outcomeOf(given.options) ?: "Done"}"
    }
    if (state?.result?.scheduledFor != null) return "✓ Scheduled"
    return if (card != null && given != null && card.isSend(given)) "✓ Sent" else "✓ Done"
}

/** Settled outcome for a plugin approval card: label and whether he allowed it. Null if not a plugin card or neither option was picked. */
fun pluginSettledStatus(ask: RequestThreadItem): Pair<String, Boolean>? {
    val picked = ask.closed?.answer?.options.orEmpty()
    return ask.pluginCard?.outcomeOf(picked)?.let { it to ("allow" in picked) }
}

/** Whether the card keeps its room, from his tap until its settled row takes its place: his answer runs or landed. A
 * failure, a doubt or an answer that leaves the card open lets go, for what the card then has to say. */
fun holdsStill(state: ActionState?, given: AnswerRequest?, card: RequestForOwner?): Boolean =
    if (state?.isRunning == true) card != null && given != null && !given.leavesOpen && given.cardVersion == card.cardVersion
    else shouldAutoReturn(state, given, card)

/** Page-level completion tick: survives thread refresh settling the card mid-delay, covers own-words, never fires on doubt. */
fun pageAutoReturnTick(
    submittedLocally: Boolean,
    state: ActionState?,
    given: AnswerRequest?,
    card: RequestForOwner?,
    latchedTick: String? = null,
): String? = latchedTick ?: if (submittedLocally) doneTickLabel(state, given, card) else null

/** Active visual for this card, suppressed once the owner hand-edits the draft (mirrors Swift `RequestForOwner.activeVisual`). */
val RequestForOwner.activeVisual: LifeBlock.Visual?
    get() = if (isHandEdited) null else visual?.let { LifeBlock.Visual(it.html, it.fallback, it.title, it.refs, it.digest) }

internal const val MULTI_SELECT_DONE_ID = "__multi_select_done__"

/** What a card says under its words, and whether it is a problem. */
data class CardLine(val words: String, val isProblem: Boolean = false)

/** The card `ref` as he could answer it now, by the thread read last; null once it closed, went, or waits for later. */
fun CardsSnapshot?.cardToAnswer(ref: String): RequestForOwner? = this?.card(ref)?.takeIf { it.isAnswerable }?.card

/** Whether the card draws all this option needs: an answer that takes more (a person, words, several ticks), or one
 * this phone cannot carry out yet, waits for the iPhone or the Mac. Life sends only a draft exactly as he saw it. */
private fun RequestForOwner.isOneTapHere(
    option: Option,
    failedReviewFileIDs: Set<String> = emptySet(),
    loadedReviewFileIDs: Set<String>? = null,
): Boolean =
    (option.takes == null || option.takes == Option.Takes.PERSON_OR_NAME || option.takes == Option.Takes.NOTE) &&
        !option.pays && !option.signsIn && !option.runsAdmin && !option.showsComputer &&
        !isProofBlocked(option, failedReviewFileIDs, loadedReviewFileIDs) &&
        !createsOrganizationBySheet(option) && (!multiSelect || option.plainNo) &&
        (!option.outgoing || canSend(DRAWN_DRAFT_FIELDS, failedReviewFileIDs, loadedReviewFileIDs))

val RequestForOwner.oneTapOptions: List<Option> get() = oneTapOptions()

fun RequestForOwner.oneTapOptions(
    failedReviewFileIDs: Set<String> = emptySet(),
    loadedReviewFileIDs: Set<String>? = null,
): List<Option> = optionsInOrder.filter { isOneTapHere(it, failedReviewFileIDs, loadedReviewFileIDs) }

/** The sign-in this phone makes: its option and what it needs. The card's form answers it, never a tap. */
val RequestForOwner.signInHere: Pair<Option, Need>?
    get() = options.firstOrNull { it.signsIn }?.let { option -> needs.firstOrNull { it.signInSite != null }?.let { option to it } }

/** The admin command this phone approves (`POST /admin/run`): its option and command box. Never answered by a plain tap. */
val RequestForOwner.adminHere: Pair<Option, AdminCommand>?
    get() = options.firstOrNull { it.runsAdmin }?.let { option -> needs.firstNotNullOfOrNull { it.adminCommand }?.let { option to it } }

/** An option that opens the computer's live screen directly (`A139`), answering nothing on the card. */
val RequestForOwner.showsComputerOption: Option?
    get() = options.firstOrNull { it.showsComputer }

private fun Option.isComputerDecline(): Boolean =
    plainNo || isPutOff || role == Option.Role.NOT_YET || role == Option.Role.DECLINE ||
        icon == AnswerIcon.DROP || icon == AnswerIcon.NO

/** The one plain answer that says he is done at the computer: a tap says it whole, and nothing goes out or is declined by it.
 * Null with none or several, which are his to choose between on the card. */
private val RequestForOwner.computerDoneOption: Option?
    get() = options.filter { !it.showsComputer && !it.isComputerDecline() && showsInMainRow(it) }.singleOrNull()?.takeIf {
        it.role == null && it.closes == null && !it.looks && !it.discards &&
            CardNotification.isOneTap(it, this) && !SendTap.isOutwardAction(it, this)
    }

/** What opens his computer's screen for this card; null when it has no such option. */
val RequestForOwner.computerLaunch: ComputerScreenLaunch?
    get() = showsComputerOption?.let {
        val done = computerDoneOption
        ComputerScreenLaunch(ref, cardVersion, title, done?.id, it.computerFocus, done?.doneLabel ?: "Done", done?.label ?: "Done")
    }

/** Opens the computer's screen in place of the card, when that and Done are all it asks: never with something on the card
 * he has to read, fill in or choose, nor while his computer is out of reach (mirrors iOS `ComputerScreenPresentation.swift`). */
fun RequestThreadItem.directComputerLaunch(isOutOfReach: Boolean): ComputerScreenLaunch? {
    val card = card?.takeIf { isAnswerable && !isOutOfReach && it.group == RequestForOwnerGroup.AGENT_QUESTION } ?: return null
    val needsItsCard = card.draft != null || card.multiSelect || card.confirm.isNotEmpty() ||
        card.needs.isNotEmpty() || card.reviewFiles.isNotEmpty() || card.clips.isNotEmpty() ||
        card.activeVisual != null || card.isPlan || card.plan.isNotEmpty() ||
        card.isRecipientGuessed || card.replacedBy != null
    if (needsItsCard || card.options.count { it.showsComputer } != 1) return null
    val launch = card.computerLaunch?.takeIf { it.doneOptionId != null } ?: return null
    if (!card.options.all { it.showsComputer || it.id == launch.doneOptionId || it.isComputerDecline() }) return null
    return launch
}

/** The answer drawn full width: Life's pick, or the first when it has none. A pick this phone cannot offer leaves none,
 * so no other answer takes its place. */
val RequestForOwner.primaryOption: Option? get() = primaryOption()

fun RequestForOwner.primaryOption(
    failedReviewFileIDs: Set<String> = emptySet(),
    loadedReviewFileIDs: Set<String>? = null,
): Option? = (recommended ?: optionsInOrder.firstOrNull()?.id).let { pick ->
    // Under a CAPTCHA the one option leaves the site: never the pick.
    oneTapOptions(failedReviewFileIDs, loadedReviewFileIDs).firstOrNull { it.id == pick && captchaSite == null }
}

/** The one-tap answers he may give now, his last one standing as `state`: no outward act while Life is out of reach, and
 * none that may have gone already, or once it went in part. */
fun RequestForOwner.offered(
    state: ActionState?,
    given: AnswerRequest?,
    unsureSends: Map<String, UnsureSend>,
    isOutOfReach: Boolean,
    failedReviewFileIDs: Set<String> = emptySet(),
    loadedReviewFileIDs: Set<String>? = null,
): List<Option> = if (isSentInPart(state, given)) {
    emptyList()
} else oneTapOptions(failedReviewFileIDs, loadedReviewFileIDs).filter { option ->
    !(isOutOfReach && SendTap.isOutwardAction(option, this)) &&
        answer(option)?.let { mayHaveGone(it, state, given, unsureSends) } != true
}

/** Whether an answer of his may have gone, so the card offers Check in its place. */
fun RequestForOwner.isUnsure(state: ActionState?, given: AnswerRequest?, unsureSends: Map<String, UnsureSend>): Boolean =
    oneTapOptions.any { option -> answer(option)?.let { mayHaveGone(it, state, given, unsureSends) } == true }

/** Its row's words for a Send that did not go: none while a newer answer of his runs, went or may have gone, for Life's record
 * may not have reached this phone yet. */
fun RequestForOwner.notSentLine(state: ActionState?, given: AnswerRequest?, unsureSends: Map<String, UnsureSend>): String? =
    notSent?.line?.takeUnless {
        state?.isRunning == true || state is ActionState.Succeeded || isSentInPart(state, given) || isUnsure(state, given, unsureSends)
    }

/** The Google account to sign in to before Try again, as Life named it. */
fun RequestForOwner.googleAddressToSignIn(state: ActionState?, given: AnswerRequest?, unsureSends: Map<String, UnsureSend>): String? =
    ofLastRefusal(state, given, unsureSends, { it.googleAddress }, { it.googleAddress })

/** The Mac app to allow before Try again, as Life named it; none for one this version has no words for. */
fun RequestForOwner.automationToAllow(
    state: ActionState?, given: AnswerRequest?, unsureSends: Map<String, UnsureSend>,
): AnswerResult.AutomationTarget? =
    ofLastRefusal(state, given, unsureSends, { it.automationTarget }, { it.automationTarget })?.known

/** What lifts his last refused send: that send here as it just failed, else Life's record of it. None while an answer runs, once one
 * went or may have gone, or where the same send can't be tried again. */
private fun <T> RequestForOwner.ofLastRefusal(
    state: ActionState?, given: AnswerRequest?, unsureSends: Map<String, UnsureSend>,
    kept: (RequestForOwner.NotSent) -> T?, failed: (ActionFailure) -> T?,
): T? = when {
    isUnsure(state, given, unsureSends) -> null
    state == null || state == ActionState.Idle -> notSent?.takeIf { it.canRetry && it.wrote == null }?.let(kept)
    state is ActionState.Failed && given != null && given.cardVersion == cardVersion && isSend(given) ->
        state.failure.takeIf { it.canTryAgain && it.wrote == null && it.stopped == null }?.let(failed)
    else -> null
}

/** The web address of the chat this draft goes into, for him to look there: never a guessed one, nor an `sms:` one, which on Android
 * is another chat than the computer's Messages. */
val RequestForOwner.chatAddress: String?
    get() = networkIdentity?.openUrl?.takeIf { draft != null && !isRecipientGuessed && it.startsWith("https://", ignoreCase = true) }

/** `liveLine`, after what it no longer says once he answered something else: his send of this same card may have gone. */
fun openLine(
    state: ActionState?, given: AnswerRequest?, card: RequestForOwner?, unsureSends: Map<String, UnsureSend>,
    clock: HisClock, isTapMayBeLost: Boolean = false,
): CardLine? {
    val line = liveLine(state, given, card, clock, isTapMayBeLost = isTapMayBeLost)
    val sent = card?.let { unsureSends[it.ref] }?.takeIf { it.cardVersion == card.cardVersion }
    if (card == null || sent == null || state?.isRunning == true || (given != null && card.isSend(given))) {
        return line ?: card?.notSent?.takeIf { it.wrote == null && state?.isRunning != true }?.let { CardLine(it.line, isProblem = true) }
    }
    val chat = card.draft?.channel?.let(NetworkName::of) ?: "the chat"
    return CardLine(listOfNotNull("Your send may have gone. Check $chat before sending again.", line?.words).joinToString(" "), isProblem = true)
}

/** What his answer `given` says as it stands on the card he can still answer; null with nothing to say. */
fun liveLine(
    state: ActionState?, given: AnswerRequest?, card: RequestForOwner?, clock: HisClock,
    isTapMayBeLost: Boolean = false,
): CardLine? {
    if (state == null || state == ActionState.Idle) return null
    val outcome = AnswerOutcome.of(state, given?.let { card?.picked(it) }?.firstOrNull(), card?.needs.orEmpty(), card?.doneSeenBy, clock = clock)
    if (outcome != null) return CardLine(outcome.line)
    val isSend = card != null && given != null && card.isSend(given)
    if (state.isRunning) return CardLine(
        when {
            given?.unschedule == true -> "Cancelling…"
            isSend && card?.sendAt != null -> "Scheduling…"
            isSend -> "Sending…"
            else -> "Confirming…"
        },
    )
    if (!isSend) return state.heldAnswerWords("Done", clock)?.takeIf { !it.isDone }?.let { CardLine(it.words, isProblem = true) }
    val said = state.sendOutcome(card.draft?.to, card.title, card.draft?.channel, clock, isTapMayBeLost = isTapMayBeLost)
    if (state.result?.scheduledFor != null) return CardLine(said.line)
    return when (DraftDelivery.of(state, isTapMayBeLost = isTapMayBeLost)) {
        DraftDelivery.Sent -> CardLine(said.line)
        // Its reason already says that nothing went.
        DraftDelivery.NotSent, is DraftDelivery.Handed -> CardLine(said.line, isProblem = true)
        is DraftDelivery.MayHaveGone -> CardLine("${said.word} ${said.line}", isProblem = true)
        is DraftDelivery.PartlySent -> partLine(state)
    }
}

/** Where the draft on `ask` stands: Life's record, else this phone's own send of the very words drawn. That its last try
 * here sent nothing never covers a doubt since: he may have sent it from another device. */
fun deliveryOf(
    ask: RequestThreadItem, state: ActionState?, given: AnswerRequest?, unsureSends: Map<String, UnsureSend>,
    isTapMayBeLost: Boolean = false, isOutOfReach: Boolean = false,
): DraftDelivery {
    if (ask.closed?.sent != null) return DraftDelivery.Sent
    val card = ask.card ?: ask.asked ?: return DraftDelivery.NotSent
    val isOfThese = given != null && given.cardVersion == card.cardVersion && card.isSend(given)
    val send = state.takeIf { isOfThese }
    val own = send?.let { DraftDelivery.of(it, isTapMayBeLost = isTapMayBeLost) } ?: DraftDelivery.NotSent
    val isRelaunchBusy = ask.state == RequestThreadItem.State.UNDER_WAY && send?.isRunning != true && given == null
    if (isRelaunchBusy && isOutOfReach) return DraftDelivery.MayHaveGone()
    val isDoubted = ask.isSendUnconfirmed || unsureSends[ask.ref]?.cardVersion == card.cardVersion
    return if (own == DraftDelivery.NotSent && send?.isRunning != true && isDoubted) DraftDelivery.MayHaveGone() else own
}

/** What Life does with the change he asked of this draft: his words, still on their way or as Life has them; null: none
 * under way. Until the new words come, nothing here is answered but Stop. */
fun RequestForOwner.changeUnderWay(state: ActionState?, given: AnswerRequest?): CardLine? {
    val sent = given?.takeIf { state?.isRunning == true && it.cardVersion == cardVersion }?.revise
    val asked = change(sent)?.takeIf { it.state == DraftChange.State.REDOING } ?: return null
    return CardLine(if (state?.isRunning == true && given?.stopRevise == true) "Stopping…" else "Life is changing it: “${asked.words}”. Send waits for the new words.")
}

/** The quick changes he may ask for now: never on a remainder card, nor beside an answer that runs, may have gone, or went in part. */
fun RequestForOwner.quickEdits(
    state: ActionState?, given: AnswerRequest?, unsureSends: Map<String, UnsureSend>, isOutOfReach: Boolean,
): List<String> =
    if (remainderOf != null || !canRevise || isOutOfReach || state?.isRunning == true || isSentInPart(state, given) || isUnsure(state, given, unsureSends)) emptyList()
    else edits.take(3)

/** Who wrote before his Send could go, and what: he sends anyway, or Life updates the draft. */
data class SendBlock(val by: String, val text: String, /** Life's read shows it on the card: that version's Send goes. */ val canSend: Boolean)

/** The message that stopped his Send, off the card (`blockedBy`), else off Life's answer until its next read brings that card. */
fun RequestForOwner.sendBlock(state: ActionState?, given: AnswerRequest?): SendBlock? {
    blockedBy?.let { return SendBlock(it.by, it.text, canSend = true) }
    val failure = (state as? ActionState.Failed)?.failure?.takeIf { it.stopped == null } ?: return null
    if (given == null || given.cardVersion != cardVersion || !isSend(given)) return null
    return failure.wrote?.let { SendBlock(it.by ?: draft?.to ?: "Someone", it.text.orEmpty(), canSend = false) }
}

/** The word on the button of `option`: a send that someone's message stopped goes anyway, one whose last try surely sent
 * nothing is tried again, unless the draft changed. */
fun RequestForOwner.buttonLabel(option: Option, state: ActionState?, given: AnswerRequest?, isTapMayBeLost: Boolean = false): String = when {
    !option.outgoing -> option.label
    sendBlock(state, given) != null -> "Send anyway"
    state is ActionState.Failed && !state.failure.isDraftChanged && given != null && given.cardVersion == cardVersion && isSend(given) && DraftDelivery.of(state, isTapMayBeLost = isTapMayBeLost) == DraftDelivery.NotSent -> "Try again"
    // After a restart, or from another device: Life's own record of it.
    (state == null || state == ActionState.Idle) && notSent?.canRetry == true && notSent.wrote == null -> "Try again"
    draft?.replacesMessage != null -> "Approve edit"
    else -> option.label
}

/** What a send that stopped partway says, open or closed; null for any other. */
private fun partLine(state: ActionState?): CardLine? {
    val part = state?.let { DraftDelivery.of(it) } as? DraftDelivery.PartlySent ?: return null
    val why = (state as? ActionState.Failed)?.failure?.stopped?.why?.trim().orEmpty()
    val sentence = if (why.isEmpty()) "" else if (why.last() in ".!?") " $why" else " $why."
    return CardLine("${part.word}$sentence", isProblem = true)
}

/** What a card he can no longer answer says. Life's own record of the send comes first: he may have sent it since from
 * another device. Only Life's answer to his tap tells how far a send that stopped partway went. Then why this phone's
 * tap did not do what he asked, then what Life saw come of it. */
fun closedLine(ask: RequestThreadItem, state: ActionState?, given: AnswerRequest?, clock: HisClock, now: Instant = Instant.now()): CardLine {
    ask.ownMessageLine?.let { return CardLine(it) }
    if (ask.closed?.sent == null) partLine(state)?.let { return it }
    // A read may land while his send runs: what runs speaks first.
    if (ask.closed?.sent == null && state?.isRunning == true && given != null && (ask.card ?: ask.asked)?.isSend(given) == true) return CardLine("Sending…")
    if (ask.isSendUnconfirmed) return CardLine("Not confirmed as sent. Check the chat.", isProblem = true)
    if (ask.closed?.sent != null) return CardLine("Sent")
    val live = liveLine(state, given, ask.card ?: ask.asked, clock)
    // What never left this phone is no news once the card closed: he answered it from another device.
    val isMoot = ask.closed != null && (state as? ActionState.Failed)?.failure?.hasNeverLeft == true
    // A send is said as gone by Life's record alone.
    if (live != null && !isMoot && (live.isProblem || state?.isRunning == true)) return live
    ask.autoSignInLine?.let { return CardLine(it) }
    AnswerOutcome.of(ask.closed, ask.asked)?.let { return CardLine(it.line) }
    pluginSettledStatus(ask)?.let { (label, _) -> return CardLine(label) }
    return CardLine(
        when (ask.state) {
            State.LATER -> "Later"
            State.SCHEDULED -> (ask.card?.scheduledFor)?.let { clock.goes(it, now) } ?: "Scheduled"
            State.UNDER_WAY -> "Under way"
            State.WAITING_ON_SOMEONE -> "Waiting on someone"
            State.SETTLED -> "Settled"
            State.OUTDATED -> "No longer needed"
            State.NEEDS_YOU, State.UNKNOWN -> "Open on your computer"
        },
    )
}
