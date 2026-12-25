package com.ericedouard.life.answers

import com.ericedouard.life.answers.RequestForOwner.DoneSeenBy
import com.ericedouard.life.answers.RequestForOwner.Option

/** A card's notification (the iPhone's `OwnerRequestNotification`, `DraftReadyNotification`): its words, what it may
 * answer, and the answer a tap on it gives. It draws and sends nothing: `cards/` does, through `Answers`. */
object CardNotification {
    const val SEND = "send"
    const val REPLY = "reply"
    const val LATER = AnswerRequest.LATER
    private const val OPTION = "option:"

    /** Android shows three buttons, never a fourth. */
    private const val MOST = 3

    /** The draft's fields `body` writes whole. Files are not among them: a name is not the file. */
    val DRAWN = setOf(
        "to", "channel", "text", "bubbles", "from", "cc", "subject", "reaction", "mentions",
        "quoted", "quoted.sender", "quoted.subject", "quoted.text", "quoted.file",
    )

    data class Action(val id: String, val label: String)

    // Its words

    fun title(card: RequestForOwner): String {
        val draft = card.draft
        if (draft == null || draft.isMail || draft.reaction != null || draft.replacesMessage != null || card.reviewFiles.isNotEmpty()) return card.title
        return "Draft for ${DraftDestination.shownName(draft.to, card.isRecipientGuessed)} is ready"
    }

    /** Who asks (Life itself goes without saying), the matter, and until when. */
    fun subtitle(card: RequestForOwner, clock: HisClock): String =
        listOfNotNull(card.asker.takeUnless { it.equals("life", ignoreCase = true) }, card.matter?.name, card.deadline?.let(clock::deadline))
            .joinToString(" · ")

    /** All he answers from it: the draft whole, else the question and what he needs in hand. */
    fun body(card: RequestForOwner): String =
        card.draft?.let { drafted(it, card.isRecipientGuessed) } ?: (listOf(card.question) + card.needs.map { it.line }).joinToString("\n")

    private fun drafted(draft: Draft, isGuessed: Boolean): String {
        val to = "To ${DraftDestination.shownName(draft.to, isGuessed)}" + draft.channel?.let { " on ${NetworkName.of(it)}" }.orEmpty()
        val words = draft.bubbleWords.map { "\"$it\"" }
        val quoted = draft.quoted?.let {
            val about = it.subject?.let { subject -> " ($subject)" }.orEmpty()
            "${it.sender}$about: \"${it.text.ifEmpty { it.file?.name.orEmpty() }}\""
        }
        if (draft.replacesMessage != null) return listOfNotNull("Edit · $to", quoted?.let { "Original from $it" }, "Replacement:").plus(words).joinToString("\n")
        val reaction = draft.reaction?.let { "Reaction $it" }
        return listOfNotNull(
            listOfNotNull(to, words.firstOrNull()).joinToString(": "), *words.drop(1).toTypedArray(),
            quoted?.let { if (reaction == null) "Reply to $it" else "$reaction to $it" } ?: reaction,
            draft.mentions.takeIf { it.isNotEmpty() }?.joinToString(prefix = "Mentions ") { it.name },
            draft.from?.let { "From $it" }, draft.cc?.let { "Cc $it" }, draft.subject?.let { "Subject $it" },
        ).joinToString("\n")
    }

    // Its answers

    /** It checks him, signs him in, runs as admin, or unlocks his computer: whichever way he answers, he does it on the card. */
    private val RequestForOwner.isForTheCard get() = isSignIn || isAdmin || options.any { it.verifiesOwner || it.signsIn || it.runsAdmin || it.unlocksHost }

    /** Needs nothing more than the tap, and acts on nothing outward. His word that a step is done waits for its Undo in
     * the app, a hand-over hands a goal only the card shows, and a check of him or of his bank runs in the app. */
    fun isOneTap(option: Option, card: RequestForOwner): Boolean =
        !card.isForTheCard && (!card.multiSelect || option.plainNo) && card.group != RequestForOwnerGroup.VOICE && option.takes == null &&
            !option.outgoing && option.ends == null && !option.showsComputer && !option.adds &&
            !card.requiresProofReview(option) &&
            (!option.looks || card.doneSeenBy == DoneSeenBy.ACCESS) &&
            !card.isHandOver(option) && !card.createsOrganizationBySheet(option)

    /** Sends the draft `body` shows, on the tap alone: one that needs a check of him, or shows less than it sends, waits for the card. */
    private fun sendOption(card: RequestForOwner): Option? = card.options.firstOrNull {
        it.outgoing && it.takes == null && !card.isForTheCard && !it.showsComputer &&
            !card.multiSelect && card.draft != null && card.draft.replacesMessage == null &&
            !card.requiresProofReview(it) && card.canSend(DRAWN)
    }

    private val RequestForOwner.takesReply get() = takesOwnWords && !isForTheCard

    /** The main option first (never another in its place), the other one-tap ones, his own words when there is room, Later.
     * `isWhole`: the notification shows all of `body`; else he answers its words on the card. */
    fun actions(card: RequestForOwner, isWhole: Boolean = true): List<Action> {
        val later = Action(LATER, "Later").takeIf { !card.isAboutWho }
        val main = card.recommended ?: card.filled?.id
        val sends = sendOption(card)
        val options = card.optionsInOrder.filter { isWhole && !it.isPutOff && (it.id == sends?.id || isOneTap(it, card)) }
            .sortedBy { it.id != main }
            .map { Action(if (it.id == sends?.id) SEND else OPTION + it.id, it.label) }
        val reply = Action(REPLY, "Reply…").takeIf { card.takesReply }
        return (options + listOfNotNull(reply)).take(MOST - listOfNotNull(later).size) + listOfNotNull(later)
    }

    /** The answer a tapped action gives; null when the card cannot be answered that way from its notification. */
    fun answer(action: String, typed: String?, card: RequestForOwner): AnswerRequest? = when (action) {
        REPLY -> typed?.wordsOrNull()?.takeIf { card.takesReply }?.let { card.answer(words = it) }
        LATER -> AnswerRequest.later(card.ref).takeIf { !card.isAboutWho }
        SEND -> sendOption(card)?.let(card::answer)
        else -> card.options.firstOrNull { OPTION + it.id == action && isOneTap(it, card) }?.let(card::answer)
    }
}
