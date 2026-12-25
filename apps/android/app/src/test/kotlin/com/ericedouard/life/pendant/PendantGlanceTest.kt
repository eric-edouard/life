package com.ericedouard.life.pendant

import com.ericedouard.life.pendant.PendantGlance.Tone
import com.ericedouard.life.settings.phone.PhoneSettings
import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

private const val NOW = 1_800_000_000_000L
private const val MINUTE = 60_000L

/** The widget says what the Pendant page says, shorter. */
class PendantGlanceTest {
    private val omi = OmiFacts(copiedAt = NOW - MINUTE, battery = 82, isCharging = false, batteryAt = NOW - MINUTE)
    private val fine = PendantStatus(syncing = true, link = PendantLink.Held, omi = omi)

    private fun glance(status: PendantStatus, hasPendant: Boolean = true, isSyncOn: Boolean = true, access: NearbyAccess = NearbyAccess.Allowed) =
        PendantGlance.of(PendantReading.of(status, hasPendant, isSyncOn, access, PhoneSettings(), NOW), status.omi, NOW) { "9:41" }

    @Test fun itSaysTheStateHowFreshAndTheBattery() {
        assertEquals(PendantGlance("Synced", "9:41", "82%", Tone.Fine), glance(fine))
        assertEquals("Pendant. Synced. 9:41. Battery 82%", glance(fine).sentence)
        assertEquals(PendantGlance("Sync is off", "Last synced 9:41", "82%", Tone.Off), glance(fine, isSyncOn = false))
        assertEquals(PendantGlance("Paused", "Last synced 9:41", "82%", Tone.Off), glance(fine.copy(recording = RecordingState.Paused)))
        assertEquals(PendantGlance("Not synced yet", "", null, Tone.Off), glance(PendantStatus(syncing = true)))
        assertEquals(PendantGlance("No pendant", "Open Life to pair one.", null, Tone.Off), glance(fine, hasPendant = false))
    }

    @Test fun aProblemSaysWhatToDo() {
        assertEquals(PendantGlance("Out of range", "Bring it within a few metres.", "82%", Tone.NeedsHim), glance(fine.copy(link = PendantLink.Away, apartSince = NOW - 2 * MINUTE)))
        assertEquals(PendantGlance("Not connected", "Allow Nearby devices for Life.", "82%", Tone.NeedsHim), glance(fine, access = NearbyAccess.NotAsked))
    }

    /** The app starts anew after its end: nothing was copying, and an old battery level has its hour. */
    @Test fun afterTheAppEndedNothingIsSaidAsNow() {
        val old = PendantStatus(omi = omi.copy(copiedAt = NOW - 60 * MINUTE, batteryAt = NOW - 60 * MINUTE))
        assertEquals(PendantGlance("Synced", "9:41", "82% at 9:41", Tone.Fine), glance(old))
    }

    @Test fun itIsDrawnAgainWhenTheClockAloneChangesIt() {
        assertEquals(NOW + 14 * MINUTE + 1, PendantGlance.changesAt(fine, NOW))
        assertEquals(NOW + MINUTE, PendantGlance.changesAt(fine.copy(apartSince = NOW - MINUTE), NOW))
        assertNull(PendantGlance.changesAt(PendantStatus(), NOW))
    }

    /** The launcher reads resources, so the widget's colours are a copy of `Brand`'s. */
    @Test fun itsColoursAreTheBrands() {
        for ((folder, isDark) in listOf("values" to false, "values-night" to true)) {
            val held = Regex("name=\"widget_(\\w+)\">#(\\w{6})").findAll(File("src/main/res/$folder/colors.xml").readText()).associate { it.groupValues[1] to it.groupValues[2] }
            val brand = com.ericedouard.life.ui.Brand(isDark)
            val wanted = mapOf("card" to brand.card, "ink" to brand.ink, "muted" to brand.muted, "flag" to brand.flag, "ok" to brand.ok)
            assertEquals(wanted.mapValues { "%06X".format((it.value.value shr 32).toLong() and 0xFFFFFF) }, held)
        }
    }
}
