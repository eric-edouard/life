package com.ericedouard.life.onboarding

import androidx.compose.runtime.Composable
import com.ericedouard.life.App
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.settings.phone.DiagnosticConsent
import java.io.File
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class SetupTest {
    private class Step(override val id: String) : SetupStep {
        override val title = id
        override val lead = ""
        override fun isDone(app: App) = error("asked through Setup's own")
        @Composable override fun Content(app: App, leave: () -> Unit) = Unit
    }

    private val first = Step("first")
    private val pendant = Step(SetupRecord.PENDANT)
    private val last = Step("last")
    private var kept = SetupRecord()
    private val done = mutableSetOf<SetupStep>()

    /** As the app makes it, on what the phone keeps: made again, it is the app restarted. */
    private fun setup() = Setup(listOf(first, pendant, last), { kept }, { kept = it }, done::contains)
    private fun Setup.shown() = (stages.last() as? SetupStage.Asking)?.step?.id

    @Test fun setupTimeOnlyCountsWithinOneSharingPeriod() {
        var period: DiagnosticConsent.Period? = null
        var now = 1000L
        val seconds = mutableListOf<Int?>()
        val setup = Setup(
            emptyList(), { kept }, { kept = it }, done::contains,
            nowMillis = { now }, usagePeriod = { period }, reportProgress = { seconds += it.seconds },
        )
        setup.stands(SetupPage.Awake)
        now += 5000
        period = DiagnosticConsent.Period(now)
        setup.leavePage(SetupPage.Awake)
        setup.stands(SetupPage.Backup)
        now += 3000
        setup.leavePage(SetupPage.Backup)
        setup.stands(SetupPage.Awake)
        now += 7000
        period = DiagnosticConsent.Period(now)
        setup.leavePage(SetupPage.Awake)
        assertEquals(listOf(0, 0, 3, 0, 0), seconds)
    }

    @Test fun theFirstPairingOpensItOnceOnWhatIsNotDone() {
        done += first
        val setup = setup()
        assertFalse(setup.record.isOpen)
        setup.begin()
        assertTrue(kept.isOpen)
        assertEquals(listOf(pendant, last), setup.asked)
        setup.goOn(pendant)
        setup.goOn(last)
        assertEquals(listOf(SetupStage.AllSet), setup.stages.toList())
        setup.close()
        // He pairs again.
        setup.begin()
        assertFalse(kept.isOpen)
    }

    // Regression case: android-setup-over-an-old-pairing.
    @Test fun aPhonePairedBeforeSetupExistedFindsItInSettingsOnly() {
        val setup = setup().apply { beginClosed() }
        assertFalse(kept.isOpen)
        assertEquals(listOf(first, pendant, last), setup.left)
        // Pairing again does not open it either; his tap does.
        setup.begin()
        assertFalse(kept.isOpen)
        setup.reopen()
        // The app made again leaves an open one open.
        setup().beginClosed()
        assertTrue(kept.isOpen)
    }

    @Test fun oneAllowedMeanwhileMovesNothingAndATapTwiceIsOne() {
        val setup = setup().apply { begin() }
        done += first
        done += pendant
        setup.refresh()
        assertEquals("first", setup.shown())
        assertEquals(3, setup.asked.size)
        setup.goOn(first)
        setup.goOn(first)
        setup.leave(first)
        assertEquals("pendant", setup.shown())
        assertTrue(kept.later.isEmpty())
        setup.back()
        assertEquals("first", setup.shown())
        setup.back()
        assertEquals("first", setup.shown())
    }

    /** Location has nothing to ask until the pendant is paired. */
    @Test fun aStepThatHasSomethingToAskOnlyNowJoinsTheOthers() {
        done += last
        val setup = setup().apply { begin() }
        assertEquals(listOf(first, pendant), setup.asked)
        setup.goOn(first)
        done += pendant
        done -= last
        setup.refresh()
        assertEquals("pendant", setup.shown())
        setup.goOn(pendant)
        assertEquals("last", setup.shown())
        // Left, it does not come back by itself.
        setup.leave(last)
        setup.refresh()
        assertEquals(listOf(SetupStage.AllSet), setup.stages.toList())
        assertEquals(listOf(first, last), setup.left)
    }

    @Test fun stoppedHalfwayItGoesOnFromWhatHeHasNotAnswered() {
        setup().apply { begin() }.leave(first)
        val again = setup()
        assertEquals("pendant", again.shown())
        assertEquals(listOf(pendant, last), again.asked)
    }

    @Test fun whatHeLeftStaysInSettingsUntilHeLeavesItThereToo() {
        val setup = setup().apply { begin() }
        for (step in listOf(first, pendant, last)) setup.leave(step)
        assertEquals(listOf(first, pendant, last), setup.left)
        // A link does not close the first setup.
        setup.makeWay()
        assertTrue(kept.isOpen)
        setup.close()
        setup.reopen()
        assertEquals("first", setup.shown())
        setup.leave(first)
        assertEquals(listOf(pendant, last), setup.left)
        setup.makeWay()
        assertFalse(kept.isOpen)
        // Done outside setup, it goes too.
        done += last
        setup.refresh()
        assertEquals(listOf(pendant), setup.left)
    }

    @Test fun noPendantIsNotAskedAboutUntilHeHasOne() {
        val setup = setup()
        setup.setNoPendant(true)
        assertEquals(listOf(first, last), setup.left)
        setup.setNoPendant(true)
        setup.setNoPendant(false)
        assertEquals(listOf(first, pendant, last), setup.left)
        // Life saying what the phone already has changes nothing he dismissed.
        setup.beginClosed()
        setup.reopen()
        setup.leave(first)
        setup.setNoPendant(false)
        assertEquals(listOf(pendant, last), setup.left)
    }

    // Regression case: android-setup-finish-later-was-never.
    @Test fun thePendantLeftForLaterFromSettingsStaysThere() {
        val setup = setup().apply { beginClosed() }
        repeat(2) {
            setup.reopen()
            if (it == 0) setup.leave(first)
            setup.leave(pendant)
            setup.goOn(last)
            assertEquals(listOf(SetupStage.AllSet), setup.stages.toList())
            assertEquals(listOf(pendant, last), setup.left)
            // The app made again asks only what he has not answered.
            assertEquals(listOf(last), setup().asked)
            setup.close()
        }
        setup.setNoPendant(true)
        assertEquals(listOf(last), setup.left)
    }

    /** A pairing link stands before the first setup, and he looks at Settings. */
    @Test fun reopenedWhileOpenItStaysTheFirstOne() {
        val setup = setup().apply { begin() }
        setup.reopen()
        assertFalse(kept.isAgain)
        setup.leave(first)
        assertEquals(listOf(first, pendant, last), setup.left)
    }

    @Test fun lifeSayingHeHasNoPendantTakesItsStepOutUnlessItIsOnScreen() {
        val setup = setup().apply { begin() }
        setup.setNoPendant(true)
        setup.goOn(first)
        assertEquals("last", setup.shown())
        setup.setNoPendant(false)
        kept = SetupRecord()
        val other = setup().apply { begin() }
        other.goOn(first)
        other.setNoPendant(true)
        assertEquals("pendant", other.shown())
        other.leave(pendant)
        assertEquals("last", other.shown())
    }

    @Test fun theInterviewsScreenIsTheOneLifeKnows() {
        val enums = LifeAPI.json.parseToJsonElement(File("../../../fixtures/wire/life/server_enums.json").readText()).jsonObject
        val constants = enums.getValue("constants").jsonObject
        assertEquals(constants.getValue("Onboarding.setupInterviewTab").jsonPrimitive.content, INTERVIEW_TAB)
    }
}
