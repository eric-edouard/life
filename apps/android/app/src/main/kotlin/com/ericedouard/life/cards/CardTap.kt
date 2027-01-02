package com.ericedouard.life.cards

import android.net.Uri
import com.ericedouard.life.answers.AnswerRequest
import com.ericedouard.life.answers.Answers
import com.ericedouard.life.answers.CardNotices
import com.ericedouard.life.answers.CardNotification
import com.ericedouard.life.answers.CardsSnapshot
import com.ericedouard.life.answers.DraftReadyNotification
import com.ericedouard.life.answers.HisClock
import com.ericedouard.life.answers.SaidOutcome
import com.ericedouard.life.answers.notificationOutcome
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.connector.attempt
import kotlinx.coroutines.delay

/** A button tapped on a card's notification: under which pairing it was made, and the version of the card it showed. */
data class CardTap(val pairingId: String, val ref: String, val version: String, val action: String) {
    companion object {
        const val WORDS = "words"
    }
}

/** All a tap is, in its intent's address: two taps never share one, so none is ever answered with another's version. */
val CardTap.uri: Uri
    get() = Uri.Builder().scheme("life-card").authority("tap").appendPath(pairingId).appendPath(ref).appendPath(version).appendPath(action).build()

fun CardTap.Companion.of(uri: Uri): CardTap? =
    uri.pathSegments.takeIf { uri.scheme == "life-card" && it.size == 4 }?.let { (pairingId, ref, version, action) -> CardTap(pairingId, ref, version, action) }

/**
 * Whether the phone is unlocked, or is so within three seconds: a button tapped on the lock screen reaches the app as his PIN
 * is taken, before Android's lock is gone.
 */
internal suspend fun isUnlockedSoon(isLocked: () -> Boolean, pause: suspend (Long) -> Unit = { delay(it) }): Boolean {
    repeat(30) {
        if (!isLocked()) return true
        pause(100)
    }
    return !isLocked()
}

/**
 * Answers a card from its notification: reads it again, and answers only the very version it showed, through `Answers`,
 * once. How it went takes the notification's place. Used from the app's main thread.
 */
class CardTaps(
    private val answers: Answers,
    private val pairing: () -> String?,
    private val read: suspend () -> CardsSnapshot,
    private val notices: CardNotices,
    private val clock: () -> HisClock,
    private val isLocked: () -> Boolean,
    private val pause: suspend (Long) -> Unit = { delay(it) },
) {
    /** Cards whose tap is under way: a second one does nothing. */
    private val busy = mutableSetOf<String>()

    suspend fun answer(tap: CardTap, typed: String? = null) {
        // Another pairing's notification does nothing, whatever it says.
        if (pairing() != tap.pairingId || !busy.add(tap.ref)) return
        try {
            val isSend = tap.action == CardNotification.SEND
            val keptDraft = if (isSend) notices.draftReadyKept(tap.ref) else null
            // His words are never lost with an answer that did not go.
            val his = typed?.let { "\nYou wrote: “$it”" }.orEmpty()
            // Stands if the phone ends the app meanwhile, so it says where to look, never how it went.
            notices.say(tap.ref, SaidOutcome(if (isSend) "Sending…" else "Answering…", "Open Life to see how it went.$his"), isUnderWay = true)
            val outcome = outcome(tap, typed, keptDraft, notDone = if (isSend) "Not sent." else "Not done", his)
            if (pairing() == tap.pairingId) notices.say(tap.ref, outcome)
        } finally {
            busy -= tap.ref
        }
    }

    private suspend fun outcome(
        tap: CardTap,
        typed: String?,
        keptDraft: DraftReadyNotification.Kept?,
        notDone: String,
        his: String,
    ): SaidOutcome {
        fun not(why: String) = SaidOutcome(notDone, why + his)
        // Android's own shade asks for the unlocked phone; an app he lets read his notifications can press their buttons without it.
        if (tap.action != CardNotification.LATER && !isUnlockedSoon(isLocked, pause)) return not("Unlock your phone, then open Life to answer it.")
        val page = attempt { read() }.getOrElse {
            return not("${(it as? LifeError)?.reason ?: "Your computer isn’t answering."} Open Life to try again.")
        }
        if (pairing() != tap.pairingId) return not("")
        answers.reached()
        val card = page.card(tap.ref)?.takeIf { it.isAnswerable }?.card ?: return not("It no longer waits for you. Open Life to see it.")
        if (tap.action != CardNotification.LATER && card.cardVersion != tap.version) return not("It changed. Open Life to answer it.")
        if (tap.action == CardNotification.SEND && keptDraft != null) {
            if (!keptDraft.isSendable) return not(DraftReadyNotification.CHANGED)
            DraftReadyNotification.refusal(card, keptDraft)?.let { return not(it) }
        }
        val request = CardNotification.answer(tap.action, typed, card) ?: return not("Open Life to answer it.")
        val job = if (request == AnswerRequest.later(card.ref)) answers.tell(request) else answers.answer(request, card, CardNotification.DRAWN)
        job?.join()
        val state = answers.states.value[card.ref]?.takeIf { job != null && answers.answerGiven(card.ref) == request }
            ?: return SaidOutcome("Not sure.", "Open Life to check ${card.title} before trying again.$his")
        val said = state.notificationOutcome(card, request, clock())
        return if (said.word in listOf("Not done", "Not sure.")) said.copy(line = said.line + his) else said
    }
}
