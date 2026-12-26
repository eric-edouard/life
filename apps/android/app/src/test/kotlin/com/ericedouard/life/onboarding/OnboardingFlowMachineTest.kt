package com.ericedouard.life.onboarding

import com.ericedouard.life.pendant.HeardPendant
import com.ericedouard.life.pendant.PendantKind
import com.ericedouard.life.pendant.filterHeardPendants
import com.ericedouard.life.pendant.matchesWornPendant
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class OnboardingFlowMachineTest {
    private enum class TestStage { Intro, Awake, Pendant, Finale }

    @Test fun transitionSequencesExitHiddenAndSettleWithExactTimings() = runBlocking {
        val waits = mutableListOf<Long>()
        val events = mutableListOf<String>()
        val gates = mutableListOf<CompletableDeferred<Unit>>()

        val machine = OnboardingFlowMachine(
            initialStage = TestStage.Intro,
            scope = this,
            timings = OnboardingTimings.defaults,
            sleep = { ms ->
                waits += ms
                val gate = CompletableDeferred<Unit>()
                gates += gate
                gate.await()
            },
        )
        machine.isVisible = true

        machine.transition(to = TestStage.Awake, direction = 1) {
            events += "beforeEnter"
        }

        // Immediately after transition starts: hidden, transitioning, still on Intro until stageExit finishes.
        assertFalse(machine.isVisible)
        assertTrue(machine.isTransitioning)
        assertEquals(TestStage.Intro, machine.stage)
        assertEquals(1, machine.direction)

        // Yield so coroutine reaches StageExit sleep.
        while (gates.size < 1) kotlinx.coroutines.yield()
        assertEquals(listOf(OnboardingTimings.STAGE_EXIT_MS), waits)
        assertEquals(TestStage.Intro, machine.stage)
        assertTrue(events.isEmpty())

        // Complete StageExit -> beforeEnter runs, stage swaps to Awake, still hidden during StageHidden.
        gates[0].complete(Unit)
        while (gates.size < 2) kotlinx.coroutines.yield()
        assertEquals(listOf("beforeEnter"), events)
        assertEquals(TestStage.Awake, machine.stage)
        assertFalse(machine.isVisible)
        assertEquals(listOf(280L, 25L), waits)

        // Complete StageHidden -> becomes visible, enters StageSettle.
        gates[1].complete(Unit)
        while (gates.size < 3) kotlinx.coroutines.yield()
        assertTrue(machine.isVisible)
        assertTrue(machine.isTransitioning)
        assertEquals(listOf(280L, 25L, 360L), waits)

        // Complete StageSettle -> settled.
        gates[2].complete(Unit)
        machine.settled()
        assertFalse(machine.isTransitioning)
        assertTrue(machine.isVisible)
        assertEquals(TestStage.Awake, machine.stage)
    }

    @Test fun rapidReNavigationCancelsStaleTransitionAndLandsOnLatestStage() = runBlocking {
        val gates = mutableListOf<CompletableDeferred<Unit>>()
        val entered = mutableListOf<TestStage>()

        val machine = OnboardingFlowMachine(
            initialStage = TestStage.Intro,
            scope = this,
            sleep = {
                val gate = CompletableDeferred<Unit>()
                gates += gate
                gate.await()
            },
        )

        machine.transition(to = TestStage.Awake, direction = 1) { entered += TestStage.Awake }
        while (gates.size < 1) kotlinx.coroutines.yield()

        // Navigate again before first transition exits.
        machine.transition(to = TestStage.Pendant, direction = -1) { entered += TestStage.Pendant }
        assertEquals(-1, machine.direction)

        // Complete all gates (including any from the second transition).
        gates[0].complete(Unit)
        while (machine.isTransitioning) {
            gates.forEach { if (!it.isCompleted) it.complete(Unit) }
            kotlinx.coroutines.yield()
        }
        machine.settled()

        assertEquals(TestStage.Pendant, machine.stage)
        assertEquals(listOf(TestStage.Pendant), entered)
        assertTrue(machine.isVisible)
        assertFalse(machine.isTransitioning)
    }

    @Test fun whenSettledCoalescesRepeatedTapsAndRunsFirstOnceSettled() = runBlocking {
        val machine = OnboardingFlowMachine(
            initialStage = TestStage.Intro,
            scope = this,
            sleep = { kotlinx.coroutines.yield() },
        )
        val fired = mutableListOf<String>()

        // Idle: runs immediately.
        machine.whenSettled { fired += "idle" }
        assertEquals(listOf("idle"), fired)

        // During transition: only the first tap is kept and fires after settle.
        machine.transition(to = TestStage.Awake, direction = 1)
        machine.whenSettled { fired += "first" }
        machine.whenSettled { fired += "second" }
        assertEquals(listOf("idle"), fired)

        machine.settled()
        assertEquals(listOf("idle", "first"), fired)
    }

    @Test fun reduceMotionTransitionsImmediatelyWithoutWaiting() = runBlocking {
        var sleepCalls = 0
        val machine = OnboardingFlowMachine(
            initialStage = TestStage.Intro,
            scope = this,
            sleep = { sleepCalls++ },
        )
        var entered = false
        machine.transition(to = TestStage.Finale, direction = 1, reduceMotion = true) {
            entered = true
        }
        assertTrue(entered)
        assertEquals(TestStage.Finale, machine.stage)
        assertTrue(machine.isVisible)
        assertFalse(machine.isTransitioning)
        assertEquals(0, sleepCalls)
    }

    @Test fun resetAndCancelClearInFlightTransitionAndPendingTap() = runBlocking {
        val gate = CompletableDeferred<Unit>()
        val machine = OnboardingFlowMachine(
            initialStage = TestStage.Intro,
            scope = this,
            sleep = { gate.await() },
        )
        var tapRan = false
        machine.transition(to = TestStage.Awake, direction = 1)
        machine.whenSettled { tapRan = true }
        assertTrue(machine.isTransitioning)

        machine.reset(TestStage.Finale)
        assertEquals(TestStage.Finale, machine.stage)
        assertFalse(machine.isTransitioning)
        gate.complete(Unit)
        kotlinx.coroutines.yield()
        assertFalse(tapRan)
    }

    @Test fun pendantKindFilteringMatchesOnlySelectedModelOrAllWhenNull() {
        val omi = HeardPendant(PendantKind.Omi, "AA:BB:CC:00:00:01", "Omi", -55)
        val limitless = HeardPendant(PendantKind.Limitless, "AA:BB:CC:00:00:02", "Limitless", -48)
        val both = listOf(omi, limitless)

        assertTrue(matchesWornPendant(omi, PendantKind.Omi))
        assertFalse(matchesWornPendant(limitless, PendantKind.Omi))
        assertTrue(matchesWornPendant(limitless, PendantKind.Limitless))
        assertFalse(matchesWornPendant(omi, PendantKind.Limitless))
        assertTrue(matchesWornPendant(omi, null))
        assertTrue(matchesWornPendant(limitless, null))

        assertEquals(listOf(omi), filterHeardPendants(both, PendantKind.Omi))
        assertEquals(listOf(limitless), filterHeardPendants(both, PendantKind.Limitless))
        assertEquals(both, filterHeardPendants(both, null))
    }
}
