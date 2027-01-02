package com.ericedouard.life.settings

import com.ericedouard.life.update.HostUpdate
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import com.ericedouard.life.settings.phone.ComputerSystem
import com.ericedouard.life.settings.phone.FinishStage
import com.ericedouard.life.settings.phone.FinishStep
import com.ericedouard.life.settings.phone.FinishWindow
import com.ericedouard.life.settings.phone.ScreenUse

class FinishStageTest {
    private fun view(
        stepId: String,
        status: MacStep.Status,
        settingKey: String? = null,
        settingOn: Boolean? = null,
        isLocked: Boolean? = null,
        listedState: ListedSetupStep.State? = null,
        reason: String? = null,
    ) = SettingsView(
        sections = emptyList(),
        settings = if (settingKey != null && settingOn != null) {
            listOf(Setting(settingKey, settingKey, section = "host", value = JsonPrimitive(settingOn), isChanged = true))
        } else emptyList(),
        macSteps = listOf(MacStep(stepId, stepId, section = "host", status = status, canOpen = true)),
        hostUnlock = isLocked?.let { SettingsView.HostUnlock(it) },
        setupSteps = listedState?.let { listOf(ListedSetupStep(stepId, stepId, "gain", it, macStep = stepId, reason = reason)) },
    )

    @Test fun finishWindowMatchesMacAndWindowsRules() {
        assertEquals(
            FinishWindow("When should your computer stay awake?", "Save"),
            FinishWindow.of(FinishStep.NeverSleep, isRepair = false, system = ComputerSystem.Mac),
        )
        assertEquals(
            FinishWindow("Where should Life keep a copy?", "Back up here", "Set up Life"),
            FinishWindow.of(FinishStep.Backup, isRepair = false, system = ComputerSystem.Windows),
        )
        assertEquals(
            FinishWindow("Life already keeps a copy", "Continue", "Set up Life"),
            FinishWindow.of(FinishStep.Backup, isRepair = true, system = ComputerSystem.Windows),
        )
        assertNull(FinishWindow.of(FinishStep.NeverSleep, isRepair = false, system = ComputerSystem.Windows))
        assertNull(FinishWindow.of(FinishStep.Screen, isRepair = false, system = ComputerSystem.Windows))
        assertEquals(
            FinishWindow("Find anything you saw", "Add your language", "Set up Life"),
            FinishWindow.of(FinishStep.Screen, isRepair = false, system = ComputerSystem.Windows, use = ScreenUse.Find),
        )
        assertEquals(
            FinishWindow("Find anything you saw", "Turn it on"),
            FinishWindow.of(FinishStep.Screen, isRepair = false, system = ComputerSystem.Mac, use = ScreenUse.Find),
        )
        assertEquals(ComputerSystem.Windows, ComputerSystem.of(HostUpdate.Platform.Windows))
        assertEquals(ComputerSystem.Mac, ComputerSystem.of(HostUpdate.Platform.Mac))
        assertEquals(ComputerSystem.Unknown, ComputerSystem.of(null))
    }

    @Test fun optionalLidChoiceCanOpenAfterStandardPowerIsSet() {
        val standard = view("power", MacStep.Status.Done, "host.neverSleep", true).copy(
            hostPower = SettingsView.HostPower("pluggedIn", isPluggedInOnly = true, hasBattery = true),
        )
        val step = FinishStage.of(FinishStep.NeverSleep, standard, isOutOfReach = false)
        assertEquals(FinishStage.State.Ask, step.state)
        assertFalse(step.lead.contains("password"))
        val advanced = standard.copy(hostPower = SettingsView.HostPower("on", isPluggedInOnly = false, hasBattery = true))
        assertEquals(FinishStage.State.Done, FinishStage.of(FinishStep.NeverSleep, advanced, isOutOfReach = false).state)
    }

    @Test fun theScreensWindowIsAboutTheFirstUseThatIsOn() {
        fun title(key: String) =
            FinishStage.of(FinishStep.Screen, view("computer_screen", MacStep.Status.Needed, key, true), isOutOfReach = false).window?.title
        assertEquals("Find anything you saw", title("screen.remembersWords"))
        assertEquals("Use this computer from your phone", title("host.screenOnPhone"))
        fun ask(system: ComputerSystem) = FinishStage.of(
            FinishStep.Screen, view("computer_screen", MacStep.Status.Needed, "screen.remembersWords", true), isOutOfReach = false, system = system,
        )
        assertEquals("Add text reading", ask(ComputerSystem.Windows).title)
        assertEquals("Confirm in Windows if asked", ask(ComputerSystem.Windows).lines.last().words)
        assertEquals("Allow Screen Recording", ask(ComputerSystem.Mac).title)
        assertEquals("Allow Life when your computer asks", ask(ComputerSystem.Mac).lines.last().words)
    }

    @Test fun statesFollowStepSettingLockAndReach() {
        val done = FinishStage.of(
            FinishStep.Backup, view("backup", MacStep.Status.Done, "backup", true), isOutOfReach = false,
        )
        assertEquals(FinishStage.State.Done, done.state)
        assertEquals("Backup is on", done.title)
        assertEquals("Done", done.button(false))

        val brokenDone = FinishStage.of(
            FinishStep.Backup,
            view("backup", MacStep.Status.Done, "backup", true, listedState = ListedSetupStep.State.Broken, reason = "Disk full"),
            isOutOfReach = false,
        )
        assertEquals(FinishStage.State.Ask, brokenDone.state)
        assertTrue(brokenDone.isRepair)
        assertEquals("Disk full", brokenDone.lead)
        assertEquals(2, brokenDone.lines.size)

        val locked = FinishStage.of(
            FinishStep.NeverSleep, view("power", MacStep.Status.Waiting, "host.neverSleep", true, isLocked = true),
            isOutOfReach = false,
        )
        assertEquals(FinishStage.State.Locked, locked.state)
        assertTrue(locked.isTheirs)
        assertTrue(locked.state.isWaiting)
        assertEquals("After you unlock it", locked.lines[1].note)

        val openWin = FinishStage.of(
            FinishStep.Backup, view("backup", MacStep.Status.Waiting, "backup", false, isLocked = false),
            isOutOfReach = false, system = ComputerSystem.Windows,
        )
        assertEquals(FinishStage.State.Open, openWin.state)
        assertTrue(openWin.lead.contains("browser"))

        val leftOff = FinishStage.of(
            FinishStep.NeverSleep, view("power", MacStep.Status.Needed, "host.neverSleep", false), isOutOfReach = false,
        )
        assertEquals(FinishStage.State.LeftOff, leftOff.state)

        val noAnswer = FinishStage.of(
            FinishStep.Screen, view("computer_screen", MacStep.Status.Waiting, SettingsMap.SCREEN_ON_PHONE, false),
            isOutOfReach = true,
        )
        assertEquals(FinishStage.State.NoAnswer, noAnswer.state)

        val unknown = FinishStage.of(FinishStep.Screen, null, isOutOfReach = false)
        assertEquals(FinishStage.State.Unknown, unknown.state)
        assertNull(unknown.button(false))

        val didNotHold = FinishStage.of(
            FinishStep.NeverSleep, view("power", MacStep.Status.Needed, "host.neverSleep", true),
            isOutOfReach = false, didNotHold = true,
        )
        assertTrue(didNotHold.lead.startsWith(SettingsAlert.DID_NOT_HOLD))
        assertFalse(didNotHold.isTheirs)
        assertNotNull(didNotHold.button(false))
    }
}
