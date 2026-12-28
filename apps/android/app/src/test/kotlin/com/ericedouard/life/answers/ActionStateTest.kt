package com.ericedouard.life.answers

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.Instant

/** The iPhone's `ActionStateTests` and `ActionBookTests`. */
class ActionStateTest {
    private fun ids(state: ActionState) = state.steps.map { it.id }
    private fun passed(state: ActionState) = state.steps.map { it.passedAt != null }
    private fun planned(vararg steps: String, limit: Double? = null) = ActionEvent.Planned(steps.toList(), limit, t0)

    @Test fun aPlanThenItsStepsPassInOrder() {
        val state = events(
            ActionState.Idle, ActionEvent.Started, planned("recorded", "handed", "confirmed", limit = 30.0),
            ActionEvent.Passed("recorded", t0.plusSeconds(1)), ActionEvent.Passed("handed", t0.plusSeconds(2), mapOf("eventId" to "\$e")),
        )
        assertEquals(listOf("recorded", "handed", "confirmed"), ids(state))
        assertEquals(listOf(true, true, false), passed(state))
        assertEquals(mapOf("eventId" to "\$e"), state.steps[1].detail)
        assertEquals(t0.plusSeconds(30), (state as ActionState.Running).limit)
    }

    @Test fun stepsOutOfOrderAndStepsNotInThePlanAreKept() {
        val state = events(
            ActionState.Idle, ActionEvent.Started, planned("a", "b", "c"), ActionEvent.Passed("c", t0), ActionEvent.Passed("brand_new", t0),
        )
        assertEquals(listOf("a", "b", "c", "brand_new"), ids(state))
        assertEquals(listOf(false, false, true, true), passed(state))
    }

    @Test fun aSecondPlanAddsItsStepsAndKeepsThePassedOnes() {
        val state = events(
            ActionState.Idle, ActionEvent.Started, planned("a"), ActionEvent.Passed("a", t0),
            planned("agent_service_accepted", "session_open", limit = 20.0),
        )
        assertEquals(listOf("a", "agent_service_accepted", "session_open"), ids(state))
        assertTrue(state.steps[0].passedAt != null)
    }

    @Test fun eachEnding() {
        val running = events(ActionState.Idle, ActionEvent.Started, planned("a", "b"), ActionEvent.Passed("a", t0))
        val done = running.applying(ActionEvent.Succeeded(ActionProof.Recorded))
        assertEquals(ActionState.Succeeded(ActionProof.Recorded, running.steps), done)
        val failed = running.applying(ActionEvent.Failed(ActionFailure("no", isRetryAllowed = true)))
        // It stopped where the plan had not got to.
        assertEquals("b", (failed as ActionState.Failed).failure.step)
        assertFalse(failed.isRunning)
    }

    @Test fun pastTheLimitItIsLateButStillRunning() {
        val state = events(ActionState.Idle, ActionEvent.Started, planned("a", limit = 10.0))
        assertFalse(state.isLate(t0.plusSeconds(9)))
        assertTrue(state.isLate(t0.plusSeconds(10)))
        assertTrue(state.isRunning)
        assertFalse(events(ActionState.Idle, ActionEvent.Started).isLate(t0.plusSeconds(1000)))
    }

    @Test fun progressMessagesAreTheirPlanOrAStepWithItsDetail() {
        assertEquals(
            ActionEvent.Planned(listOf("recorded", "todo_items_ticked"), 30.0, t0),
            ActionEvent.ofProgress("""{"plan":["recorded","todo_items_ticked"],"limitSeconds":30}""", t0),
        )
        assertEquals(
            ActionEvent.Passed("todo_items_ticked", Instant.parse("2026-11-18T10:00:01.500Z"), mapOf("done" to "1", "of" to "2")),
            ActionEvent.ofProgress("""{"step":"todo_items_ticked","at":"2026-11-18T10:00:01.500Z","done":1,"of":2}""", t0),
        )
        assertNull(ActionEvent.ofProgress("not json", t0))
        assertNull(ActionEvent.ofProgress("""{"other":1}""", t0))
    }

    @Test fun aConnectionThatFailedIsTheSameTapAndALifeRefusalIsFinal() {
        assertTrue(ActionFailure.of(CallError.Unreachable).isSameTap)
        assertTrue(ActionFailure.of(CallError.StreamDropped).isRetryAllowed)
        assertTrue(ActionFailure.of(CallError.StreamDropped).canTryAgain)
        assertFalse(ActionFailure("?", isRetryAllowed = true, mayHaveHappened = true).canTryAgain)
        assertFalse(ActionFailure.of(CallError.Refused("Not done: no open check")).isRetryAllowed)
        assertFalse(ActionFailure.of(CallError.Refused("x")).isSameTap)
        assertFalse(ActionFailure.of(CallError.NotPaired).isRetryAllowed)
    }

    /** An answer running when the phone is paired again: the new Life's card under the same ref starts at rest, and the old
     * tap's late failure never lands on it. */
    @Test fun aLateEndOfAnActionFromAnEarlierPairingNeverLandsOnTheNewOne() {
        val book = ActionBook<String>("a")
        val key = "name:alex"
        assertTrue(book.begin(key, t0))
        assertFalse(book.begin(key, t0))
        book.startOver("b")
        assertNull(book[key])
        assertTrue(book.begin(key, t0))
        assertFalse(book.apply(ActionEvent.Failed(ActionFailure.of(CallError.Unreachable)), key, begunIn = "a", at = t0))
        assertTrue(book[key]!!.isRunning)
        assertTrue(book.apply(ActionEvent.Succeeded(ActionProof.Recorded), key, begunIn = "b", at = t0))
        assertEquals(recorded, book[key])
        book.forget(key)
        assertNull(book[key])
    }

    /** An answer with no plan ends after 20 s; once a plan arrived, silence alone waits until the server's own limit. */
    @Test fun anActionWithNoPlanEndsAfterTwentySecondsAndWithPlanWaitsUntilLimit() {
        val book = ActionBook<String>("a")
        val (key, start) = "obs_1" to Instant.EPOCH
        fun at(seconds: Long) = start.plusSeconds(seconds)
        book.begin(key, start)
        book.apply(ActionEvent.Planned(emptyList(), 10.0, start), key, "a", at(1))
        assertEquals(8L, book.silence(key, at(8))!!.seconds)
        assertTrue(book.isStillWorking(key, at(5)))
        book.apply(ActionEvent.Passed("connection_retry", start), key, "a", at(12))
        assertFalse(book.endIfSilent(key, at(19)))
        assertTrue(book.endIfSilent(key, at(20)))
        val failure = (book[key] as ActionState.Failed).failure
        assertEquals(MacSilence.NO_ANSWER, failure.reason)
        assertTrue(failure.canTryAgain && failure.isSameTap)
        assertNull(book.silence(key, at(40)))
        assertFalse(book.endIfSilent(key, at(40)))

        // With a plan from Life, 25 s of silence stays running ("Still working") until limitSeconds passes.
        val slow = "obs_slow"
        book.begin(slow, start)
        book.apply(ActionEvent.Planned(listOf("recorded", "confirmed"), 60.0, at(1)), slow, "a", at(1))
        assertFalse(book.endIfSilent(slow, at(26)))
        assertTrue(book[slow]!!.isRunning && book.isStillWorking(slow, at(26)))
        assertTrue(book.endIfSilent(slow, at(61)))
        assertFalse(book[slow]!!.isRunning)
    }
}
