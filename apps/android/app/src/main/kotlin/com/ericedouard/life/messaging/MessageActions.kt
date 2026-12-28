package com.ericedouard.life.messaging

import java.time.Instant

/**
 * Actions available on a long-pressed chat message (`MessageActs.swift`), computed strictly from
 * the message's **own** chat's `ChatTakes` (never a hardcoded list).
 */
sealed interface MessageAct {
    data object Reply : MessageAct
    data object Edit : MessageAct
    /** Confirmation names `windowSeconds` after send; null means no limit. */
    data class Unsend(val windowSeconds: Int?) : MessageAct
    data object Forward : MessageAct
    data object CopyWords : MessageAct
    data object CopyPhoto : MessageAct
    data class Hide(val toHidden: Boolean) : MessageAct
}

/** Quick reaction emojis shown above a long-pressed message (`QuickReactions.swift`). */
data class QuickReactions(val keys: List<String>, val hasMore: Boolean) {
    companion object {
        val USUAL = listOf("❤️", "👍", "👎", "😂", "😮", "😢")

        /**
         * Builds the bar for `takes.reaction` (null if reactions are disabled).
         * Always includes `mine` when set so tapping it takes the reaction back.
         */
        fun of(takes: ChatTakes.Reactions?, mine: String?, mostUsed: List<String> = emptyList()): QuickReactions? {
            if (takes == null || takes is ChatTakes.Reactions.None) return null
            return when (takes) {
                is ChatTakes.Reactions.Only -> {
                    val base = takes.keys.distinct()
                    val keys = if (mine != null && mine !in base) base + mine else base
                    if (keys.isEmpty()) null else QuickReactions(keys, hasMore = false)
                }
                ChatTakes.Reactions.Any -> {
                    val filled = (mostUsed + USUAL).distinct().take(6)
                    val keys = if (mine != null && mine !in filled) filled.dropLast(1) + mine else filled
                    QuickReactions(keys, hasMore = true)
                }
                ChatTakes.Reactions.None -> null
            }
        }
    }
}

/** Outcome of tapping a reaction emoji: either send a new typed reaction card or remove `mine` via `act_in_chat`. */
sealed interface ReactionTap {
    data class React(val card: OwnerComposedMessage) : ReactionTap
    data class Unreact(val act: ChatAct) : ReactionTap
}

/** Decides whether tapping `key` reacts (typed card, never queued) or unreacts (`act_in_chat`). */
fun reactionTap(key: String, mine: String?, chat: ChatRef, message: MessageRef): ReactionTap =
    if (key == mine) ReactionTap.Unreact(ChatAct.unreact(key, chat, message))
    else ReactionTap.React(OwnerComposedMessage.reaction(key, chat, message))

/** Whether a message carries non-blank words of its own. */
val ChatMessage.hasWords: Boolean get() = text.trim().isNotEmpty()

/** Text copied by "Copy": message text, else voice note transcript; null for deleted or blank messages. */
fun ChatMessage.copyableText(): String? {
    if (deleted != null) return null
    return text.takeIf { it.isNotBlank() } ?: voice?.transcript?.takeIf { it.isNotBlank() }
}

/** First present photo file eligible for "Copy photo", or null if deleted/missing. */
fun ChatMessage.copyablePhoto(): ChatMessage.File? {
    if (deleted != null) return null
    return files.firstOrNull { it.kind == "photo" && it.present && it.token != null }
}

/** Whether the owner's own message can be edited right now (`MessageActs.swift:26–29`). */
fun canEditMessage(message: ChatMessage, takes: ChatTakes?, now: Instant): Boolean {
    if (message.deleted != null || message.hidden || message.kind == "call" || message.kind == "system") return false
    if (!message.fromMe || !message.hasWords || message.files.isNotEmpty()) return false
    val window = takes?.edit ?: return false
    if (!window.isOpen(message.at, now)) return false
    val editsUsed = (message.edited?.versions ?: 1) - 1
    return window.maxCount?.let { editsUsed < it } ?: true
}

/** Whether the phone may run outward chat acts (react / unreact / unsend): phone token + reachable only. */
fun canRunChatAct(sendsFromHere: Boolean?, isLifeOutOfReach: Boolean): Boolean =
    sendsFromHere == true && !isLifeOutOfReach

/**
 * Computes the long-press menu acts in order for `message` using its own chat's `takes`.
 * Messages with an unsure unsend NEVER offer Unsend again as if it failed.
 */
fun messageActs(
    message: ChatMessage,
    takes: ChatTakes?,
    now: Instant,
    canAct: Boolean,
    isUnsureUnsend: Boolean = false,
): List<MessageAct> {
    if (message.kind == "call" || message.kind == "system" || message.deleted != null) return emptyList()
    val out = mutableListOf<MessageAct>()
    if (!message.hidden) {
        if (canAct && takes?.reply == true) out += MessageAct.Reply
        if (canAct && canEditMessage(message, takes, now)) out += MessageAct.Edit
        if (canAct && message.fromMe && !isUnsureUnsend) {
            takes?.unsend?.takeIf { it.isOpen(message.at, now) }?.let { out += MessageAct.Unsend(it.maxAgeS) }
        }
        if (canAct && (message.hasWords || message.files.isNotEmpty()) && message.files.all { it.present }) {
            out += MessageAct.Forward
        }
        if (message.copyableText() != null) out += MessageAct.CopyWords
        if (message.copyablePhoto() != null) out += MessageAct.CopyPhoto
    }
    out += MessageAct.Hide(toHidden = !message.hidden)
    return out
}

/** Human-readable confirmation copy naming the unsend time limit (or no limit). */
fun unsendConfirmText(windowSeconds: Int?): String = when {
    windowSeconds == null -> "Remove this message for everyone in the chat?"
    windowSeconds < 120 -> "You can unsend within $windowSeconds seconds of sending. Remove for everyone?"
    windowSeconds < 3600 -> {
        val mins = windowSeconds / 60
        "You can unsend within $mins minute${if (mins == 1) "" else "s"} of sending. Remove for everyone?"
    }
    windowSeconds < 86_400 -> {
        val hours = windowSeconds / 3600
        "You can unsend within $hours hour${if (hours == 1) "" else "s"} of sending. Remove for everyone?"
    }
    else -> {
        val days = windowSeconds / 86_400
        "You can unsend within $days day${if (days == 1) "" else "s"} of sending. Remove for everyone?"
    }
}

/** Swipe-to-reply gesture metrics matching iOS `SwipeToReply.swift` (`armsAt: 60`, `givesAt: 12`, max pull `1.3×`). */
const val SWIPE_REPLY_ARMS_DP = 60f
const val SWIPE_REPLY_GIVES_DP = 12f
const val SWIPE_REPLY_MAX_MULTIPLIER = 1.3f

/** True when a horizontal swipe crossed the reply threshold (only when chat takes replies). */
fun isSwipeReplyTriggered(dragPx: Float, thresholdPx: Float, canReply: Boolean): Boolean =
    canReply && dragPx >= thresholdPx

/** UIScrollView-style rubber band: the further pulled, the less it gives, never past `limit`. */
fun swipeReplyRubberBand(dragPx: Float, limitPx: Float): Float {
    if (dragPx <= 0f || limitPx <= 0f) return 0f
    return limitPx * (1f - 1f / (dragPx * 0.55f / limitPx + 1f))
}

/** Accumulates right-to-left drag distance (negative deltas increase pull; rightward drags clamp at 0). */
fun swipeReplyDrag(currentDragPx: Float, deltaPx: Float): Float =
    (currentDragPx - deltaPx).coerceAtLeast(0f)

/** Pull magnitude (`>= 0`) for a right-to-left swipe on a message bubble. */
fun swipeReplyPull(dragPx: Float, armsAtPx: Float, givesAtPx: Float, canReply: Boolean): Float {
    if (dragPx <= 0f) return 0f
    return if (canReply) dragPx.coerceAtMost(armsAtPx * SWIPE_REPLY_MAX_MULTIPLIER)
    else swipeReplyRubberBand(dragPx, givesAtPx)
}

/** Visual horizontal translation for a right-to-left swipe pull (bubble slides left). */
fun swipeReplyTranslationX(pullPx: Float): Float = -pullPx

/** Reply icon opacity progress in `0f..1f` as the bubble approaches the arm threshold. */
fun swipeReplyProgress(pullPx: Float, armsAtPx: Float): Float =
    if (armsAtPx <= 0f) 0f else (pullPx / armsAtPx).coerceIn(0f, 1f)

/** Smooth reply icon scale: grows `0.5f..0.85f` with pull progress, popping to `1f` once armed. */
fun swipeReplyBadgeScale(progress: Float, isArmed: Boolean): Float =
    if (isArmed) 1f else 0.5f + 0.35f * progress.coerceIn(0f, 1f)

/** Reply icon horizontal offset from the bubble's trailing edge so it tracks smoothly right next to the bubble. */
fun swipeReplyBadgeOffsetX(
    pullPx: Float,
    armsAtPx: Float,
    gapPx: Float,
    iconPx: Float,
    enterTravelPx: Float,
): Float {
    val progress = swipeReplyProgress(pullPx, armsAtPx)
    return (-pullPx + gapPx + iconPx).coerceAtMost(0f) + (1f - progress) * enterTravelPx
}

/** True only on the rising edge when a drag crosses from unarmed to armed (drives one light haptic). */
fun swipeReplyHapticFires(wasArmed: Boolean, isArmed: Boolean): Boolean = !wasArmed && isArmed

/** True when releasing the drag should open the reply composer (never on cancel). */
fun swipeReplyTriggersOnRelease(pullPx: Float, armsAtPx: Float, canReply: Boolean, cancelled: Boolean): Boolean =
    !cancelled && isSwipeReplyTriggered(pullPx, armsAtPx, canReply)

/** Current owner reaction key on `message`, if any. */
fun ChatMessage.myReactionKey(): String? = reactions.firstOrNull { it.mine }?.key
