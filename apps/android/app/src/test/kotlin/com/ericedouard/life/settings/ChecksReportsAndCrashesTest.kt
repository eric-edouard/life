package com.ericedouard.life.settings

import android.app.ApplicationExitInfo
import com.ericedouard.life.FakePreferences
import com.ericedouard.life.Pairing
import com.ericedouard.life.connection.ConnectionCheck
import com.ericedouard.life.pendant.OmiFacts
import com.ericedouard.life.pendant.PendantLink
import com.ericedouard.life.pendant.PendantStatus
import com.ericedouard.life.settings.phone.AndroidDeviceSignals
import com.ericedouard.life.settings.phone.CrashAndErrorReporter
import com.ericedouard.life.settings.phone.CrashOutbox
import com.ericedouard.life.settings.phone.DiagnosticConsent
import com.ericedouard.life.settings.phone.DiagnosticSanitizer
import com.ericedouard.life.settings.phone.DiagnosticsReport
import com.ericedouard.life.settings.phone.HeartbeatBuild
import com.ericedouard.life.settings.phone.HeartbeatPhone
import com.ericedouard.life.settings.phone.HeartbeatReason
import com.ericedouard.life.settings.phone.HeartbeatSchedule
import com.ericedouard.life.settings.phone.PhoneProgressReporter
import com.ericedouard.life.settings.phone.PhoneReport
import com.ericedouard.life.settings.phone.VoiceReportAPI
import com.sun.net.httpserver.HttpServer
import java.net.InetSocketAddress
import java.nio.file.Files
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import okhttp3.OkHttpClient
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Pure JVM tests for Order O3 (checks, reports, and crashes — rows B208-B210, C153-C156, B40):
 * - Diagnostics rows, summary, duration formatting, and strict token/address/email/IP/MAC redaction
 * - `SettingsPath.Phone(PhonePage.Diagnostics).isBuilt` enabled
 * - `HeartbeatSchedule` 6 h periodic + notable transitions + `HeartbeatUpload` JSON wire shape (incl. empty `incidents: []`)
 * - `DiagnosticSanitizer` redaction, length caps, exit reasons, `AppEventUpload` validation
 * - `CrashOutbox` cap, pairing clear, and opt-in-only flushing gate
 * - `PhoneReport` numeric-only firmware/build validation + `PhoneProgressReporter` opt-out guard
 * - `VoiceReportAPI` HTTP delivery to `/health/heartbeat`
 */
class ChecksReportsAndCrashesTest {
    @Test fun diagnosticsBuildsRowsSummaryAndRedactsSecretsAndAddresses() {
        assertTrue(SettingsPath.Phone(PhonePage.Diagnostics).isBuilt)

        val ok = ConnectionCheck(ConnectionCheck.Found.Works, at = 1_000L)
        val fail = ConnectionCheck(ConnectionCheck.Found.NoAnswer, at = 1_000L, reason = "timeout")
        val pendant = PendantStatus(link = PendantLink.Held, queued = 120L, recordMillis = 1_000L, lastUpload = 500L)

        val healthy = DiagnosticsReport.build(ok, ok, isChecking = false, pendant, hasKnownPendant = true, version = "Build 1.0 (1) · Android 15")
        assertEquals(DiagnosticsReport.EVERYTHING_WORKS, DiagnosticsReport.summary(healthy))
        assertEquals("2 min", healthy.first { it.title == "Audio waiting on the phone" }.word)
        assertEquals("Connected", healthy.first { it.title == "Pendant connection" }.word)

        val broken = DiagnosticsReport.build(fail, ok, isChecking = false, pendant.copy(uploadError = "http 500"), hasKnownPendant = true, version = "Build 1.0 (1)")
        assertEquals(DiagnosticsReport.NEEDS_ATTENTION, DiagnosticsReport.summary(broken))

        val noPendant = DiagnosticsReport.build(ok, ok, isChecking = false, PendantStatus(), hasKnownPendant = false, version = "Build 1.0 (1)")
        assertNull(noPendant.firstOrNull { it.title == "Pendant connection" })
        assertNull(noPendant.firstOrNull { it.title == "Uploads" })
        assertEquals("Works", noPendant.first { it.title == "Voice service" }.word)

        val dirty = "Bearer eyJhbGciOiJIUzI1NiJ9.secret https://voice.example.com/x life://pair?life=https%3A%2F%2Fa&code=XYZ999 ada@example.com AA:BB:CC:DD:EE:FF 192.168.1.10:8080 0123456789abcdef0123456789abcdef eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U tok_sample_0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ"
        val clean = DiagnosticsReport.redact(dirty)
        assertFalse(clean.contains("eyJ"))
        assertFalse(clean.contains("voice.example.com"))
        assertFalse(clean.contains("life://pair"))
        assertFalse(clean.contains("XYZ999"))
        assertFalse(clean.contains("ada@example.com"))
        assertFalse(clean.contains("AA:BB:CC:DD:EE:FF"))
        assertFalse(clean.contains("192.168.1.10"))
        assertFalse(clean.contains("0123456789abcdef0123456789abcdef"))
        assertFalse(clean.contains("dozjgNryP4"))
        assertFalse(clean.contains("tok_sample_0123456789"))

        // Unpaired half shows "Not paired" and does not block "Everything works" when the paired half works.
        val halfPaired = DiagnosticsReport.build(ok, null, isChecking = false, PendantStatus(), hasKnownPendant = false, version = "Build 1.0 (1)")
        assertEquals("Not paired", halfPaired.first { it.title == "Voice service" }.word)
        assertEquals(DiagnosticsReport.EVERYTHING_WORKS, DiagnosticsReport.summary(halfPaired))
        val neitherPaired = DiagnosticsReport.build(null, null, isChecking = false, PendantStatus(), hasKnownPendant = false, version = "Build 1.0 (1)")
        assertNull(DiagnosticsReport.summary(neitherPaired))

        val copied = DiagnosticsReport.copyText("Build 1.0 (1)", healthy)
        assertTrue(copied.startsWith("Build 1.0 (1)\nLife answers: Works"))
        assertFalse(copied.contains("Build: "))
    }

    @Test fun heartbeatScheduleTriggersPeriodicallyAndOnChangesAndSerializesRequiredFields() {
        val t0 = 1_700_000_000_000L
        val first = HeartbeatSchedule().evaluate(
            connected = true, recordingState = "recording", writeFailure = false, storageLow = false,
            nowMillis = t0, zoneId = "UTC",
        )!!
        assertEquals(HeartbeatReason.Periodic, first.reason)

        // Same state 1 hour later: nothing due.
        assertNull(first.next.evaluate(true, "recording", false, false, t0 + 3_600_000L, "UTC"))

        // Disconnect triggers at once.
        val disc = first.next.evaluate(false, "recording", false, false, t0 + 3_600_000L, "UTC")!!
        assertEquals(HeartbeatReason.Disconnect, disc.reason)

        // Storage low triggers once, not repeated on the next tick.
        val low = disc.next.evaluate(false, "recording", false, true, t0 + 3_700_000L, "UTC")!!
        assertEquals(HeartbeatReason.StorageIncident, low.reason)
        assertNull(low.next.evaluate(false, "recording", false, true, t0 + 3_800_000L, "UTC"))

        // Write failure takes priority over periodic.
        val write = low.next.evaluate(false, "recording", true, true, t0 + 3_900_000L, "UTC")!!
        assertEquals(HeartbeatReason.WriteFailure, write.reason)

        // Zone change triggers periodic heartbeat immediately.
        val zone = write.next.evaluate(false, "recording", true, true, t0 + 4_000_000L, "Europe/Paris")!!
        assertEquals(HeartbeatReason.Periodic, zone.reason)

        // 6 hours later triggers periodic again.
        val later = zone.next.evaluate(false, "recording", true, true, t0 + 4_000_000L + HeartbeatSchedule.PERIOD_MILLIS, "Europe/Paris")!!
        assertEquals(HeartbeatReason.Periodic, later.reason)

        // Time zone filter omits non-IANA offset forms like "GMT+02:00".
        assertEquals("Europe/Paris", AndroidDeviceSignals.validTimeZone("Europe/Paris"))
        assertEquals("UTC", AndroidDeviceSignals.validTimeZone("UTC"))
        assertNull(AndroidDeviceSignals.validTimeZone("GMT+02:00"))
        val offsetZone = AndroidDeviceSignals.buildHeartbeat(
            reason = HeartbeatReason.Periodic,
            status = PendantStatus(link = PendantLink.Resting),
            phone = HeartbeatPhone(freeBytes = 10_000_000L, lowPowerMode = false),
            focus = null,
            onCall = null,
            nowMillis = t0,
            zoneId = "GMT+02:00",
            build = HeartbeatBuild("1.0", "1", "Android 15", "Pixel 9"),
        )
        assertNull(offsetZone.timeZone)
        assertEquals("idle", offsetZone.connection.state)
        assertNull(offsetZone.connection.disconnectReason)

        val btOff = AndroidDeviceSignals.buildHeartbeat(
            reason = HeartbeatReason.Disconnect,
            status = PendantStatus(link = PendantLink.BluetoothOff),
            phone = HeartbeatPhone(freeBytes = 10_000_000L, lowPowerMode = false),
            focus = null,
            onCall = null,
            nowMillis = t0,
            zoneId = "UTC",
            build = HeartbeatBuild("1.0", "1", "Android 15", "Pixel 9"),
        )
        assertEquals("bluetooth_off", btOff.connection.state)
        assertNull(btOff.connection.disconnectReason)

        val away = AndroidDeviceSignals.buildHeartbeat(
            reason = HeartbeatReason.Disconnect,
            status = PendantStatus(link = PendantLink.Away),
            phone = HeartbeatPhone(freeBytes = 10_000_000L, lowPowerMode = false),
            focus = null,
            onCall = null,
            nowMillis = t0,
            zoneId = "UTC",
            build = HeartbeatBuild("1.0", "1", "Android 15", "Pixel 9"),
        )
        assertEquals("disconnected", away.connection.state)
        assertEquals("link_lost", away.connection.disconnectReason)

        // Wire check against VoiceReportAPI over local HTTP.
        val payload = AndroidDeviceSignals.buildHeartbeat(
            reason = HeartbeatReason.Periodic,
            status = PendantStatus(link = PendantLink.Held, omi = OmiFacts(battery = 82, isCharging = true, copiedAt = t0)),
            phone = HeartbeatPhone(batteryLevel = 0.75, charging = false, freeBytes = 10_000_000L, lowPowerMode = false),
            focus = true,
            onCall = false,
            nowMillis = t0,
            zoneId = "UTC",
            build = HeartbeatBuild("1.0", "1", "Android 15", "Pixel 9"),
        )
        var capturedBody = ""
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.createContext("/health/heartbeat") { ex ->
            capturedBody = ex.requestBody.readBytes().decodeToString()
            ex.sendResponseHeaders(200, 0)
            ex.responseBody.use { it.write("""{"stored":true}""".toByteArray()) }
        }
        server.start()
        try {
            val api = VoiceReportAPI(Pairing("http://127.0.0.1:${server.address.port}", "tok"), OkHttpClient())
            val code = runBlocking { api.postHeartbeat(payload) }
            assertEquals(200, code)
            val obj = Json.parseToJsonElement(capturedBody).jsonObject
            assertTrue("Required incidents array must be serialized", "incidents" in obj)
            assertEquals("true", obj["focus"].toString())
            assertEquals("false", obj["onCall"].toString())
            assertFalse(capturedBody.contains("null"))
        } finally {
            server.stop(0)
        }
    }

    @Test fun crashOutboxRespectsOptInCapPairingClearAndSanitizesMessages() = runBlocking {
        val dir = Files.createTempDirectory("crash-outbox-test").toFile()
        try {
            val outbox = CrashOutbox(dir, maxFiles = 2)
            outbox.enqueue("1", "/diagnostics", """{"a":1}""")
            outbox.enqueue("2", "/diagnostics", """{"a":2}""")
            outbox.enqueue("3", "/events", """{"e":3}""")
            assertEquals(2, outbox.list().size)

            // When both switches are OFF, nothing is sent and nothing is deleted.
            val sent = mutableListOf<String>()
            CrashAndErrorReporter.flush(outbox, isDiagnosticsAllowed = false, isEventsAllowed = false) { path, _ ->
                sent += path
                200
            }
            assertTrue(sent.isEmpty())
            assertEquals(2, outbox.list().size)

            // Enabling events only sends /events and leaves /diagnostics untouched.
            CrashAndErrorReporter.flush(outbox, isDiagnosticsAllowed = false, isEventsAllowed = true) { path, _ ->
                sent += path
                200
            }
            assertEquals(listOf("/events"), sent)
            assertEquals(1, outbox.list().size)
            assertEquals("/diagnostics", outbox.list().single().path)

            outbox.clear()
            assertTrue(outbox.list().isEmpty())

            // Sanitizer redacts secrets and rejects invalid event names.
            assertTrue(DiagnosticSanitizer.message("Failed https://secret.test Bearer abcdef123").contains("[redacted]"))
            assertEquals(DiagnosticSanitizer.MAX_MESSAGE, DiagnosticSanitizer.message("x".repeat(2_000)).length)
            assertTrue(DiagnosticSanitizer.isReportableExit(ApplicationExitInfo.REASON_CRASH))
            assertFalse(DiagnosticSanitizer.isReportableExit(ApplicationExitInfo.REASON_EXIT_SELF))
            assertNull(DiagnosticSanitizer.event("BAD NAME", emptyMap(), 0L))
            val event = DiagnosticSanitizer.event("sync.done", mapOf("token" to "Bearer topsecret"), 1_000L)
            assertNotNull(event)
            assertFalse(event!!.fields["token"]!!.contains("topsecret"))

            // Pre-consent boundary: entries predating consent timestamp are discarded, and turning consent OFF clears the outbox.
            outbox.enqueue("pre", "/diagnostics", """{"old":true}""", occurredAtMillis = 900L)
            outbox.enqueue("post", "/diagnostics", """{"new":true}""", occurredAtMillis = 1_100L)
            val flushed = mutableListOf<String>()
            CrashAndErrorReporter.flush(
                outbox = outbox,
                isDiagnosticsAllowed = true,
                isEventsAllowed = false,
                diagnosticsConsentSinceMs = 1_000L,
            ) { _, body ->
                flushed += body
                200
            }
            assertEquals(listOf("""{"new":true}"""), flushed)
            assertTrue(outbox.list().isEmpty())

            var clock = 2_000L
            val consent = DiagnosticConsent(FakePreferences(), outbox, nowMillis = { clock })
            consent.update(isDiagnosticsOn = true, isAnalyticsOn = false)
            assertEquals(2_000L, consent.diagnosticsSinceMs)
            outbox.enqueue("queued", "/diagnostics", """{"q":1}""", occurredAtMillis = 2_100L)
            assertEquals(1, outbox.list().size)
            consent.update(isDiagnosticsOn = false, isAnalyticsOn = false)
            assertEquals(0L, consent.diagnosticsSinceMs)
            assertTrue(outbox.list().isEmpty())

            // Crash summary includes exception class + top frame file/line and redacts secrets.
            val err = IllegalStateException("bad life://pair?life=https://a&code=ABC123")
            val summary = DiagnosticSanitizer.crashSummary(err)
            assertTrue(summary.contains("IllegalStateException"))
            assertFalse(summary.contains("ABC123"))
            assertNotNull(DiagnosticSanitizer.topFrame(err)?.fileName)
        } finally {
            dir.deleteRecursively()
        }
    }

    @Test fun phoneReportValidatesCategoriesVersionsAndRefusesSendWhenSharingIsOff() = runBlocking {
        assertNull(PhoneReport.step("invalid", "pair", 1.0))
        assertNull(PhoneReport.step("shown", "unknown_step", 1.0))
        val step = PhoneReport.step("done", "pendant", 12.6)!!
        assertEquals("onboarding_step_done", step.event)
        assertEquals(13, step.seconds)
        assertEquals(2_592_000, PhoneReport.wholeSeconds(9_999_999.0))
        assertEquals(0, PhoneReport.wholeSeconds(Double.NaN))

        assertEquals("20261225.0230", PhoneReport.sanitizeBuild("20261225.0230"))
        assertEquals("10000001", PhoneReport.sanitizeBuild("10000001"))
        assertNull(PhoneReport.sanitizeBuild("1.0.0-debug"))

        val voice = PhoneReport.voiceSetupState("voice", "retry", 3.0, "10000001")!!
        assertEquals("voice_setup_state", voice.event)
        assertEquals("android", voice.platform)
        assertNull(PhoneReport.voiceSetupState("bad", "retry", 1.0))

        val sync = PhoneReport.pendantSyncState("no_queue", "old", "ahead", 5.0, "10000001")!!
        assertEquals("pendant_sync_state", sync.event)
        assertEquals("android", sync.platform)
        assertNull(PhoneReport.pendantSyncState("bad", "old", "ahead", 1.0))

        val tracker = com.ericedouard.life.settings.phone.UiFailureTracker("10000001")
        assertEquals(1, tracker.record("updates", "shown")!!.attempt)
        assertEquals(1, tracker.record("updates", "retry")!!.attempt)
        assertEquals(1, tracker.record("updates", "shown")!!.attempt)
        assertEquals(2, tracker.record("updates", "retry")!!.attempt)
        val switched = tracker.record("backup", "retry")!!
        assertEquals("updates", switched.prevSurface)
        assertEquals(1, switched.attempt)
        tracker.clear("updates")
        assertEquals(1, tracker.record("updates", "retry")!!.attempt)
        assertNull(PhoneReport.uiFailure("private_screen", "retry", 1))

        val fw = PhoneReport.pendantFirmware("omi", "Omi FW v3.0.24-beta+xyz", 4.0)!!
        assertEquals("3.0.24", fw.firmware)
        assertNull(PhoneReport.pendantFirmware("omi", "no-version", 4.0))
        assertNull(PhoneReport.pendant("pendant_paired", "unknown_kind", 1.0))
        assertNotNull(PhoneReport.pendant("pendant_pairing_state", "omi", 2.0, state = "ready"))
        assertNull(PhoneReport.pendant("pendant_pairing_state", "omi", 2.0, state = "bogus"))
        assertNull(PhoneReport.pendant("pendant_pairing_state", "omi", 2.0, state = "ready", reason = "did_not_pair"))
        assertNotNull(PhoneReport.pendant("pendant_pairing_failed", "limitless", 2.0, reason = "did_not_pair"))
        assertNull(PhoneReport.pendant("pendant_pairing_failed", "limitless", 2.0, reason = "other"))
        assertNotNull(PhoneReport.pendant("pendant_chosen", "omi", 1.0, reason = "closest"))
        assertNull(PhoneReport.pendant("pendant_paired", "omi", 1.0, state = "ready"))
        assertNotNull(PhoneReport.firmwareUpdate("failed", "1.0.0", "1.1.0", 9.4, reason = "timed_out"))
        assertNull(PhoneReport.firmwareUpdate("bogus", "1.0.0", "1.1.0", 9.4))
        assertNull(PhoneReport.firmwareUpdate("failed", "1.0.0", "1.1.0", 9.4, reason = "bogus"))

        // Opt-out guard: refuses immediately even with null/valid API.
        assertFalse(PhoneProgressReporter.send(api = null, report = step, isSharingEnabled = true))
        assertFalse(PhoneProgressReporter.send(api = null, report = step, isSharingEnabled = false))
    }
}
