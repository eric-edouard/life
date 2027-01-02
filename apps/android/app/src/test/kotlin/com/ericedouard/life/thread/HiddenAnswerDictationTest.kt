package com.ericedouard.life.thread

import androidx.compose.foundation.text.input.setTextAndPlaceCursorAtEnd
import com.ericedouard.life.answers.ActionFailure
import com.ericedouard.life.answers.ActionProof
import com.ericedouard.life.answers.ActionState
import com.ericedouard.life.answers.AnswerRequest
import com.ericedouard.life.answers.AnswerResult
import com.ericedouard.life.answers.CardAnswer
import com.ericedouard.life.answers.DraftEditStore
import com.ericedouard.life.dictation.ComposerOwner
import com.ericedouard.life.dictation.Dictation
import com.ericedouard.life.dictation.DictationHost
import com.ericedouard.life.dictation.DictationRecoveryStore
import com.ericedouard.life.dictation.DictationRun
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

/** He dictates "Something else", then taps Choose calendar before the words are written (the iPhone's `MissingCalendarTests`). */
class HiddenAnswerDictationTest {
    @get:Rule val temp = TemporaryFolder()

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
    private val written = CompletableDeferred<Dictation.Written>()
    private val engine = Dictation(
        scope = scope,
        begin = { DictationRun(level = { 0f }, finish = { byteArrayOf(1, 2, 3) }) },
        transcribe = { written.await() },
        isPermissionRefused = { false },
        sampleEveryMs = Long.MAX_VALUE,
    )
    private val host = DictationHost(engine, scope) {}
    private val fields = AnswerFields()
    private val edits = DraftEditStore(onDropAnswerTargets = fields::drop, onMoveAnswerTargets = fields::move)
    private val before = CardAnswer("dec_row", "v1", null, "Something else", "Rowing class", null)
    private val after = before.copy(cardVersion = "version-2")

    @After fun stop() = scope.cancel()

    private fun words(answer: CardAnswer) = fields.of(answer.target, edits).text.toString()

    private fun type(answer: CardAnswer, words: String) {
        fields.of(answer.target, edits).setTextAndPlaceCursorAtEnd(words)
        edits.setAnswerWords(answer.target, words)
    }

    /** Talking into the answer, Send tapped, then the calendar's setting opens: the answer closes as its page is covered. */
    private fun leaveWhileWriting(typed: String = "") {
        edits.openAnswer(before)
        if (typed.isNotEmpty()) type(before, typed)
        host.focus(ComposerOwner.Thread, before.target, before.target)
        engine.start()
        engine.send(before.target)
        edits.choosesCalendar(before.ref, before.cardVersion)
        edits.closeAnswer()
        host.focus(ComposerOwner.Thread, "thread", "thread")
    }

    private fun wordsLand() {
        written.complete(Dictation.Written("Ask the coach first"))
        val landed = engine.state.value.landed!!
        assertEquals(before.target, landed.recoveryTarget)
        engine.consumeAside(landed, "thread", "", { error("never the thread's") }, { fields.of(it, edits) })
        assertFalse("only his tap answers", engine.shouldSend(landed, Dictation.Target.Composer))
        assertFalse("taken once", engine.claimLanded(landed))
    }

    private fun cardBecomes(version: String, hasCalendar: Boolean = true) =
        edits.cardVersionChanged(before.ref, version, hasCalendar)

    @Test fun wordsLandedBeforeTheNewVersionFollowIt() {
        leaveWhileWriting()
        wordsLand()
        cardBecomes("version-2")
        assertEquals("Ask the coach first", words(after))
        assertNull("nothing opens or answers by itself", edits.answer)
    }

    @Test fun wordsLandingAfterTheNewVersionReachIt() {
        leaveWhileWriting(typed = "Not yet.")
        cardBecomes("version-2")
        wordsLand()
        assertEquals("Not yet. Ask the coach first", words(after))
        assertNull(edits.answer)
    }

    @Test fun wordsLandInTheAnswerHeOpenedAgain() {
        leaveWhileWriting()
        cardBecomes("version-2")
        edits.openAnswer(after)
        val shown = fields.of(after.target, edits)
        wordsLand()
        assertEquals("Ask the coach first", shown.text.toString())
        assertEquals(after, edits.answer)
    }

    @Test fun wordsHeClearedStayCleared() {
        type(after, "From an earlier look")
        edits.openAnswer(before)
        type(before, "Ask the coach first")
        // The field is his last word: its copy follows a moment later.
        fields.of(before.target, edits).setTextAndPlaceCursorAtEnd("")
        edits.choosesCalendar(before.ref, before.cardVersion)
        cardBecomes("version-2")
        assertEquals("", words(after))
    }

    @Test fun wordsNeverReachAnotherChangeOfTheCard() {
        leaveWhileWriting()
        cardBecomes("version-2", hasCalendar = false)
        wordsLand()
        assertEquals("", words(after))
        cardBecomes("version-3")
        assertEquals("", words(before.copy(cardVersion = "version-3")))
    }

    @Test fun wordsSaidForAVersionSinceReplacedStayWithTheirs() {
        leaveWhileWriting()
        cardBecomes("version-2")
        cardBecomes("version-3")
        wordsLand()
        for (answer in listOf(after, after.copy(cardVersion = "version-3"), after.copy(ref = "dec_other")))
            assertEquals(answer.target, "", words(answer))
        assertEquals("Ask the coach first", words(before))
    }

    @Test fun aNewPairingOrDiscardEndsTheMove() {
        for (end in listOf<() -> Unit>(edits::startOver, { edits.forget(before.ref) })) {
            edits.choosesCalendar(before.ref, before.cardVersion)
            cardBecomes("version-2")
            end()
            fields.of(before.target, edits).setTextAndPlaceCursorAtEnd("Late")
            assertEquals("", words(after))
            fields.drop { true }
        }
    }

    private val recovery by lazy { DictationRecoveryStore(temp.newFolder()) }

    private fun save(id: String, target: String, at: Long) =
        recovery.begin(target, at, id).pcmFile.writeBytes(byteArrayOf(1, 2, 3))

    /** A page he comes back to after the setting: nothing of the failure is left but its saved recording. */
    private fun fieldOf(answer: CardAnswer): Dictation {
        val engine = Dictation(
            scope = scope,
            begin = { error("no recording") },
            transcribe = { Dictation.Written("Ask the coach first") },
            isPermissionRefused = { false },
            recoveryStore = recovery,
        ).apply {
            configure(Dictation.Target.Composer, suspending = false)
            earlierRecoveryTarget = edits::earlierAnswerTarget
        }
        DictationHost(engine, scope, Dispatchers.Unconfined).focus(ComposerOwner.Ask(answer.ref, answer.ref), answer.target, answer.target)
        return engine
    }

    @Test fun aFailedRecordingIsTriedAgainOnTheVersionTheCalendarMade() {
        save("said", before.target, System.currentTimeMillis())
        edits.choosesCalendar(before.ref, before.cardVersion)
        cardBecomes("version-2")

        assertNull("another answer", fieldOf(after.copy(option = "ask")).state.value.problem)
        val field = fieldOf(after)
        assertEquals("said", field.state.value.activeRecoveryId)
        assertNull("only his tap tries it", field.state.value.landed)
        field.fix {}
        val landed = field.state.value.landed!!
        assertEquals("Ask the coach first", landed.words)
        assertEquals(after.target, landed.recoveryTarget)
        assertFalse(field.shouldSend(landed))

        cardBecomes("version-3")
        assertNull("another change", fieldOf(after.copy(cardVersion = "version-3")).state.value.problem)
    }

    @Test fun discardingItClearsWhatWasSaidBeforeTheCalendar() {
        val now = System.currentTimeMillis()
        save("older", before.target, now - 1_000)
        save("newer", before.target, now)
        save("other", before.copy(option = "ask").target, now)
        edits.choosesCalendar(before.ref, before.cardVersion)
        cardBecomes("version-2")

        fieldOf(after).cancel()
        assertEquals(listOf("other"), recovery.pending().map { it.id })
    }

    @Test fun wordsLandingOnceAnsweredAreNotThereAfterUndo() {
        val no = AnswerRequest("dec_row", listOf("no"), cardVersion = "version-2")
        val took = ActionState.Succeeded(ActionProof.Answered(AnswerResult(ref = "dec_row", kind = "answered")))
        leaveWhileWriting(typed = "Not yet.")
        cardBecomes("version-2")
        // Refused, or put off: the card still waits for him, and his words still reach it.
        edits.answerEnded(no, ActionState.Failed(ActionFailure("No", isRetryAllowed = true)))
        edits.answerEnded(AnswerRequest.later("dec_row"), took)
        assertEquals(before.target, edits.earlierAnswerTarget(after.target))

        edits.answerEnded(no, took)
        wordsLand()
        assertEquals("what he had written stays", "Not yet.", words(after))
    }
}
