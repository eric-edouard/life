package com.ericedouard.life.cards

import com.ericedouard.life.answers.BankApp
import com.ericedouard.life.answers.Need
import com.ericedouard.life.answers.NeedRow
import com.ericedouard.life.answers.RequestForOwner
import com.ericedouard.life.answers.RequestForOwner.ComputerHandoff
import com.ericedouard.life.answers.RequestForOwner.DesktopSurface
import com.ericedouard.life.answers.RequestForOwner.PlanStep
import com.ericedouard.life.answers.bankApp
import com.ericedouard.life.answers.needsFoot
import com.ericedouard.life.answers.payCode
import com.ericedouard.life.answers.wireJson
import com.ericedouard.life.connector.Appointment
import com.ericedouard.life.connector.AppointmentChange
import com.ericedouard.life.connector.FakeLife
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.connector.MCPClient
import com.ericedouard.life.pageOf
import com.ericedouard.life.ui.qrSquares
import java.io.File
import java.time.Instant
import java.time.ZoneId
import java.time.ZoneOffset
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

/** Pure JVM tests covering Order T1 (A129, A130, A131, A133, A134, A135, A136, A138, A146) against shared fixtures. */
class CardNeedsAndAppointmentTest {
    private fun fixture(name: String) = File("../../../fixtures/wire/life/$name").readText()

    private fun cardWithNeeds(needsJson: String, doneSeenBy: String = "payment"): RequestForOwner =
        wireJson.decodeFromString(
            """{"ref":"dec_1","cardVersion":"0000000000000000","group":"agent question","title":"t","question":"q","asker":"a","options":[],"clips":[],"likelyPeople":[],"links":[],"doneSeenBy":"$doneSeenBy","needs":$needsJson}""",
        )

    /** A129, A130, A131 — Shared `ask_needs.json` fixture: QR payload, amount mismatch warning, bank app, and sensitive copy. */
    @Test fun askNeedsFixtureDecodesPayCodeMismatchBankAppAndSensitiveFlags() {
        val card = cardWithNeeds(fixture("ask_needs.json"))
        val code = card.payCode!!
        assertEquals(
            "00020101021229370016A00000067701011101130066812345678530376454074800.505802TH",
            code.payload,
        )
        assertEquals("4,800.50 THB", code.amount)
        assertEquals("4,500 THB", code.invoiceAmount)
        assertEquals("4,800.50" to "THB", code.figure)
        assertEquals("Blue Reef Diving Co., Ltd.", code.payee)
        assertEquals(BankApp.KPLUS, card.bankApp)
        assertEquals("K PLUS", BankApp.KPLUS.label)
        assertEquals("Revolut", BankApp.REVOLUT.label)

        // QR encodes to a valid BitMatrix (black on white in dark mode too).
        val matrix = qrSquares(code.payload)
        assertNotNull(matrix)
        assertTrue(matrix!!.width > 0)

        // Accounts, IBANs, codes, and QR payloads must mark Android clipboard sensitive.
        val account = card.needs.first { it.kind == Need.Kind.ACCOUNT }
        val textCode = card.needs.first { it.kind == Need.Kind.TEXT }
        val qrNeed = card.needs.first { it.kind == Need.Kind.QR }
        val amountNeed = card.needs.first { it.kind == Need.Kind.AMOUNT }
        assertTrue(isSensitiveNeed(account))
        assertTrue(isSensitiveNeed(textCode))
        assertTrue(isSensitiveNeed(qrNeed))
        assertFalse(isSensitiveNeed(amountNeed))
    }

    /** A130 / invariant — "I've paid" is owner's word, not proof: `doneSeenBy == tap` never claims Life watches. */
    @Test fun tapPaymentCardNeverClaimsLifeWatches() {
        val tapCard = cardWithNeeds(fixture("ask_needs.json"), doneSeenBy = "tap")
        assertNull(tapCard.needsFoot)
        val watchedCard = cardWithNeeds(fixture("ask_needs.json"), doneSeenBy = "payment")
        assertTrue(watchedCard.needsFoot?.startsWith("I watch your bank") == true)
    }

    /** A129 — Amount splitting (`AmountBox`). */
    @Test fun amountPartsSplitsFigureAndCurrency() {
        assertEquals("240" to "EUR", amountParts("240 EUR"))
        assertEquals("4,500" to "THB", amountParts("4,500 THB"))
        assertEquals("120" to null, amountParts("120"))
    }

    /** A133 / A135 — `safeOpenLink` never crashes when no handler app exists, reporting a plain toast instead. */
    @Test fun safeOpenLinkCatchesMissingHandlerAndToasts() {
        val toasts = mutableListOf<String>()
        safeOpenLink(
            openLink = { throw IllegalStateException("No activity") },
            url = "tel:+33199001234",
            onToast = toasts::add,
        )
        assertEquals(listOf("No app can open that link on this phone."), toasts)
    }

    /** A134 — `EventBox` strips raw ISO dates, deduplicates repeated lines, and extracts reminder pills. */
    @Test fun splitEventRowsStripsRawDateDeduplicatesAndExtractsReminders() {
        val rows = listOf(
            NeedRow(NeedRow.Glyph.NOTE, "Parents' meeting, 2026-11-19 18:00, Main Hall"),
            NeedRow(NeedRow.Glyph.NOTE, "Main Hall"),
            NeedRow(NeedRow.Glyph.NOTE, "Bring ID"),
            NeedRow(NeedRow.Glyph.NOTE, "Reminders: 1 h before, 30 min before"),
        )
        val content = splitEventRows(rows)
        assertEquals(listOf("Parents' meeting, Main Hall", "Bring ID"), content.lines)
        assertEquals(listOf("1 h before", "30 min before"), content.reminders)
    }

    /** A136 — `planSentence` writes plain first-person or owner-part sentences with punctuation normalized. */
    @Test fun planSentenceFormatsOwnerAndLifeStepsAsPlainText() {
        assertEquals(
            "I send the confirmation.",
            planSentence(PlanStep("Send the confirmation.", PlanStep.By.AGENT)),
        )
        assertEquals(
            "Your part: sign the lease, tomorrow morning.",
            planSentence(PlanStep("Sign the lease. ", PlanStep.By.OWNER, `when` = "Tomorrow morning.")),
        )
    }

    /** A138 — Computer handoff copy tracks `desktopSurface` and `nextStep` without hardcoding "menu bar". */
    @Test fun handoffStatusCopyFollowsDesktopSurfaceAndNextStep() {
        assertEquals(
            "Waiting for your computer…" to "Sending this to Life in your menu bar.",
            handoffStatusCopy(ComputerHandoff.State.PENDING, DesktopSurface.MENU_BAR, null),
        )
        assertEquals(
            "Waiting for your computer…" to "Sending this to Life in your system tray.",
            handoffStatusCopy(ComputerHandoff.State.PENDING, DesktopSurface.TRAY, null),
        )
        assertEquals(
            "Shown on your computer" to "Look at Life on your computer.",
            handoffStatusCopy(ComputerHandoff.State.SHOWN, null, null),
        )
        assertEquals(
            "Shown on your computer" to "Click Allow in Photos.",
            handoffStatusCopy(ComputerHandoff.State.SHOWN, DesktopSurface.MENU_BAR, "Click Allow in Photos."),
        )
    }

    /** A146 — Shared appointment fixtures decode cleanly and verify `AppointmentChange.checked`. */
    @Test fun appointmentFixturesDecodeAndVerifyChange() {
        val added = LifeAPI.json.decodeFromString<Appointment>(fixture("read_life_calendar_appointment.json"))
        assertEquals("Coffee with Kit", added.title)
        assertEquals("https://meet.example.com/kit-lou", added.link)
        assertFalse(added.isRemoved)
        assertNotNull(added.startInstant)

        val removed = LifeAPI.json.decodeFromString<Appointment>(fixture("read_life_calendar_appointment_removed.json"))
        assertTrue(removed.isRemoved)
        assertEquals(added.appointment, removed.appointment)

        val removedReply = fixture("remove_or_restore_life_appointment_removed.json")
        assertEquals(AppointmentChange.Result.REMOVED, AppointmentChange.checked(removedReply, isOn = false).result)
        try {
            AppointmentChange.checked(removedReply, isOn = true)
            fail("Expected failure when answer does not match restore")
        } catch (_: LifeError.Failed) {
            // expected
        }
        try {
            AppointmentChange.checked(fixture("remove_or_restore_life_appointment_failed.json"), isOn = false)
            fail("Expected failure carrying Life's reason")
        } catch (e: LifeError.Failed) {
            assertEquals("gog calendar delete: offline", e.reason)
        }
    }

    /** A146 — Timed and all-day appointments format in local zone; all-day opens Calendar on its own local midnight. */
    @Test fun appointmentFormattingAndAllDayLocalMidnight() {
        val paris = ZoneId.of("Europe/Paris")
        val dinner = Appointment(
            appointment = "apt_1",
            pushId = "0123456789abcdef",
            title = "Dinner with Camille",
            startsAt = "2026-11-20T19:00:00.000Z",
            endsAt = "2026-11-20T21:00:00.000Z",
            allDay = false,
        )
        assertEquals("Dinner with Camille, Fri 20:00", dinner.line(paris))
        assertEquals("Fri 20 Nov, 20:00", dinner.whenText(paris))

        val offsetDinner = dinner.copy(startsAt = "2026-11-20T20:00:00.000+01:00")
        assertEquals(dinner.startInstant, offsetDinner.startInstant)

        val trip = dinner.copy(startsAt = "2026-11-20", endsAt = "2026-11-23", allDay = true)
        val tokyo = ZoneId.of("Asia/Tokyo")
        assertEquals("Dinner with Camille, Fri", trip.line(tokyo))
        assertEquals("All day, Fri 20 Nov", trip.whenText(tokyo))

        // In Los Angeles (UTC-8), midnight of 2026-11-20 is 08:00 UTC (never UTC midnight which opens the 19th).
        val la = ZoneId.of("America/Los_Angeles")
        assertEquals(Instant.parse("2026-11-20T08:00:00Z").toEpochMilli(), trip.calendarStartMillis(la))
        assertEquals(Instant.parse("2026-11-20T00:00:00Z").toEpochMilli(), trip.calendarStartMillis(ZoneOffset.UTC))
    }

    /** Astra blocker 1: `apt_...` refs route to `AppointmentPage` and `changeAppointmentKept` ignores stale pairings. */
    @Test fun appointmentRefRoutesAndGuardsAgainstPairingChange() = runBlocking {
        val ref = "apt_0123456789ab"
        assertEquals(AppointmentPage(appointmentId = ref), pageOf(ref))

        FakeLife().use { life ->
            var calls = 0
            life.answer = { name ->
                calls += 1
                when (name) {
                    "remove_or_restore_life_appointment" -> fixture("remove_or_restore_life_appointment_removed.json")
                    else -> fixture("read_life_calendar_appointment_removed.json")
                }
            }
            val creds = FakeLife.Memory(life.pair())
            val client = MCPClient(creds)
            val originalPairing = creds.held!!.pairingId

            // Pairing changed before tap: zero network calls.
            val skipped = changeAppointmentKept(
                api = { creds.held?.let { LifeAPI(client, it.pairingId) } },
                originPairingId = "other-pairing",
                appointmentId = ref,
                restore = false,
            )
            assertEquals(AppointmentChangeResult.PairingChanged, skipped)
            assertEquals(0, calls)

            // Matching pairing: calls remove + re-read and returns Updated.
            val updated = changeAppointmentKept(
                api = { creds.held?.let { LifeAPI(client, it.pairingId) } },
                originPairingId = originalPairing,
                appointmentId = ref,
                restore = false,
            )
            assertTrue(updated is AppointmentChangeResult.Updated)
            assertEquals(2, calls)
        }
    }

    /** Astra blocker 3: codes and QR payloads copy only via sensitive `CopyButton`, respecting `canCopy`. */
    @Test fun codeAndQrCopyActionsAlwaysSensitiveAndRespectCanCopy() {
        assertNull(codeCopyAction("K7TQ 92HD", "PIN", canCopy = false))
        assertEquals(
            NeedCopyAction("K7TQ 92HD", label = "Copy PIN", isSecret = true),
            codeCopyAction("K7TQ 92HD", "PIN", canCopy = true),
        )
        assertEquals(
            NeedCopyAction("123456", label = "Copy code", isSecret = true),
            codeCopyAction("123456", label = null, canCopy = true),
        )
        assertEquals(
            NeedCopyAction("000201...", label = "Copy payment code", isSecret = true),
            qrCopyAction("000201..."),
        )
    }
}
