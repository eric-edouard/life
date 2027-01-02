package com.ericedouard.life.pendant

import com.ericedouard.life.pendant.PendantLight.Colour
import com.ericedouard.life.pendant.PendantPairing.Failed
import com.ericedouard.life.pendant.PendantPairing.Reason
import com.ericedouard.life.settings.PhoneSettings
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

private const val NOW = 1_800_000_000_000L

/** Pairing and replacing, with the iPhone's cases (`PendantPairing`, `NotOnTheMac`, `PendantLight`) for what an Omi can say. */
class PendantPairingTest {
    private val near = HeardPendant(PendantKind.Omi, "A", "Omi", -45)
    private val far = HeardPendant(PendantKind.Limitless, "B", "Omi", -80)
    private val picked = PendantStatus(syncing = true)

    private fun phase(
        access: NearbyAccess = NearbyAccess.Allowed, isBluetoothOn: Boolean = true, heard: List<HeardPendant> = emptyList(), isScanning: Boolean = true,
        isPicked: Boolean = false, status: PendantStatus = PendantStatus(), hasGivenUp: Boolean = false,
    ) = PendantPairing.of(access, isBluetoothOn, heard, isScanning, isPicked, status, hasGivenUp)

    @Test fun theClosestIsFirstAndNothingMovesOnceShown() {
        assertEquals(listOf(near, far), listOf(far).hearing(near, isShown = false))
        assertEquals("heard again closer", listOf(far.copy(signal = -30), near), listOf(near, far).hearing(far.copy(signal = -30), isShown = false))
        assertEquals(listOf(far, near), listOf(far).hearing(near, isShown = true))
        assertEquals(listOf(near, far), listOf(near, far).hearing(far.copy(signal = -30), isShown = true))
    }

    @Test fun heAlwaysPicksEvenWhenOneIsHeard() {
        assertEquals(PendantPairing.Looking, phase())
        assertEquals(PendantPairing.Choosing(listOf(near)), phase(heard = listOf(near)))
        assertEquals("the scan's end takes no choice away", PendantPairing.Choosing(listOf(near)), phase(heard = listOf(near), isScanning = false))
        assertEquals(Failed(Reason.NoneHeard), phase(isScanning = false))
    }

    @Test fun thePhonesOwnSideIsSaidFirst() {
        assertEquals(PendantPairing.Asking, phase(access = NearbyAccess.NotAsked))
        assertEquals(Failed(Reason.NotAllowed), phase(access = NearbyAccess.Refused))
        assertEquals(Failed(Reason.BluetoothOff), phase(isBluetoothOn = false))
        assertEquals("not as an Omi that didn't answer", Failed(Reason.BluetoothOff), phase(isBluetoothOn = false, isPicked = true, status = picked, hasGivenUp = true))
    }

    @Test fun pairedOnceItAnswered() {
        assertEquals(PendantPairing.Pairing, phase(isPicked = true, status = picked))
        assertEquals("connected alone is no answer", PendantPairing.Pairing, phase(isPicked = true, status = picked.after(LinkState.Waiting, NOW)))
        assertEquals("a first sync can take long", PendantPairing.Paired, phase(isPicked = true, status = picked.copying(90_000, NOW)))
        assertEquals(PendantPairing.Paired, phase(isPicked = true, status = picked.copied(NOW), hasGivenUp = true))
        val dropped = picked.copied(NOW).after(LinkState.Waiting, NOW)
        assertEquals("a link that drops later unpairs nothing", PendantPairing.Paired, phase(isPicked = true, status = dropped, hasGivenUp = true))
        val noStorage = picked.after(LinkState.Failed(StorageNotReady()), NOW)
        assertEquals("the Pendant page says its storage", PendantPairing.Paired, phase(isPicked = true, status = noStorage))
    }

    @Test fun givingUpSaysWhy() {
        assertEquals(Failed(Reason.NothingAnswered), phase(isPicked = true, status = picked, hasGivenUp = true))
        val silent = picked.copy(failure = CopyFailure.NotAnswering)
        assertEquals(PendantPairing.Pairing, phase(isPicked = true, status = silent))
        assertEquals(Failed(Reason.DidNotPair), phase(isPicked = true, status = silent, hasGivenUp = true))
        assertEquals("at once: only pairing it again helps", Failed(Reason.NotBonded), phase(isPicked = true, status = picked.copy(failure = CopyFailure.NotBonded)))
        assertEquals(Failed(Reason.TooOld("3.0.19")), phase(isPicked = true, status = picked.copy(failure = CopyFailure.TooOld("3.0.19"))))
    }

    @Test fun nothingIsSaidUploadedWhileThePendantIsUnknown() {
        assertFalse(NotOnComputer.of(PendantStatus(), NOW).isNothing)
        assertTrue(NotOnComputer.of(picked.copied(NOW - 60_000), NOW).isNothing)
        assertFalse("too long ago to say", NotOnComputer.of(picked.copied(NOW - 600_000), NOW).isNothing)
        assertFalse(NotOnComputer.of(picked.copied(NOW).copy(queued = 1), NOW).isNothing)
        val failed = picked.copied(NOW - 60_000).after(LinkState.Failed(PhoneFull()), NOW)
        assertNull("its last copy failed", NotOnComputer.of(failed, NOW).pendant)
        assertEquals(NotOnComputer(pendant = 500, phone = 100), NotOnComputer.of(picked.copy(queued = 100).copying(500, NOW), NOW))
    }

    @Test fun uploadFirstEndsWithACopyAskedForAndAllOfItUploaded() {
        val before = picked.copied(NOW - 1)
        val after = picked.copied(NOW + 1)
        fun isUploaded(status: PendantStatus) = NotOnComputer.of(status, NOW + 2).isUploadedSince(NOW, status)
        assertFalse("recorded since", isUploaded(before))
        assertFalse(isUploaded(after.copy(queued = 3)))
        assertTrue(isUploaded(after))
    }

    @Test fun replacingSaysHowMuchIsLeft() {
        assertTrue("12 min not on your computer yet" in askingWords(NotOnComputer(pendant = 6_000, phone = 1_200)))
        assertTrue("can’t tell" in askingWords(NotOnComputer(pendant = null, phone = 1_200)))
        assertTrue("last sync" in askingWords(NotOnComputer(pendant = 0, phone = 0)))
        assertTrue("Reaching" in uploadingWords(NotOnComputer(pendant = null, phone = 0), stops = null))
    }

    @Test fun aLimitlessPagesAudioIsCountedByItsOwnLength() {
        val held = NotOnComputer.of(picked.copy(queued = 1_200, recordMillis = 1_000).copying(1_200, NOW), NOW)
        assertTrue(askingWords(held), "40 min not on" in askingWords(held))
    }

    /** Each thing that stops its copies, while he waits for them to end. */
    @Test fun whatStopsTheUploadIsSaidRatherThanReachingForIt() {
        fun says(status: PendantStatus, access: NearbyAccess = NearbyAccess.Allowed): String {
            val reading = PendantReading.of(status, hasPendant = true, isSyncOn = true, access, PhoneSettings(), NOW)
            return uploadingWords(NotOnComputer.of(status, NOW), stopsCopies(reading))
        }
        val off = picked.copy(link = PendantLink.BluetoothOff)
        assertTrue("Turn on Bluetooth" in says(off))
        assertFalse("Reaching" in says(off))
        assertTrue("left on this phone" in says(off.copy(queued = 600)))
        assertTrue("Turn on Bluetooth" in says(off.copy(omi = OmiFacts(copiedAt = NOW - 60_000))))
        assertTrue("Allow Nearby devices" in says(picked, NearbyAccess.Refused))
        for (cause in listOf(StorageNotReady(), PhoneFull(), BondLost(), NoAnswer(), ProtocolException("READ refused: 5"))) {
            val failed = picked.after(LinkState.Failed(cause), NOW)
            assertEquals(CopyFailure.of(cause)!!.let { PendantProblem.Copy(it) }.let { "${it.means} ${it.todo}" }, says(failed))
        }
        assertTrue("Reaching" in says(picked.after(LinkState.Waiting, NOW - 3_600_000)))
    }

    /** Held too long after a press, a Limitless Pendant erases itself. */
    @Test fun noLightNorHintSaysWhatIsNotKnownOrRisksItsAudio() {
        val problems = listOf(
            PendantProblem.OutOfRange, PendantProblem.PendantFull, PendantProblem.Copy(CopyFailure.NotAnswering), PendantProblem.Copy(CopyFailure.Interrupted),
        )
        val limitless = problems.mapNotNull { PendantLight.hint(it, PendantKind.Limitless) } + PendantLight.limitless.mapNotNull { it.todo }
        for (words in limitless + problems.mapNotNull { PendantLight.hint(it, PendantKind.Omi) }) {
            assertFalse(words, "keeps recording" in words || "once synced" in words)
        }
        for (words in limitless) {
            assertFalse(words, "off and on" in words)
            assertTrue(words, "restart" !in words || "Never hold it until purple" in words)
        }
    }

    /** A reset erases what it hasn't sent, so a failure never suggests it: only the guide does, once it has said so (`PendantFreeing`). */
    @Test fun noReasonLeadsALimitlessPendantToItsReset() {
        val reasons = listOf(
            Reason.NotAllowed, Reason.BluetoothOff, Reason.NoneHeard, Reason.NothingAnswered, Reason.DidNotPair, Reason.NotBonded, Reason.TooOld("3.0.19"),
        )
        for (reason in reasons) for (part in reason.words.split("\n\n")) {
            if (part.startsWith("Omi:") || part.startsWith("This Omi")) continue
            for (risk in listOf("button", "purple", "press ", "reset", "off and on")) assertFalse("$reason: $risk", risk in part.lowercase())
        }
    }

    @Test fun aLimitlessStuckOnSteadyRedIsToldHowToLeaveRecovery() {
        val red = PendantLight.limitless.first { it.looks == "Steady red off the charger" }
        assertTrue(red.isProblem && red.lit(0L) == Colour.Red && red.lit(1_500L) == Colour.Red)
        assertTrue("until the light goes off" in red.todo.orEmpty())
        for (problem in listOf(PendantProblem.OutOfRange, PendantProblem.Copy(CopyFailure.NotAnswering))) {
            assertTrue("Steady red off the charger" in PendantLight.hint(problem, PendantKind.Limitless).orEmpty())
        }
    }

    @Test fun theLightsMoveAsTheFirmwareDoes() {
        val clock = PendantLight.omi.first()
        assertEquals(listOf(Colour.Red, null, Colour.Red), listOf(0L, 1_500L, 2_000L).map(clock::lit))
        assertEquals("still when animations are off", Colour.Red, clock.lit(null))
        assertNull(PendantLight.omi.first { it.looks == "No light" }.lit(null))
        assertTrue(PendantKind.entries.flatMap(PendantLight::all).all { light -> light.steps.all { it.millis > 0 } })
        val full = PendantLight.hint(PendantProblem.PendantFull, PendantKind.Limitless)
        assertTrue("10 red blinks" in full.orEmpty())
        val blinks = PendantLight.limitless.first { it.looks.startsWith("10 red") }
        assertEquals(listOf(Colour.Red, null, Colour.Red, null), listOf(0L, 200L, 2_700L, 3_100L).map(blinks::lit))
    }
}
