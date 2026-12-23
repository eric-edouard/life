package com.ericedouard.life.answers

import com.ericedouard.life.answers.RequestForOwner.DoneSeenBy
import com.ericedouard.life.answers.RequestForOwner.Option
import kotlinx.serialization.Serializable

/** What a card's notification may answer, and what it keeps to answer safely: decisions alone. Its words and its drawing
 * are the notifications milestone's. */
object CardNotification {
    const val SEND = "send"
    const val REPLY = "reply"
    const val EDIT = "edit"
    const val LATER = AnswerRequest.LATER
    private const val OPTION = "option:"
    private const val MOST = 4

    /** Where a notification keeps the card (JSON), or a chat draft's ids alone, with the version it showed. */
    const val CARD = "requestForOwner"
    const val VERSION = "requestForOwnerVersion"
    const val DRAFT_READY = "draftReady"

    /** The digest of the messages shown, and whether its Send can answer the card: never the words, nor to whom. */
    @Serializable data class DraftReady(val digest: String, val isSendable: Boolean)

    data class Action(val id: String, val label: String, val icon: AnswerIcon? = null)

    private val send = Action(SEND, "Send", AnswerIcon.SEND)
    private val later = Action(LATER, "Later", AnswerIcon.LATER)

    /** What to keep of `card`, whose JSON is `json`. */
    fun kept(card: RequestForOwner, json: String): Map<String, String> {
        val words = card.draft?.let(::wordsShown).orEmpty()
        val what = if (words.isEmpty()) CARD to json
        else DRAFT_READY to wireJson.encodeToString(DraftReady(digest(words), sendOption(card) != null))
        return mapOf(what, VERSION to card.cardVersion)
    }

    /** A chat draft's messages; none for a mail, a reaction, a reply or files, whose notification would not show all it sends. */
    private fun wordsShown(draft: Draft): List<String> =
        if (draft.isMail || draft.reaction != null || draft.quoted != null || draft.files.isNotEmpty()) emptyList() else draft.bubbleWords

    /** Each message with its length, so no two lists of them read the same. */
    private fun digest(bubbles: List<String>): String = sha256(bubbles.joinToString("") { "${it.toByteArray().size}:$it" })

    private fun draftReady(kept: Map<String, String>): DraftReady? =
        kept[DRAFT_READY]?.let { runCatching { wireJson.decodeFromString<DraftReady>(it) }.getOrNull() }

    /** Why the card read again cannot be answered from its notification: its words are not the ones shown, or what it
     * kept proves nothing. Null when it can, or kept no digest. */
    fun refusal(card: RequestForOwner, kept: Map<String, String>): String? {
        if (DRAFT_READY !in kept) return null
        val isSame = draftReady(kept)?.digest == digest(card.draft?.let(::wordsShown).orEmpty())
        return if (isSame) null else "That draft changed. Open the chat"
    }

    /** His answer bound to what the notification showed: one naming a version names that one, never the one read again;
     * null (open the card) when it kept none. */
    fun bound(answer: AnswerRequest, kept: Map<String, String>): AnswerRequest? =
        if (answer.cardVersion == null) answer
        else kept[VERSION]?.ifEmpty { null }?.let { answer.copy(cardVersion = it) }

    /** Needs nothing more than the tap, and acts on nothing outward. His word that a step is done waits for its Undo in
     * the app, a hand-over hands a goal only the card shows, and a check of him or of his bank runs in the app. */
    fun isOneTap(option: Option, card: RequestForOwner): Boolean =
        (!card.multiSelect || option.plainNo) && card.group != RequestForOwnerGroup.VOICE && option.takes == null &&
            !option.outgoing && option.ends == null && !option.signsIn && !option.verifiesOwner && !option.unlocksHost &&
            !option.showsComputer && (!option.looks || card.doneSeenBy == DoneSeenBy.ACCESS) &&
            !card.isHandOver(option) && !card.createsOrganizationBySheet(option)

    /** Never on a card that asks who its recipient is, nor while its draft is redone. */
    private fun sendOption(card: RequestForOwner): Option? = card.options.firstOrNull {
        it.outgoing && it.takes == null && card.draft != null && card.draft.replacesMessage == null && !card.isRecipientGuessed && !card.isRedoing && card.wroteSince == null
    }

    /** At most four: the main option first (never another in its place), the other one-tap ones, his own words, Later. */
    fun actions(card: RequestForOwner): List<Action> {
        val trailing = listOfNotNull(Action(REPLY, "Reply…").takeIf { card.takesOwnWords }, later.takeIf { !card.isAboutWho })
        val main = card.recommended ?: card.filled?.id
        val sends = sendOption(card)
        val options = card.optionsInOrder.filter { !it.isPutOff && (it.id == sends?.id || isOneTap(it, card)) }
            .sortedBy { it.id != main }
        return options.take(MOST - trailing.size).map {
            if (it.id == sends?.id) Action(SEND, it.label, AnswerIcon.SEND) else Action(OPTION + it.id, it.label, it.icon)
        } + trailing
    }

    /** The expanded notification's actions, from what it kept; null when it kept no card, so its own stay. */
    fun expandedActions(kept: Map<String, String>): List<Action>? {
        if (DRAFT_READY in kept) return listOfNotNull(send.takeIf { draftReady(kept)?.isSendable == true }, Action(EDIT, "Edit…"), later)
        return kept[CARD]?.let { runCatching { wireJson.decodeFromString<RequestForOwner>(it) }.getOrNull() }?.let(::actions)
    }

    /** The answer a tapped action gives; null when the card cannot be answered that way from its notification. */
    fun answer(action: String, typed: String?, card: RequestForOwner): AnswerRequest? = when (action) {
        REPLY -> typed?.wordsOrNull()?.takeIf { card.takesOwnWords }?.let { card.answer(words = it) }
        LATER -> AnswerRequest.later(card.ref).takeIf { !card.isAboutWho }
        SEND -> sendOption(card)?.let(card::answer)
        else -> card.options.firstOrNull { OPTION + it.id == action && isOneTap(it, card) }?.let(card::answer)
    }
}
