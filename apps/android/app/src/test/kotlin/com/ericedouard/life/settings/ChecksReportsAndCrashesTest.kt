package com.ericedouard.life.settings

import com.ericedouard.life.settings.hub.Found

import android.app.ApplicationExitInfo
import com.ericedouard.life.FakePreferences
import com.ericedouard.life.maclink.LifePairing
import com.ericedouard.life.maclink.PairLink
import com.ericedouard.life.maclink.Pairing
import com.ericedouard.life.voiceHttp
import com.ericedouard.life.connection.ConnectionCheck
import com.ericedouard.life.connector.FakeLife
import com.ericedouard.life.connector.FakeLife.Companion.answer
import com.ericedouard.life.connector.MCPClient
import com.ericedouard.life.maclink.MacLink
import com.ericedouard.life.onboarding.PermissionRefusals
import com.ericedouard.life.pairing.AppPairDoor
import com.ericedouard.life.pairing.FlipSeal
import com.ericedouard.life.pairing.PairOffer
import com.ericedouard.life.pairing.PairingStore
import com.ericedouard.life.pendant.LinkState
import com.ericedouard.life.pendant.OmiFacts
import com.ericedouard.life.pendant.PendantKind
import com.ericedouard.life.pendant.PendantLink
import com.ericedouard.life.pendant.PendantStatus
import com.ericedouard.life.pendant.RecordingState
import com.ericedouard.life.shell.Tab
import com.ericedouard.life.shell.TabbedPages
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
import java.io.File
import java.net.InetSocketAddress
import java.nio.file.Files
import java.util.Collections
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.encodeToString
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
            isLinked = true,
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
            assertEquals("true", obj["pendant"]!!.jsonObject["isLinked"].toString())
            assertFalse(capturedBody.contains("null"))
        } finally {
            server.stop(0)
        }
    }

    @Test fun aLevelFromTheEarlierLinkIsLeftOutAndTheNewReadingSendsOneReport() {
        val t0 = 1_700_000_000_000L
        fun beat(status: PendantStatus) = AndroidDeviceSignals.buildHeartbeat(
            reason = HeartbeatReason.Periodic, status = status, phone = HeartbeatPhone(lowPowerMode = false),
            focus = null, onCall = null, nowMillis = t0, zoneId = "UTC",
            build = HeartbeatBuild("1.0", "1", "Android 15", "Pixel 9"),
        ).pendant
        var schedule = HeartbeatSchedule()
        fun due(status: PendantStatus, at: Long): HeartbeatReason? {
            val decision = schedule.evaluate(
                status.link.isUp, status.reportedRecording(PendantKind.Omi), false, false, t0 + at, "UTC", status.hasLinkBattery,
            ) ?: return null
            schedule = decision.next
            return decision.reason
        }

        val read = PendantStatus(
            link = PendantLink.Held, omi = OmiFacts(battery = 64, isCharging = true, batteryAt = t0), isBatteryReadOnLink = true,
        )
        assertEquals(64, beat(read).batteryPercent)
        due(read, 0)
        val away = read.after(LinkState.Waiting, t0 + 1_000L)
        assertNull(beat(away).batteryPercent)
        assertEquals(HeartbeatReason.Disconnect, due(away, 1_000L))

        // Back five minutes later: the level and the charge are the earlier link's.
        val back = away.copy(link = PendantLink.Held)
        assertNull(beat(back).batteryPercent)
        assertNull(beat(back).charging)
        assertEquals(HeartbeatReason.Disconnect, due(back, 300_000L))

        val reread = back.copy(omi = back.omi.copy(battery = 41, batteryAt = t0 + 301_000L), isBatteryReadOnLink = true)
        assertEquals(41, beat(reread).batteryPercent)
        assertEquals(HeartbeatReason.Disconnect, due(reread, 301_000L))
        assertNull(due(reread, 302_000L))

        // An older Omi, let go of after each copy: its level arriving sends nothing of its own.
        val resting = reread.after(LinkState.LetGo, t0 + 303_000L)
        due(resting, 303_000L)
        val copying = resting.copy(link = PendantLink.Copying)
        due(copying, 600_000L)
        assertNull(due(copying.copy(isBatteryReadOnLink = true), 601_000L))
    }

    @Test fun eachRealChangeOfALimitlessPendantSendsOneReport() {
        val t0 = 1_700_000_000_000L
        var schedule = HeartbeatSchedule()
        var now = t0
        fun due(status: PendantStatus, storageLow: Boolean = false): HeartbeatReason? {
            now += 1_000L
            val decision = schedule.evaluate(
                status.link.isUp, status.recordingSaid(PendantKind.Limitless), false, storageLow, now, "UTC", status.hasLinkBattery,
            ) ?: return null
            schedule = decision.next
            return decision.reason
        }
        fun held(recording: RecordingState) = PendantStatus(link = PendantLink.Held, recording = recording)

        // The first word after a report that had none is a change.
        due(held(RecordingState.Unknown))
        assertEquals(HeartbeatReason.Recording, due(held(RecordingState.Recording)))

        // Pause: the ask sends nothing, the answer sends one.
        assertNull(due(held(RecordingState.Asked(false))))
        assertEquals(HeartbeatReason.Recording, due(held(RecordingState.Paused)))
        assertNull(due(held(RecordingState.Paused)))

        // Resume, with another reason sending meanwhile: what was last said is kept.
        assertNull(due(held(RecordingState.Asked(true))))
        assertEquals(HeartbeatReason.StorageIncident, due(held(RecordingState.Asked(true)), storageLow = true))
        assertEquals(HeartbeatReason.Recording, due(held(RecordingState.Recording)))

        // An ask it never confirmed is reported as unknown.
        assertNull(due(held(RecordingState.Asked(false))))
        assertEquals(HeartbeatReason.Recording, due(held(RecordingState.Failed(false))))
        assertEquals(HeartbeatReason.Recording, due(held(RecordingState.Recording)))

        // A lost link forgets the recording state before the link is seen down: one report, once it is.
        assertNull(due(held(RecordingState.Unknown)))
        val away = held(RecordingState.Unknown).after(LinkState.Waiting, now)
        assertEquals(HeartbeatReason.Disconnect, due(away))
        assertNull(due(away))
    }

    @Test fun aLimitlessPendantIsReportedRecordingOnlyWhenItSaidSo() {
        val held = PendantStatus(link = PendantLink.Held)
        assertEquals("unknown", held.reportedRecording(PendantKind.Limitless))
        assertEquals("unknown", held.copy(recording = RecordingState.Asked(true)).reportedRecording(PendantKind.Limitless))
        assertEquals("recording", held.copy(recording = RecordingState.Recording).reportedRecording(PendantKind.Limitless))
        assertEquals("paused", held.copy(recording = RecordingState.Paused).reportedRecording(PendantKind.Limitless))
        assertEquals("recording", held.reportedRecording(PendantKind.Omi))
        assertEquals(
            "unknown",
            AndroidDeviceSignals.buildHeartbeat(
                reason = HeartbeatReason.Periodic, status = held, phone = HeartbeatPhone(lowPowerMode = false),
                focus = null, onCall = null, nowMillis = 0, zoneId = "UTC",
                build = HeartbeatBuild("1.0", "1", "Android 15", "Pixel 9"), kind = PendantKind.Limitless,
            ).recording.state,
        )
    }

    @Test fun firstPairingAndComputerMoveSendImmediateHeartbeatToNewVoiceServer() = runBlocking {
        // Real PairOffer -> AppPairDoor order (proof, life, thread, voice): on a first pairing and on a move to
        // another computer, the post-pairing heartbeat must fire from PairingStore.paired (after pairVoice stores
        // the new voice pairing), never from App.paired (which runs before pairVoice).
        val prefs = FakePreferences()
        val macLink = MacLink(secret = { null }, now = System::currentTimeMillis)
        val pendingJobs = Collections.synchronizedList(mutableListOf<Job>())
        lateinit var pairingStore: PairingStore

        suspend fun sendImmediateHeartbeat() {
            val active = pairingStore.pairing ?: return
            val http = MCPClient(pairingStore).voiceHttp(active, pairingStore.load(), OkHttpClient())
            val upload = AndroidDeviceSignals.buildHeartbeat(
                reason = HeartbeatReason.Periodic,
                status = PendantStatus(link = PendantLink.Held),
                phone = HeartbeatPhone(freeBytes = 10_000_000L, lowPowerMode = false),
                focus = null,
                onCall = null,
                nowMillis = 1_800_000_000_000L,
                zoneId = "UTC",
                build = HeartbeatBuild("1.0", "1", "Android 15", "Pixel 9"),
                isLinked = true,
            )
            VoiceReportAPI(active, http).postHeartbeat(upload)
        }

        pairingStore = PairingStore(
            prefs,
            FlipSeal(),
            paired = { pendingJobs += launch { sendImmediateHeartbeat() } },
            left = {},
        )

        data class SeenBeat(val auth: String?, val body: String)
        val beats1 = Collections.synchronizedList(mutableListOf<SeenBeat>())
        val beats2 = Collections.synchronizedList(mutableListOf<SeenBeat>())

        FakeLife().use { life1 ->
            FakeLife().use { life2 ->
                fun mountVoice(life: FakeLife, beats: MutableList<SeenBeat>) {
                    life.voice { ex ->
                        val body = ex.requestBody.readBytes().decodeToString()
                        when (ex.requestURI.path) {
                            "/voice/switches" -> ex.answer(200, """{"transcription":true,"ai":true}""")
                            "/voice/health/heartbeat" -> {
                                beats += SeenBeat(ex.requestHeaders.getFirst("Authorization"), body)
                                ex.answer(200, """{"stored":true}""")
                            }
                            else -> ex.answer(404, "{}")
                        }
                    }
                }
                mountVoice(life1, beats1)
                mountVoice(life2, beats2)

                var voicePairingDuringReadThread: Pairing? = Pairing("sentinel", "tok")
                val door = AppPairDoor(pairingStore, macLink) {
                    voicePairingDuringReadThread = pairingStore.pairing
                    null
                }

                // 1. First pairing: voice pairing is still null during readThread, then PairingStore.paired sends once.
                val link1 = PairLink(
                    LifePairing(life1.origin, "ABC234"),
                    Pairing("${life1.origin}/voice", "phone"),
                )
                PairOffer(link1).run(door)
                assertNull("voice pairing is not yet stored when App.paired/readThread runs", voicePairingDuringReadThread)
                pendingJobs.toList().forEach { it.join() }
                pendingJobs.clear()

                val creds1 = pairingStore.load()
                assertNotNull(creds1)
                assertEquals(1, beats1.size)
                assertEquals("Bearer ${creds1!!.tokens.access}", beats1.single().auth)
                assertEquals(
                    "true",
                    Json.parseToJsonElement(beats1.single().body).jsonObject["pendant"]!!.jsonObject["isLinked"].toString(),
                )

                // 2. Move to another computer: voice pairing is still the old server during readThread, then
                // PairingStore.paired sends once to the new server with the new token and nothing to the old server.
                val link2 = PairLink(
                    LifePairing(life2.origin, "ABC234"),
                    Pairing("${life2.origin}/voice", "phone"),
                )
                PairOffer(link2, isElsewhere = true).run(door)
                assertEquals("${life1.origin}/voice", voicePairingDuringReadThread?.server)
                pendingJobs.toList().forEach { it.join() }
                pendingJobs.clear()

                val creds2 = pairingStore.load()
                assertNotNull(creds2)
                assertEquals("old server receives no extra heartbeat on move", 1, beats1.size)
                assertEquals("new server receives exactly one heartbeat on move", 1, beats2.size)
                assertEquals("Bearer ${creds2!!.tokens.access}", beats2.single().auth)
                assertEquals(
                    "true",
                    Json.parseToJsonElement(beats2.single().body).jsonObject["pendant"]!!.jsonObject["isLinked"].toString(),
                )
            }
        }

        // Verify production wiring matches: Store's PairingStore.paired launches maybeSendHeartbeat(force = true),
        // and App.paired() does not (the bug on 386cfeac69).
        val srcRoot = File("src/main/kotlin/com/ericedouard/life")
        val storeKt = File(srcRoot, "Store.kt").readText()
        val appKt = File(srcRoot, "App.kt").readText()
        val pairedBlock = storeKt.substringAfter("val pairing: PairingStore = PairingStore(").substringBefore("}, moved = {")
        assertTrue(
            "Store.kt PairingStore.paired must trigger maybeSendHeartbeat(force = true)",
            pairedBlock.contains("maybeSendHeartbeat(force = true)"),
        )
        assertFalse(
            "App.kt must not send the heartbeat before voice pairing completes",
            appKt.contains("maybeSendHeartbeat(force = true)"),
        )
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
            val prefs = FakePreferences()
            val consent = DiagnosticConsent(prefs, outbox) { clock }
            consent.update(true, null, true, 500L)
            assertFalse(consent.isDiagnosticsOn)
            val usage = consent.usagePeriod
            consent.update(true, 100L, true, 500L)
            val first = requireNotNull(consent.diagnosticsPeriod)
            assertEquals(2_000L, consent.diagnosticsSinceMs)
            outbox.enqueue("queued", "/diagnostics", """{"q":1}""", occurredAtMillis = 2_100L)
            assertEquals(1, outbox.list().size)
            consent.choosing(DiagnosticConsent.ERRORS, false)
            consent.update(true, 100L, true, 500L)
            consent.enqueue(first, "late", "{}", 2_200L)
            assertTrue(usage === consent.usagePeriod)
            consent.answered(DiagnosticConsent.ERRORS, false)
            assertEquals(0L, consent.diagnosticsSinceMs)
            assertTrue(outbox.list().isEmpty())

            clock = 3_000L
            val reopened = DiagnosticConsent(prefs, outbox) { clock }
            reopened.update(true, 100L, true, 500L)
            assertFalse(reopened.isDiagnosticsOn)
            reopened.update(true, 200L, true, 500L)
            val next = requireNotNull(reopened.diagnosticsPeriod)
            reopened.enqueue(next, "gap", "{}", 2_500L)
            assertTrue(outbox.list().isEmpty())
            clock = 4_000L
            reopened.update(true, 200L, true, 500L)
            assertTrue(next === reopened.diagnosticsPeriod)
            val continuous = DiagnosticConsent(prefs, outbox) { clock }
            continuous.update(true, 200L, true, 500L)
            assertEquals(3_000L, continuous.diagnosticsSinceMs)
            continuous.update(true, 300L, true, 500L)
            assertEquals(4_000L, continuous.diagnosticsSinceMs)
            continuous.choosing(DiagnosticConsent.USAGE, false)
            continuous.answered(DiagnosticConsent.USAGE, false)
            continuous.update(true, 300L, true, 500L)
            assertFalse(continuous.isAnalyticsOn)
            assertTrue(continuous.isDiagnosticsOn)
            continuous.choosing(DiagnosticConsent.USAGE, true)
            continuous.answered(DiagnosticConsent.USAGE, true)
            continuous.update(false, null, true, 500L)
            assertTrue(continuous.isAnalyticsOn)
            assertFalse(continuous.isDiagnosticsOn)
            continuous.clear()
            assertFalse(continuous.isAnalyticsOn)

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

    @Test fun wave23BucketHelpersBuildersStrictWireShapesAndHooks() {
        // DurationBucket boundaries + non-finite safety
        assertEquals("<2s", PhoneReport.durationBucket(Double.NaN))
        assertEquals("<2s", PhoneReport.durationBucket(-1.0))
        assertEquals("<2s", PhoneReport.durationBucket(1.99))
        assertEquals("2-10s", PhoneReport.durationBucket(2.0))
        assertEquals("2-10s", PhoneReport.durationBucket(9.9))
        assertEquals("10-60s", PhoneReport.durationBucket(10.0))
        assertEquals("60-300s", PhoneReport.durationBucket(60.0))
        assertEquals("300s+", PhoneReport.durationBucket(300.0))
        assertEquals("<2s", PhoneReport.durationBucket(Double.POSITIVE_INFINITY))

        // LatencyBucket boundaries
        assertEquals("<100ms", PhoneReport.latencyBucket(-5L))
        assertEquals("<100ms", PhoneReport.latencyBucket(99L))
        assertEquals("100-500ms", PhoneReport.latencyBucket(100L))
        assertEquals("0.5-2s", PhoneReport.latencyBucket(500L))
        assertEquals("2-10s", PhoneReport.latencyBucket(2_000L))
        assertEquals("10s+", PhoneReport.latencyBucket(10_000L))

        // CountBucket boundaries
        assertEquals("1", PhoneReport.countBucket(0))
        assertEquals("1", PhoneReport.countBucket(1))
        assertEquals("2", PhoneReport.countBucket(2))
        assertEquals("3+", PhoneReport.countBucket(3))
        assertEquals("3+", PhoneReport.countBucket(9))

        val wire = Json { encodeDefaults = true; explicitNulls = false }
        fun keysOf(report: PhoneReport): Set<String> =
            Json.parseToJsonElement(wire.encodeToString(report)).jsonObject.keys

        // app_session
        val session = PhoneReport.appSession("cold", 15.0, "10000001")!!
        assertEquals("app_session", session.event)
        assertEquals("cold", session.startKind)
        assertEquals("10-60s", session.durationBucket)
        assertEquals("android", session.platform)
        assertEquals("10000001", session.phoneBuild)
        assertEquals(setOf("event", "startKind", "durationBucket", "platform", "phoneBuild"), keysOf(session))
        assertNull(PhoneReport.appSession("bogus_start", 5.0))

        // screen_dwell
        val dwell = PhoneReport.screenDwell("settings", 65.0, prevSurface = "ask_life", phoneBuild = "10000001")!!
        assertEquals("screen_dwell", dwell.event)
        assertEquals("settings", dwell.surface)
        assertEquals("ask_life", dwell.prevSurface)
        assertEquals("60-300s", dwell.dwellBucket)
        assertEquals(setOf("event", "surface", "prevSurface", "dwellBucket", "platform", "phoneBuild"), keysOf(dwell))
        assertNull(PhoneReport.screenDwell("settings", 5.0, prevSurface = "settings")!!.prevSurface)
        assertNull(PhoneReport.screenDwell("settings", 5.0, prevSurface = "not_a_surface")!!.prevSurface)
        assertNull(PhoneReport.screenDwell("private_screen", 5.0))

        // read_latency
        val latency = PhoneReport.readLatency("ask_life", 420L, "ok", "10000001")!!
        assertEquals("read_latency", latency.event)
        assertEquals("100-500ms", latency.bucketMs)
        assertEquals("ok", latency.outcome)
        assertEquals(setOf("event", "surface", "bucketMs", "outcome", "platform", "phoneBuild"), keysOf(latency))
        assertNull(PhoneReport.readLatency("unknown", 100L, "ok"))
        assertNull(PhoneReport.readLatency("ask_life", 100L, "cancelled"))

        // network_state_changed
        val net = PhoneReport.networkStateChanged("host_unreachable", durationSeconds = 4.0, phoneBuild = "10000001")!!
        assertEquals("network_state_changed", net.event)
        assertEquals("host_unreachable", net.state)
        assertEquals("2-10s", net.durationBucket)
        assertEquals(setOf("event", "state", "durationBucket", "platform", "phoneBuild"), keysOf(net))
        val netNoDur = PhoneReport.networkStateChanged("offline")!!
        assertEquals(setOf("event", "state", "platform"), keysOf(netNoDur))
        assertNull(PhoneReport.networkStateChanged("wifi"))

        // worker_run (durationBucket uses LatencyBucket per developer-reporting.ts)
        val worker = PhoneReport.workerRun("health_sync", "retry", attempt = 2, durationMs = 1_500L, phoneBuild = "10000001")!!
        assertEquals("worker_run", worker.event)
        assertEquals("health_sync", worker.worker)
        assertEquals("retry", worker.outcome)
        assertEquals("2", worker.attemptBucket)
        assertEquals("0.5-2s", worker.durationBucket)
        assertEquals(setOf("event", "worker", "outcome", "attemptBucket", "durationBucket", "platform", "phoneBuild"), keysOf(worker))
        assertNull(PhoneReport.workerRun("bogus_worker", "ok"))
        assertNull(PhoneReport.workerRun("upload", "cancelled"))

        // push_event
        val push = PhoneReport.pushEvent("card", "received", "10000001")!!
        assertEquals("push_event", push.event)
        assertEquals("card", push.kind)
        assertEquals("received", push.outcome)
        assertEquals(setOf("event", "kind", "outcome", "platform", "phoneBuild"), keysOf(push))
        assertNull(PhoneReport.pushEvent("unknown", "received"))
        assertNull(PhoneReport.pushEvent("token", "dropped"))

        // permission_state
        val perm = PhoneReport.permissionState("notifications", "denied_permanently", "10000001")!!
        assertEquals("permission_state", perm.event)
        assertEquals("notifications", perm.permission)
        assertEquals("denied_permanently", perm.state)
        assertEquals(setOf("event", "permission", "state", "platform", "phoneBuild"), keysOf(perm))
        assertNull(PhoneReport.permissionState("camera", "granted"))
        assertNull(PhoneReport.permissionState("location", "asked"))

        // TabbedPages dwell callback
        var clockMs = 1_000L
        val dwells = mutableListOf<Triple<String, String?, Double>>()
        var period: Any? = Any()
        val pages = TabbedPages(
            usagePeriod = { period },
            nowMillis = { clockMs },
            onDwell = { surface, prev, sec -> dwells += Triple(surface, prev, sec) },
        )
        clockMs = 6_000L
        pages.tap(Tab.Messaging)
        assertEquals(listOf(Triple("ask_life", null, 5.0)), dwells)
        clockMs = 9_000L
        pages.wentAway(clockMs)
        assertEquals(Triple("chat_list", "ask_life", 3.0), dwells.last())

        period = null
        pages.tap(Tab.Life)
        period = Any()
        pages.tap(Tab.Messaging)
        assertEquals(2, dwells.size)
        clockMs += 2000
        pages.tap(Tab.Life)
        assertEquals(Triple("chat_list", null, 2.0), dwells.last())

        // PermissionRefusals outcome callback
        val outcomes = mutableListOf<Pair<String, String>>()
        val refusals = PermissionRefusals(FakePreferences()) { p, s -> outcomes += p to s }
        refusals.isForGood("android.permission.POST_NOTIFICATIONS", isGranted = false, isExplained = true)
        refusals.isForGood("android.permission.POST_NOTIFICATIONS", isGranted = false, isExplained = false)
        refusals.isForGood("android.permission.ACCESS_FINE_LOCATION", isGranted = true, isExplained = false)
        assertEquals(
            listOf(
                "notifications" to "denied",
                "notifications" to "denied_permanently",
                "location" to "granted",
            ),
            outcomes,
        )
    }
}
