package com.ericedouard.life.answers

import com.ericedouard.life.answers.RequestForOwner.DoneSeenBy
import com.ericedouard.life.answers.RequestForOwner.Option
import java.security.MessageDigest

/** A draft-ready notification's identity, wording and digest rules (Swift `DraftReadyNotification.swift`). */
object DraftReadyNotification {
    const val CHANGED = "That draft changed. Open the chat"
    const val KEPT_KEY = "draftReady"

    /** What a draft-ready notification keeps on disk: the bubbles' SHA-256 digest and whether Send may answer it. */
    data class Kept(val digest: String, val isSendable: Boolean)

    /** A chat draft's words, one per bubble; empty for mail, reaction, reply, edit or files (an ordinary card). */
    fun wordsOf(draft: Draft): List<String> =
        if (draft.replacesMessage == null && !draft.isMail && draft.reaction == null && draft.quoted == null && draft.files.isEmpty()) {
            draft.bubbleWords
        } else {
            emptyList()
        }

    /** SHA-256 hex over the bubbles in order, each framed `<utf8ByteCount>:<text>` so splits never collide. */
    fun digest(bubbles: List<String>): String {
        val joined = bubbles.joinToString("") { "${it.encodeToByteArray().size}:$it" }
        val bytes = MessageDigest.getInstance("SHA-256").digest(joined.encodeToByteArray())
        return bytes.joinToString("") { "%02x".format(it) }
    }

    fun isUnchanged(bubbles: List<String>, kept: Kept): Boolean = digest(bubbles) == kept.digest

    fun title(to: String): String = "Draft for $to is ready"

    /** Custom wording cannot displace the recipient from the start of a sendable preview. */
    fun title(own: String, over: String, to: String): String =
        if (own.startsWith(over)) own else "$to · $own"

    /** Reads the recipient back from `title(to:)`; null for any other title. */
    fun nameInTitle(title: String): String? {
        val prefix = "Draft for "
        val suffix = " is ready"
        if (!title.startsWith(prefix) || !title.endsWith(suffix) || title.length <= prefix.length + suffix.length) return null
        return title.removePrefix(prefix).removeSuffix(suffix)
    }

    fun body(bubbles: List<String>): String = bubbles.joinToString("\n")

    /** Null when `card` matches `kept`; else `CHANGED`. */
    fun refusal(card: RequestForOwner, kept: Kept?): String? {
        if (kept == null) return CHANGED
        val words = card.draft?.let(::wordsOf).orEmpty()
        return if (isUnchanged(words, kept)) null else CHANGED
    }
}

/** A card's notification (the iPhone's `OwnerRequestNotification`, `DraftReadyNotification`): its words, what it may
 * answer, and the answer a tap on it gives. It draws and sends nothing: `cards/` does, through `Answers`. */
object CardNotification {
    const val SEND = "send"
    const val REPLY = "reply"
    const val FIX = "fix"
    const val LATER = AnswerRequest.LATER
    const val TRUNCATED_NOTICE = "Open Life to read it whole."
    const val PROOF_REVIEW_NOTICE = "Open Life to review attached files."
    private const val OPTION = "option:"
    private const val TITLE_LIMIT = 40
    private const val SUBTITLE_LIMIT = 40
    private const val BODY_LIMIT = 110

    /** Android shows three buttons, never a fourth. */
    private const val MOST = 3

    /** The draft's fields `body` writes whole. Files are not among them: a name is not the file. */
    val DRAWN = setOf(
        "to", "channel", "text", "bubbles", "from", "cc", "subject", "reaction", "mentions",
        "quoted", "quoted.sender", "quoted.subject", "quoted.text", "quoted.file",
    )

    data class Action(val id: String, val label: String)

    /** Whether `card` is a plain chat draft ready notification (no mail, reaction, quote, edit or files). */
    fun isDraftReady(card: RequestForOwner): Boolean =
        !card.isPurchase && card.draft != null && card.reviewFiles.isEmpty() && DraftReadyNotification.wordsOf(card.draft).isNotEmpty()

    /** The digest kept on disk for a draft-ready card; null for any other card. */
    fun draftReadyKept(card: RequestForOwner): DraftReadyNotification.Kept? {
        val draft = card.draft ?: return null
        if (card.reviewFiles.isNotEmpty()) return null
        val words = DraftReadyNotification.wordsOf(draft)
        if (words.isEmpty()) return null
        return DraftReadyNotification.Kept(
            digest = DraftReadyNotification.digest(words),
            isSendable = sendOption(card) != null,
        )
    }

    // Its words

    fun title(card: RequestForOwner): String {
        val draft = card.draft
        if (draft == null || !isDraftReady(card)) return if (card.isBrokenSetup) clipped(card.title, TITLE_LIMIT) else card.title
        return DraftReadyNotification.title(DraftDestination.shownName(draft.to, card.isRecipientGuessed))
    }

    /** Applies custom wording without displacing the recipient from the start of a draft-ready preview. */
    fun displayTitle(card: RequestForOwner, wordedTitle: String?): String {
        val usual = title(card)
        if (wordedTitle.isNullOrBlank() || !isDraftReady(card)) return usual
        val draft = card.draft ?: return usual
        return DraftReadyNotification.title(wordedTitle, over = usual, to = DraftDestination.shownName(draft.to, card.isRecipientGuessed))
    }

    /** Who asks (Life itself goes without saying), the matter, and until when. Empty for broken setup. */
    fun subtitle(card: RequestForOwner, clock: HisClock): String {
        if (card.isBrokenSetup) return ""
        val text = listOfNotNull(card.asker.takeUnless { it.equals("life", ignoreCase = true) }, card.matter?.name, card.deadline?.let(clock::deadline))
            .joinToString(" · ")
        return clipped(text, SUBTITLE_LIMIT)
    }

    /** All he answers from it: the draft whole, else the question and what he needs in hand. */
    fun body(card: RequestForOwner): String = when {
        card.isBrokenSetup -> clipped(card.question, BODY_LIMIT)
        card.draft != null -> drafted(card.draft, card.isRecipientGuessed)
        else -> (listOf(card.question) + card.needs.map { it.line } + listOfNotNull(needsFoot(card))).joinToString("\n")
    }

    /** One muted line on what a tap leads to (calendar add or bank watch), matching Swift `RequestForOwner.needsFoot`. */
    fun needsFoot(card: RequestForOwner): String? = when {
        card.options.any { it.adds } -> "Add blocks busy time with popup reminders. No guests or email."
        card.doneSeenBy == DoneSeenBy.PAYMENT ->
            card.doneSeen?.line?.takeIf { card.doneSeen.state == RequestForOwner.DoneSeen.State.MAYBE }
                ?: "I watch your bank and close this when the transfer shows."
        else -> null
    }

    /** The one person or organization this card directly concerns (C165); never owner, never who-question or sign-in. */
    fun concernedParty(card: RequestForOwner): Party? {
        if (card.isAboutWho || card.isSignIn) return null
        val party = when {
            card.draft != null ->
                if (!card.isRecipientGuessed && card.networkIdentity?.isPartyGuessed != true) card.networkIdentity?.party else null
            card.isPayment -> card.namedPayee
            else -> null
        }
        return party?.takeIf { !it.isOwner }
    }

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
    private val RequestForOwner.isForTheCard get() = isPurchase || isSignIn || isAdmin || options.any { it.verifiesOwner || it.signsIn || it.runsAdmin || it.unlocksHost }

    /** Needs nothing more than the tap, and acts on nothing outward. His word that a step is done waits for its Undo in
     * the app, a hand-over hands a goal only the card shows, and a check of him or of his bank runs in the app. */
    fun isOneTap(option: Option, card: RequestForOwner): Boolean =
        !card.isForTheCard && !card.isBrokenSetup && (!card.multiSelect || option.plainNo) && card.group != RequestForOwnerGroup.VOICE &&
            option.takes == null && !option.outgoing && option.ends == null && !option.showsComputer && !option.adds &&
            !(card.asker == "life" && option.id == "open_encryption") &&
            !card.requiresProofReview(option) &&
            (!option.looks || card.doneSeenBy == DoneSeenBy.ACCESS) &&
            !card.isHandOver(option) && !card.createsOrganizationBySheet(option)

    /** Sends the draft `body` shows, on the tap alone: one that needs a check of him, or shows less than it sends, waits for the card,
     * as does one that someone's message stopped (`blockedBy`, shown in the app alone). */
    private fun sendOption(card: RequestForOwner): Option? = card.options.firstOrNull {
        it.outgoing && it.takes == null && !card.isForTheCard && !card.isBrokenSetup && !it.showsComputer &&
            // Its button could not say when it goes.
            card.sendAt == null && card.scheduledFor == null &&
            !card.multiSelect && card.blockedBy == null && card.draft != null && card.draft.replacesMessage == null &&
            !card.requiresProofReview(it) && card.canSend(DRAWN)
    }

    private val RequestForOwner.takesReply get() = takesOwnWords && !isForTheCard && !isBrokenSetup

    /** The main option first (never another in its place), the other one-tap ones, his own words when there is room, Later.
     * `isWhole`: the notification shows all of `body`; else he answers its words on the card. */
    fun actions(card: RequestForOwner, isWhole: Boolean = true): List<Action> {
        if (card.isPurchase) return emptyList()
        if (card.isBrokenSetup) return listOf(Action(FIX, "Fix it"))
        val later = Action(LATER, "Later").takeIf { card.takesLater }
        val main = card.recommended ?: card.filled?.id
        val sends = sendOption(card)
        val options = card.optionsInOrder.filter { isWhole && !it.isPutOff && (it.id == sends?.id || isOneTap(it, card)) }
            .sortedBy { it.id != main }
            .map { Action(if (it.id == sends?.id) SEND else OPTION + it.id, it.label) }
        val reply = Action(REPLY, "Reply…").takeIf { card.takesReply }
        return (options + listOfNotNull(reply)).take(MOST - listOfNotNull(later).size) + listOfNotNull(later)
    }

    /** Line shown under the expanded body when text was cut, proof review is required, or actions did not fit in 3 buttons. */
    fun summary(card: RequestForOwner, isWhole: Boolean = true): String? {
        if (!isWhole) return TRUNCATED_NOTICE
        if (card.reviewFiles.isNotEmpty() && card.options.any { card.requiresProofReview(it) }) {
            return PROOF_REVIEW_NOTICE
        }
        return onlyInLife(card, isWhole = true)
    }

    /** What can only be done inside Life: omitted options, own words or Later. Null when every action is a button. */
    fun onlyInLife(card: RequestForOwner, isWhole: Boolean = true): String? {
        if (card.isPurchase) return "Answer on your phone"
        if (card.isBrokenSetup) return null
        if (card.multiSelect) return "Pick several in Life"
        val buttons = actions(card, isWhole).map { it.id }.toSet()
        val sends = sendOption(card)
        val names = card.optionsInOrder.filter {
            (!it.isPutOff || !card.takesLater) && (OPTION + it.id) !in buttons && !(SEND in buttons && it.id == sends?.id)
        }.map { it.label }.toMutableList()
        val needsWords = card.takesReply && REPLY !in buttons
        if (needsWords) names += "your own words"
        if (card.takesLater && LATER !in buttons) names += if (needsWords) "or later" else "later"
        return if (names.isEmpty()) null else "In Life: " + names.joinToString(", ")
    }

    /** The answer a tapped action gives; null when the card cannot be answered that way from its notification. */
    fun answer(action: String, typed: String?, card: RequestForOwner): AnswerRequest? = when (action) {
        FIX -> null
        REPLY -> typed?.wordsOrNull()?.takeIf { card.takesReply }?.let { card.answer(words = it) }
        LATER -> AnswerRequest.later(card.ref).takeIf { card.takesLater && !card.isPurchase && !card.isBrokenSetup }
        SEND -> sendOption(card)?.let(card::answer)
        else -> card.options.firstOrNull { OPTION + it.id == action && isOneTap(it, card) }?.let(card::answer)
    }

    /** `text` on one line, cut at a word to at most `limit` characters with "…". */
    internal fun clipped(text: String, limit: Int): String {
        val line = text.split('\n', '\r').filter { it.isNotBlank() }.joinToString(" ") { it.trim() }
        if (line.length <= limit) return line
        val head = line.take(limit - 1)
        val cut = head.lastIndexOf(' ').takeIf { it > 0 }?.let { head.take(it) } ?: head
        return "${cut.trimEnd()}…"
    }
}
