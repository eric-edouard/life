package com.ericedouard.life.thread

import com.ericedouard.life.answers.Need
import com.ericedouard.life.answers.RequestForOwner
import com.ericedouard.life.answers.RequestForOwnerGroup
import com.ericedouard.life.answers.RequestThreadItem
import com.ericedouard.life.settings.AiPage
import com.ericedouard.life.settings.PhonePage
import com.ericedouard.life.settings.SettingsPath
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SetupLineTest {
    private fun fixCard(
        ref: String,
        title: String = "Fix something",
        needs: List<Need> = emptyList(),
        isWaiting: Boolean = true,
    ) = RequestForOwner(
        ref = ref,
        cardVersion = "v1",
        group = RequestForOwnerGroup.FIX,
        isWaitingOnOwner = isWaiting,
        title = title,
        question = "Question",
        asker = "Life",
        options = emptyList(),
        clips = emptyList(),
        likelyPeople = emptyList(),
        links = emptyList(),
        needs = needs,
    )

    private fun page(vararg cards: RequestForOwner, turnedOff: Set<String> = emptySet()) = ThreadPage(
        entries = emptyList(),
        cards = cards.map { RequestThreadItem(ref = it.ref, card = it) },
        setupTurnedOff = turnedOff,
    )

    @Test fun singleProblemOpensItsDirectFix() {
        assertEquals(SetupFix.Page(SettingsPath.Ai(AiPage.Memory)), SetupFix.of(fixCard("fix:broken/ai")))
        assertEquals(SetupFix.Backup, SetupFix.of(fixCard("fix:broken/backup")))
        assertEquals(SetupFix.Page(SettingsPath.Value("nightlyReportAccount")), SetupFix.of(fixCard("fix:broken/report")))
        assertEquals(SetupFix.Page(SettingsPath.RememberedScreen), SetupFix.of(fixCard("fix:broken/computer_screen")))
        assertEquals(SetupFix.Card, SetupFix.of(fixCard("fix:broken/voice")))
        assertEquals(SetupFix.Card, SetupFix.of(fixCard("fix:broken/watcher")))
        assertEquals(SetupFix.Card, SetupFix.of(fixCard("fix:broken/card/night")))
        assertEquals(SetupFix.Page(SettingsPath.Phone(PhonePage.Permissions)), SetupFix.of(fixCard("fix:phone-push/alerts")))
        assertEquals(SetupFix.Page(SettingsPath.ComputerSetup), SetupFix.of(fixCard("fix:broken/other")))
        assertEquals(
            SetupFix.Page(SettingsPath.ReconnectNetwork("whatsapp", "WhatsApp")),
            SetupFix.of(fixCard("fix:signed-out/whatsapp")),
        )
        assertEquals(
            SetupFix.Card,
            SetupFix.of(fixCard("fix:signed-out/whatsapp", needs = listOf(Need(Need.Kind.UNKNOWN, "Enter PIN")))),
        )
        assertNull(SetupFix.of(fixCard("fix:broken/ai", isWaiting = false)))
    }

    @Test fun aCardOpenedBeforeItWasReadGoesOnOnlyToAFixElsewhere() {
        for (ref in listOf("fix:broken/ai", "fix:broken/backup", "fix:signed-out/whatsapp", "fix:broken/other")) {
            assertEquals(ref, true, SetupFix.of(fixCard(ref))?.leavesCard)
        }
        // Its card is the fix, or it works again: the card stays.
        assertEquals(false, SetupFix.of(fixCard("fix:broken/voice"))?.leavesCard)
        assertNull(SetupFix.of(fixCard("fix:broken/backup", isWaiting = false))?.leavesCard)
    }

    @Test fun oneSeveralAndFixedLinesMatchSwift() {
        val whatsapp = fixCard("fix:signed-out/whatsapp", title = "WhatsApp is signed out")
        val backup = fixCard("fix:broken/backup", title = "Backup stopped")

        assertNull(SetupLine.of(page()))

        val one = SetupLine.of(page(whatsapp))
        assertTrue(one is SetupLine.Problem)
        assertEquals("WhatsApp is signed out", one!!.title)
        assertEquals(SetupLine.Fixed("WhatsApp is back"), one.afterFix)

        val backupLine = SetupLine.of(page(backup))!!
        assertEquals(SetupLine.Fixed("Working again"), backupLine.afterFix)

        val several = SetupLine.of(page(whatsapp, backup))!!
        assertEquals("2 things need you", several.title)
        assertEquals(SetupLine.Fixed("Everything works again"), several.afterFix)

        assertNull(SetupLine.Fixed("Done").afterFix)
    }

    @Test fun turningSomethingOffSuppressesFixedCelebration() {
        val whatsapp = fixCard("fix:signed-out/whatsapp", title = "WhatsApp is signed out")
        val line = SetupLine.of(page(whatsapp))!!
        assertEquals(
            SetupLine.Fixed("WhatsApp is back"),
            line.afterFix(of = setOf(whatsapp.ref), turnedOff = emptySet()),
        )
        assertNull(
            line.afterFix(of = setOf(whatsapp.ref), turnedOff = setOf(whatsapp.ref)),
        )
    }
}
