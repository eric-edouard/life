package com.ericedouard.life.settings

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import com.ericedouard.life.settings.ai.AiOverview
import com.ericedouard.life.settings.phone.ComputerStepStage
import com.ericedouard.life.settings.phone.FinishLine
import com.ericedouard.life.settings.phone.FinishStage

class ComputerStepStageTest {
    private fun view(
        stepId: String,
        status: MacStep.Status,
        isLocked: Boolean? = null,
        label: String = stepId,
    ) = SettingsView(
        sections = emptyList(),
        settings = emptyList(),
        macSteps = listOf(MacStep(stepId, label, section = "host", status = status, canOpen = true)),
        hostUnlock = isLocked?.let { SettingsView.HostUnlock(it) },
        aiOverview = AiOverview(
            memory = AiOverview.Memory("Claude"),
            askLife = AiOverview.User("Claude"),
            agents = AiOverview.User("Claude"),
        ),
    )

    @Test fun genericStepStatesAndRepairCopy() {
        val open = ComputerStepStage.of("ai", view("ai", MacStep.Status.Waiting, isLocked = false), isOutOfReach = false)
        assertEquals(FinishStage.State.Open, open.state)
        assertEquals("Finish at your computer", open.title)
        assertEquals("Open it again", open.button(false))
        assertEquals(FinishLine.Mark.Done, open.lines[0].mark)
        assertEquals(FinishLine.Mark.Now, open.lines[1].mark)

        val locked = ComputerStepStage.of("ai", view("ai", MacStep.Status.Waiting, isLocked = true), isOutOfReach = false)
        assertEquals(FinishStage.State.Locked, locked.state)
        assertEquals("After you unlock it", locked.lines[1].note)

        val repair = ComputerStepStage.of("ai", view("ai", MacStep.Status.Broken), isRepair = true, isOutOfReach = false)
        assertEquals(FinishStage.State.Ask, repair.state)
        assertEquals("Sign in to Claude again", repair.title)

        val repairDone = ComputerStepStage.of("ai", view("ai", MacStep.Status.Done), isRepair = true, isOutOfReach = false)
        assertEquals(FinishStage.State.Done, repairDone.state)
        assertEquals("Life is learning again", repairDone.title)

        val missingNetwork = ComputerStepStage.of(
            "network:whatsapp",
            SettingsView(sections = emptyList(), settings = emptyList()),
            isOutOfReach = false,
        )
        assertEquals(FinishStage.State.Done, missingNetwork.state)
        assertTrue(missingNetwork.lead.contains("Messaging networks"))

        val noAnswer = ComputerStepStage.of("google", view("google", MacStep.Status.Needed), isOutOfReach = true)
        assertEquals(FinishStage.State.NoAnswer, noAnswer.state)
        assertEquals("Try again", noAnswer.button(false))

        // Asked again for an account Google refused, a step the last read calls done still asks.
        val healthy = view("google", MacStep.Status.Done)
        assertEquals(FinishStage.State.Ask, ComputerStepStage.of("google", healthy, isOutOfReach = false, asksAgain = true).state)
        assertEquals(FinishStage.State.Done, ComputerStepStage.of("google", healthy, isOutOfReach = false).state)

        val unknown = ComputerStepStage.of("google", null, isOutOfReach = false)
        assertEquals(FinishStage.State.Unknown, unknown.state)
        assertNull(unknown.button(false))

        // Deferred AI ("Not set up") falls back to "your AI" instead of "Sign in to Not set up again".
        val deferredView = view("ai", MacStep.Status.Broken).copy(
            aiOverview = AiOverview(
                memory = AiOverview.Memory("Not set up"),
                askLife = AiOverview.User("Off"),
                agents = AiOverview.User("Off"),
            ),
        )
        assertNull(deferredView.aiOverview?.memory?.configuredProvider)
        val deferredRepair = ComputerStepStage.of("ai", deferredView, isRepair = true, isOutOfReach = false)
        assertEquals("Sign in to your AI again", deferredRepair.title)
    }
}
