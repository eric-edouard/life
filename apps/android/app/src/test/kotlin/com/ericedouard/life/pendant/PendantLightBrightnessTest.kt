package com.ericedouard.life.pendant

import com.ericedouard.life.FakePreferences
import com.ericedouard.life.settings.SettingNames
import com.ericedouard.life.settings.phone.PhoneSettings
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

/** Regression tests for Gap 52 (pendant Hey Life copy) and Gap 24 (Android pendant LED brightness over BLE). */
class PendantLightBrightnessTest {
    @get:Rule val folder = TemporaryFolder()

    @Test fun pendantSheetHeyLifeCopyIsHonest() {
        assertFalse(HEY_LIFE_NOTE.contains("doesn’t give instant", ignoreCase = true))
        assertFalse(HEY_LIFE_NOTE.contains("doesn't give instant", ignoreCase = true))
        assertTrue(HEY_LIFE_NOTE.contains("Hey Life"))
    }

    @Test fun androidSettingsAreEnabledInSettingNames() {
        for (key in listOf(
            "voice.heyLifeTranscriber",
            "openAppAfterMinutes",
            "phone.pendantLight",
            "phone.pendantLightOff",
            "phone.composerScreenCapture",
        )) {
            assertFalse("$key must not be marked notOnAndroid", key in SettingNames.notOnAndroid)
        }
    }

    @Test fun limitlessSetLedBrightnessMatchesIosWireEncoding() {
        fun hexAt(level: Int): String {
            val encoded = Fragment(
                index = 9,
                sequence = 0,
                count = 1,
                payload = LimitlessCommand.SetLedBrightness(level).message(request = 10),
            ).encoded
            return encoded.joinToString("") { "%02x".format(it) }
        }
        // Exact wire vectors from iOS `apps/ios/Kit/Tests/PendantProtocolTests/CodecTests.swift:77-78`.
        assertEquals("080910001801220cd201020800f20104080a1000", hexAt(0))
        assertEquals("080910001801220cd201020832f20104080a1000", hexAt(50))
    }

    @Test fun phoneSettingsWantedLightRespectsOffAndClamp() {
        assertNull(PhoneSettings().wantedLight)
        assertEquals(0, PhoneSettings(pendantLight = 65, isPendantLightOff = true).wantedLight)
        assertEquals(35, PhoneSettings(pendantLight = 35, isPendantLightOff = false).wantedLight)
        assertEquals(100, PhoneSettings(pendantLight = 150, isPendantLightOff = false).wantedLight)
    }

    @Test fun omiAppliesWantedLightOnceResetsOnPendantChangeAndIsolatesFailure() = runBlocking {
        val prefs = FakePreferences()
        val store = PendantStore(prefs).apply { recorder = "AA:BB:CC:DD:EE:01" }
        val outbox = Outbox(folder.root)
        val alerts = PendantAlerts(FakePreferences(), PendantAlertsTest.Shade(), { true }, { PendantKind.Omi }, { 1_800_000_000_000L }) { PhoneSettings() }
        val ring = FakeOmi(ringId = 1L)
        val written = mutableListOf<Int>()
        var failWrite = false
        val device = object : OmiDevice, OmiRing by ring {
            override suspend fun setClock(unixMillis: Long) = Unit
            override suspend fun battery() = OmiBattery(80, false)
            override suspend fun firmware() = "3.0.24"
            override suspend fun model() = "Omi CV 1"
            override suspend fun setLightBrightness(level: Int): Boolean {
                if (failWrite) throw IllegalStateException("GATT write refused")
                written += level
                return true
            }
        }
        var wanted: Int? = 35
        val copies = OmiCopies(
            "AA:BB:CC:DD:EE:01", store, outbox, alerts,
            stayAwake = {}, upload = {}, phoneFree = { 8L shl 30 },
            wantedLight = { wanted }, now = { 1_800_000_000_000L },
        )

        // First copy applies wanted light once.
        copies.copy(device) {}
        assertEquals(listOf(35), written)
        assertEquals(35, store.lastLightBrightnessSent)

        // Second copy with same level does not resend.
        ring.connect()
        copies.copy(device) {}
        assertEquals(listOf(35), written)

        // Write failure does not break the copy and leaves lastLightBrightnessSent unchanged.
        wanted = 10
        failWrite = true
        ring.connect()
        copies.copy(device) {}
        assertEquals(listOf(35), written)
        assertEquals(35, store.lastLightBrightnessSent)

        // Switching pendant clears lastLightBrightnessSent so the new pendant receives brightness.
        failWrite = false
        wanted = 35
        store.recorder = "AA:BB:CC:DD:EE:02"
        assertNull(store.lastLightBrightnessSent)
        ring.connect()
        copies.copy(device) {}
        assertEquals(listOf(35, 35), written)
    }

    @Test fun limitlessAppliesWantedLightOnConnectAndLiveChange() = runBlocking {
        val store = PendantStore(FakePreferences()).apply { recorder = "11:22:33:44:55:66" }
        val outbox = Outbox(folder.root)
        val alerts = PendantAlerts(FakePreferences(), PendantAlertsTest.Shade(), { true }, { PendantKind.Limitless }, { 1_800_000_000_000L }) { PhoneSettings() }
        val pendant = FakeLimitless()
        pendant.connect()
        val copies = LimitlessCopies(
            "11:22:33:44:55:66", store, outbox, alerts,
            stayAwake = {}, rest = {}, upload = {}, pressed = { _, _ -> }, phoneFree = { 8L shl 30 },
            watchedMillis = { 10_000 }, waits = LimitlessCopies.Waits(reply = 300, idle = 80, flush = 10, confirm = 20),
            wantedLight = { 65 },
        )
        val serving = async { runCatching { copies.serve(pendant) {} } }
        withTimeout(5_000) {
            while (pendant.sent.none { it == LimitlessCommand.SetLedBrightness(65) }) delay(5)
            store.lightAsked.trySend(0)
            while (pendant.sent.none { it == LimitlessCommand.SetLedBrightness(0) }) delay(5)
        }
        pendant.drop()
        withTimeout(5_000) { serving.await() }
        assertEquals(
            listOf(LimitlessCommand.SetLedBrightness(65), LimitlessCommand.SetLedBrightness(0)),
            pendant.sent.filterIsInstance<LimitlessCommand.SetLedBrightness>(),
        )
        assertEquals(0, store.lastLightBrightnessSent)
    }
}
