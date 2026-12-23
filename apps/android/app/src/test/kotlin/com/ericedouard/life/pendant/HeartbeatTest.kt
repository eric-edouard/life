package com.ericedouard.life.pendant

import android.app.NotificationManager
import android.media.AudioManager
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

private const val NOW = 1_800_000_000_000L
private const val MINUTE = 60_000L

class HeartbeatTest {
    private val free = Moment(focus = false, onCall = false)
    private val held = PendantStatus(syncing = true, link = PendantLink.Held, omi = OmiFacts(copiedAt = NOW - MINUTE, battery = 82, isCharging = true, batteryAt = NOW - MINUTE))
    private val phone = PhoneFacts("1.2.3", "Pixel 9", "Android 16", battery = 0.5, isCharging = false, isSavingPower = false, freeBytes = 7)

    private fun news(status: PendantStatus = held, moment: Moment = free, zone: String = "Europe/Berlin", hasPendant: Boolean = true) =
        HeartbeatNews.of(status, hasPendant, moment, zone, NOW)

    private fun body(status: PendantStatus, moment: Moment = free): JsonObject =
        Heartbeat.body("periodic", status, news(status, moment), phone, since = NOW - MINUTE, now = NOW)

    private fun JsonObject.says(part: String, name: String) = getValue(part).jsonObject[name]?.jsonPrimitive?.content

    @Test fun onlyYesOrNoOfWhatHeDoes() {
        fun moment(filter: Int, mode: Int) = Moment.of(filter, mode)
        assertEquals(free, moment(NotificationManager.INTERRUPTION_FILTER_ALL, AudioManager.MODE_NORMAL))
        for (filter in listOf(NotificationManager.INTERRUPTION_FILTER_PRIORITY, NotificationManager.INTERRUPTION_FILTER_ALARMS, NotificationManager.INTERRUPTION_FILTER_NONE))
            assertEquals(true, moment(filter, AudioManager.MODE_NORMAL).focus)
        assertNull(moment(NotificationManager.INTERRUPTION_FILTER_UNKNOWN, AudioManager.MODE_NORMAL).focus)
        for (mode in listOf(AudioManager.MODE_IN_CALL, AudioManager.MODE_IN_COMMUNICATION)) assertTrue(moment(NotificationManager.INTERRUPTION_FILTER_ALL, mode).onCall)
        assertFalse("it only rings", moment(NotificationManager.INTERRUPTION_FILTER_ALL, AudioManager.MODE_RINGTONE).onCall)
        assertNull("unknown is not said", body(held, Moment(focus = null, onCall = false))["focus"])
    }

    @Test fun oneIsDueAtOnceOnNewsAndElseSeldom() {
        fun reason(next: HeartbeatNews, after: Long) = Heartbeat.reason(news(), NOW - after, next, NOW)
        assertEquals("periodic", Heartbeat.reason(null, 0, news(), NOW))
        assertNull(reason(news(), 5 * 60 * MINUTE))
        assertEquals("periodic", reason(news(), 6 * 60 * MINUTE))
        assertEquals("the clock was set back", "periodic", reason(news(), -MINUTE))
        assertEquals("periodic", reason(news(moment = free.copy(onCall = true)), MINUTE))
        assertEquals("periodic", reason(news(zone = "Asia/Tokyo"), MINUTE))
        assertEquals("disconnect", reason(news(held.copy(link = PendantLink.BluetoothOff)), MINUTE))
        assertEquals("write_failure", reason(news(held.copy(failure = CopyFailure.CantSave)), MINUTE))
    }

    /** Life believes a phone for 20 minutes. */
    @Test fun whileHeIsBusyItIsSaidAgain() {
        val busy = news(moment = free.copy(focus = true))
        assertNull(Heartbeat.reason(busy, NOW - 14 * MINUTE, busy, NOW))
        assertEquals("periodic", Heartbeat.reason(busy, NOW - 15 * MINUTE, busy, NOW))
    }

    @Test fun aLinkThatOnlyComesAndGoesIsNoNews() {
        val away = held.copy(link = PendantLink.Away, apartSince = NOW - MINUTE)
        assertEquals(news(), news(away))
        assertEquals(news(), news(held.copy(link = PendantLink.Resting)))
        assertFalse(news(away.copy(apartSince = NOW - 2 * MINUTE)).isConnected)
        assertFalse(news(hasPendant = false).isConnected)
    }

    /** Every field `HeartbeatUpload` asks for (`apps/voice-server/openapi.json`), in the server's own words. */
    @Test fun itSaysWhatTheServerAsks() {
        val body = body(held.copy(queued = 600, isUploadRefused = true))
        val required = setOf("id", "reason", "observedAt", "build", "connection", "recording", "sync", "pendant", "phone", "incidents", "wakes")
        assertEquals(emptySet<String>(), required - body.keys)
        assertEquals("2027-01-15T08:00:00Z", body.getValue("observedAt").jsonPrimitive.content)
        assertEquals("ready", body.says("connection", "state"))
        assertEquals("unknown", body.says("recording", "state"))
        assertEquals("caught_up", body.getValue("sync").jsonPrimitive.content)
        assertEquals("82", body.says("pendant", "batteryPercent"))
        assertEquals("charging", body.says("pendant", "charging"))
        assertEquals("Pixel 9", body.says("build", "device"))
        assertEquals("60.0", body.says("uploads", "unsentSeconds"))
        assertEquals("true", body.says("uploads", "failing"))
        assertEquals(0, body.getValue("incidents").jsonArray.size)
        assertEquals("disconnected", body(held.copy(link = PendantLink.Away, apartSince = NOW - 3 * MINUTE)).says("connection", "state"))
        assertEquals("bluetooth_off", body(held.copy(link = PendantLink.BluetoothOff)).says("connection", "state"))
    }
}
