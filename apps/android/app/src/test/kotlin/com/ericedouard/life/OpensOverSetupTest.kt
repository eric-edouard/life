package com.ericedouard.life

import com.ericedouard.life.cards.CardPage
import com.ericedouard.life.settings.hub.PairPage
import com.ericedouard.life.settings.SettingsPath
import com.ericedouard.life.settings.hub.SettingsPathPage
import com.ericedouard.life.shell.TabbedPages
import com.ericedouard.life.voice.RecordVoicePage
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** Which pages setup lets through, and that Back from Updates is the step he left. */
class OpensOverSetupTest {
    private val pages = TabbedPages(nowMillis = { 0L })
    private val updates = SettingsPathPage(SettingsPath.Updates)
    private fun isOverSetup() = opensOverSetup(pages.top.page)

    @Test fun updatesOpensOverSetupAndBackIsSetup() {
        assertFalse(isOverSetup())
        pages.open(updates)
        assertTrue(isOverSetup())
        pages.back()
        assertFalse(isOverSetup())
    }

    @Test fun updatesOverASignInOrAVoiceSampleGoesBackToIt() {
        for (page in listOf(SettingsPathPage(SettingsPath.ReconnectNetwork("signal", "Signal")), RecordVoicePage())) {
            pages.open(page)
            pages.open(updates)
            assertTrue(isOverSetup())
            pages.back()
            assertEquals(page, pages.top.page)
            assertTrue(isOverSetup())
            pages.back()
            assertFalse(isOverSetup())
        }
    }

    @Test fun anyOtherPageStaysUnderSetup() {
        assertTrue(opensOverSetup(PairPage))
        assertFalse(opensOverSetup(CardPage("dec_a")))
        assertFalse(opensOverSetup(SettingsPathPage(SettingsPath.MessagingNetworks)))
    }
}
