package com.ericedouard.life.messaging

import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.files.ThreadFile
import java.util.Locale
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.isActive

/**
 * Language rules for Messaging (`ChatLanguage.swift`).
 * All translation runs on the owner's computer via `adapt_message_to_chat_language` — never on-device Google models.
 */
object ChatLanguage {
    /** The chat's primary BCP 47 language code from Life (`chat.languages`), or null when unknown. */
    fun of(chat: PageChat?): String? = chat?.languages?.firstOrNull()?.takeIf { it.isNotBlank() }

    /** Whether `language` differs from all of `ownerLanguages` (base-code comparison, e.g. `"fr-FR"` == `"fr"`). */
    fun isTranslated(language: String?, ownerLanguages: List<String>?): Boolean {
        if (language.isNullOrBlank() || ownerLanguages == null) return false
        val target = base(language)
        if (target.isEmpty()) return false
        return ownerLanguages.map(::base).none { it == target }
    }

    /** True when `words` need no translation (e.g. `"👍"`, `"555"`). */
    fun hasNoLetters(words: String): Boolean = words.none(Char::isLetter)

    /** Whether two BCP 47 codes refer to the same base language (`"fr-FR"` and `"fr"`). */
    fun isSame(one: String, other: String): Boolean = base(one) == base(other)

    /** Human-readable display name for a BCP 47 code (e.g. `"th"` -> `"Thai"`). */
    fun displayName(code: String?): String =
        code?.takeIf { it.isNotBlank() }?.let { Locale.forLanguageTag(it).getDisplayLanguage(Locale.getDefault()).ifBlank { it } }
            ?: "your language"

    private fun base(code: String): String = code.lowercase(Locale.ROOT).substringBefore('-').trim()
}

/** Per-message translation toggle (`MessageTranslationVisibility.swift`). */
enum class MessageTranslationVisibility {
    AUTOMATIC, ORIGINAL, TRANSLATED;

    fun isShown(automatically: Boolean): Boolean = when (this) {
        AUTOMATIC -> automatically
        ORIGINAL -> false
        TRANSLATED -> true
    }

    fun toggled(automatically: Boolean): MessageTranslationVisibility =
        if (isShown(automatically)) ORIGINAL else TRANSLATED
}

/**
 * What the owner is about to send in a language they may not read (`TranslationReview.swift`).
 * Send stays off until every bubble has a matching translation (`isReady`), and `stands(over)` guarantees that
 * what was shown in the review is strictly what goes.
 */
data class TranslationReview(
    val his: String,
    val theirs: String,
    val channel: String?,
    val indices: List<Int>,
    val bubbles: List<ComposerBubble>,
    val count: Int,
    val failure: String? = null,
) {
    val isReady: Boolean get() = bubbles.all { it.outgoing(isTranslated = true) != null }
    val differs: Boolean get() = bubbles.any { it.differs != null }

    /** True only when every bubble is ready AND the live composer bubbles still match the reviewed ones exactly. */
    fun stands(over: List<ComposerBubble>): Boolean =
        isReady &&
            over.size == count &&
            indices.all { it in over.indices } &&
            bubbles == indices.map { over[it] }
}

/** Indices of bubbles that require translation before sending. */
fun bubbleIndicesToTranslate(
    bubbles: List<ComposerBubble>,
    language: String?,
    isTranslatedChat: Boolean,
    sendsAsTyped: Boolean,
): List<Int> {
    if (!isTranslatedChat || sendsAsTyped || language.isNullOrBlank()) return emptyList()
    return bubbles.indices.filter { i ->
        val bubble = bubbles[i]
        if (bubble.words.isBlank() || ChatLanguage.hasNoLetters(bubble.words)) false
        else if (bubble.translatedFrom == bubble.words) bubble.translated != bubble.words
        else true
    }
}

/**
 * Translates each bubble whose words changed since its last translation (`ComposerStore.translate`).
 * Drops stale results whenever a bubble's words changed, the coroutine was cancelled, or the pairing moved.
 * Returns the error message on failure, or null when complete/cancelled.
 */
suspend fun translateComposerBubbles(
    readBubbles: () -> List<ComposerBubble>,
    writeBubble: (index: Int, updated: ComposerBubble) -> Unit,
    readPairingId: () -> String?,
    translate: suspend (String) -> TranslatedText,
): String? {
    val expectedPairing = readPairingId() ?: return "Not paired with your computer."
    val snapshot = readBubbles()
    for ((index, bubble) in snapshot.withIndex()) {
        if (bubble.words.isBlank() || bubble.translatedFrom == bubble.words) continue
        val made = if (ChatLanguage.hasNoLetters(bubble.words)) {
            TranslatedText(text = bubble.words, back = bubble.words)
        } else {
            try {
                translate(bubble.words)
            } catch (e: CancellationException) {
                throw e
            } catch (e: LifeError) {
                return if (!currentCoroutineContext().isActive) null else e.reason
            }
        }
        if (!currentCoroutineContext().isActive || readPairingId() != expectedPairing) return null
        val live = readBubbles()
        // Drop result if the bubble's words changed while the computer was translating.
        if (index !in live.indices || live[index].words != bubble.words) continue
        writeBubble(
            index,
            live[index].copy(
                translated = made.text,
                translatedFrom = bubble.words,
                backTranslation = made.back,
                differs = made.differs,
            ),
        )
    }
    return null
}

/**
 * Confirms a reviewed translated send against current reach, `review.stands(over)`, and full card safeguards
 * (`ChatComposerRules.canSendCard`, including required `seenUpTo`) before consuming `capturedSlot`.
 */
fun consumeReviewedTranslatedSend(
    store: ComposerStore<ThreadFile>,
    pageTarget: ChatPageTarget,
    review: TranslationReview,
    sendsAsTyped: Boolean,
    targetChat: ChatRef,
    isLifeOutOfReach: Boolean,
    sendsFromHere: Boolean?,
    networks: List<ListedNetwork>,
    newest: MessageRef?,
    files: List<ThreadFile> = emptyList(),
    capturedTrayIds: List<String> = emptyList(),
    readLiveTrayIds: () -> List<String> = { emptyList() },
    consumeTray: () -> Unit = {},
): OwnerComposedMessage? {
    if (sendsAsTyped) return null
    if (!MessagingReach.canSend(isLifeOutOfReach, sendsFromHere, networks, targetChat.source)) return null
    val liveSlot = store[pageTarget]
    if (!review.stands(over = liveSlot.bubbles)) return null
    val finalCard = liveSlot.ownerComposedMessage(
        into = targetChat,
        isTranslated = true,
        files = files,
        newest = newest,
    )
    if (!ChatComposerRules.canSendCard(finalCard)) return null
    return tryConsumeSendSlot(
        store = store,
        pageTarget = pageTarget,
        capturedSlot = liveSlot,
        card = finalCard,
        capturedTrayIds = capturedTrayIds,
        readLiveTrayIds = readLiveTrayIds,
        consumeTray = consumeTray,
    )
}

/**
 * Applies a "Better wording" result ONLY if the composer still holds the exact `askedWords` and `expectedPairing`.
 * Returns true if applied, false if dropped as stale.
 */
fun applyBetterWording(
    askedWords: String,
    expectedPairing: String?,
    currentPairing: String?,
    currentWords: String,
    result: TranslatedText,
    apply: (ComposerBubble) -> Unit,
): Boolean {
    if (expectedPairing == null || currentPairing != expectedPairing) return false
    if (currentWords != askedWords) return false
    apply(
        ComposerBubble(
            words = result.text,
            translated = result.text,
            translatedFrom = result.text,
            backTranslation = result.back,
            differs = result.differs,
        ),
    )
    return true
}
