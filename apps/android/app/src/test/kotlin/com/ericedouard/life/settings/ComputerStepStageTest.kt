package com.ericedouard.life.settings

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import com.ericedouard.life.answers.AnswerResult.AutomationTarget
import com.ericedouard.life.settings.ai.AiOverview
import com.ericedouard.life.settings.phone.AUTOMATION_STEP
import com.ericedouard.life.settings.phone.ComputerStepStage
import com.ericedouard.life.settings.phone.ComputerSystem
import com.ericedouard.life.settings.phone.DraftSignIn
import com.ericedouard.life.settings.phone.FinishLine
import com.ericedouard.life.settings.phone.FinishStage
import com.ericedouard.life.settings.phone.resolveStepSheetStage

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

    /** From a refused mail, broken, waiting, then done is a sign-in: it says so, and the way back to the draft. */
    @Test fun aDraftsSignInIsDoneOnceItsStepWasSeenToChange() {
        val fresh = DraftSignIn("ana@example.test")
        val broken = view("google", MacStep.Status.Broken)
        val asked = fresh.stage(broken, isOutOfReach = false)
        assertEquals(FinishStage.State.Ask, asked.state)
        assertEquals("ana@example.test", asked.title)
        assertEquals("Back to the draft", asked.back)
        val signIn = fresh.opened(broken)
        val open = signIn.stage(view("google", MacStep.Status.Waiting), isOutOfReach = false)
        assertEquals(FinishStage.State.Open, open.state)
        assertEquals("Back to the draft", open.back)
        assertEquals(
            listOf("This phone asked your computer", "Sign in to ana@example.test", "Tap Try again on your draft"),
            open.lines.map { it.words },
        )
        assertEquals("This page updates by itself", open.lines[1].note)
        assertEquals(FinishStage.State.NoAnswer, signIn.stage(view("google", MacStep.Status.Waiting), isOutOfReach = true).state)
        val done = signIn.stage(view("google", MacStep.Status.Done), isOutOfReach = false)
        assertEquals(FinishStage.State.Done, done.state)
        assertEquals("Back to the draft", done.back)
        assertTrue("ana@example.test" in done.lead && "Try again" in done.lead)
        assertEquals("Open it again", done.button(isOpening = false))
        // Opened again over that done read, it is no news any more.
        val healthy = view("google", MacStep.Status.Done)
        assertEquals(FinishStage.State.Open, signIn.opened(healthy).stage(healthy, isOutOfReach = false).state)
    }

    /** A step that read done all along says nothing of the account Google just refused. */
    @Test fun aHealthyReadNeverEndsADraftsSignIn() {
        val healthy = view("google", MacStep.Status.Done)
        val fresh = DraftSignIn("ana@example.test")
        fun resolved(signIn: DraftSignIn?) = resolveStepSheetStage(
            "google", healthy, isOutOfReach = false, hasOpened = false, isRepair = false, didNotHold = false,
            system = ComputerSystem.Mac, isOpening = false, draftSignIn = signIn,
        )
        assertEquals(FinishStage.State.Ask, resolved(fresh).state)
        assertEquals("Back to the draft", resolved(fresh).back)
        assertTrue("refused this mail" in resolved(fresh).lead)
        val open = resolved(fresh.opened(healthy))
        assertEquals(FinishStage.State.Open, open.state)
        assertEquals("Back to the draft", open.back)
        assertEquals("Sign in to ana@example.test", open.lines[1].words)
        assertEquals("Google shows as signed in there, but Life can’t confirm this account", open.lines[1].note)
        // No read just before the window opened: nothing to compare with.
        assertEquals(FinishStage.State.Ask, fresh.stage(null, isOutOfReach = false).state)
        assertEquals(FinishStage.State.Open, fresh.opened(null).stage(healthy, isOutOfReach = false).state)
        // A window an earlier tap left open, opened again: never seen to need him, so done proves nothing.
        assertEquals(FinishStage.State.Open, fresh.opened(view("google", MacStep.Status.Waiting)).stage(healthy, isOutOfReach = false).state)
        // Settings keeps its own rule, its one button and no way back.
        assertEquals("Done", resolved(null).buttonLabel)
        assertEquals(FinishStage.State.Done, resolved(null).state)
        assertNull(resolved(null).back)
    }

    /** From a draft macOS refused to send: the app and where to allow it, the way back in every state, and never done. */
    @Test fun aDraftsAutomationNamesItsAppAndNeverSaysDone() {
        fun stage(
            target: AutomationTarget = AutomationTarget.MESSAGES, isLocked: Boolean = false, hasOpened: Boolean = true, isOutOfReach: Boolean = false,
            read: SettingsView? = view("google", MacStep.Status.Done, isLocked = isLocked),
        ) = resolveStepSheetStage(
            AUTOMATION_STEP, read, isOutOfReach, hasOpened, isRepair = false, didNotHold = false,
            system = ComputerSystem.Mac, isOpening = false, automationTarget = target,
        )
        val asked = stage(hasOpened = false)
        assertEquals(FinishStage.State.Ask, asked.state)
        assertEquals("Allow Life to use Messages", asked.title)
        assertEquals("Open it on my computer", asked.buttonLabel)
        val open = stage()
        assertEquals(FinishStage.State.Open, open.state)
        assertEquals(
            listOf("This phone asked your computer", "In Automation, turn on Messages under Life", "Tap Try again on your message"),
            open.lines.map { it.words },
        )
        assertEquals("Life can’t tell from here when it’s done", open.lines[1].note)
        val mail = stage(AutomationTarget.MAIL, hasOpened = false)
        assertEquals("Allow Life to use Mail", mail.title)
        assertEquals("In Automation, turn on Mail under Life", mail.lines[1].words)
        val locked = stage(isLocked = true)
        val gone = stage(isOutOfReach = true)
        assertEquals(FinishStage.State.Locked, locked.state)
        assertEquals(FinishStage.State.NoAnswer, gone.state)
        // Settings never read: still a way to open it, never a dead end.
        for (each in listOf(asked, open, mail, locked, gone, stage(hasOpened = false, read = null))) {
            assertEquals("Back to your message", each.back)
            assertTrue(each.buttonLabel != null && each.lines.size == 3)
        }
    }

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
