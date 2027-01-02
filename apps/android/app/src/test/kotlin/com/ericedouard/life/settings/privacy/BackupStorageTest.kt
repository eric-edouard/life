package com.ericedouard.life.settings.privacy

import com.ericedouard.life.FakePreferences
import com.ericedouard.life.answers.OwnerCheck
import com.ericedouard.life.answers.passed
import com.ericedouard.life.maclink.Seal
import com.ericedouard.life.pairing.FlipSeal
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class BackupStorageTest {
    @Test fun onlyAnActiveOwnerCheckOpensTheSelectedLocalKey() = runBlocking {
        var opens = 0
        val seal = FlipSeal()
        val keys = BackupKeys(FakePreferences(), object : Seal by seal {
            override fun open(sealed: ByteArray): ByteArray {
                opens++
                return seal.open(sealed)
            }
        })
        assertTrue(keys.keep("first-sample", "Drive"))
        assertTrue(keys.keep("second-sample", "Cloud"))
        opens = 0
        val id = keys.list().single { it.place == "Drive" }.id
        val shown = mutableListOf<String>()
        for (why in listOf("denied", "cancelled")) {
            keys.reveal(id, { OwnerCheck.Outcome.NotPassed(why) }) { shown.add(it) }
        }
        launch { keys.reveal(id, { cancel(); passed() }) { shown.add(it) } }.join()
        assertTrue(shown.isEmpty())
        assertEquals(0, opens)
        keys.reveal(id, { passed() }) { shown.add(it) }
        assertEquals(listOf("first-sample"), shown)
        assertEquals(1, opens)
    }

    private var paired = true
    private var saved: String? = null
    private val calls = mutableListOf<String>()

    private fun attempt(
        start: () -> String = { "sample" },
        keep: () -> Boolean = { true },
        confirm: () -> Unit = {},
        pending: () -> Boolean = { true },
    ) = runBlocking {
        runCatching {
            confirmBackupStorage(saved, { paired },
                { calls.add("start"); start() },
                { calls.add("read-back"); keep() },
                { saved = it },
                { calls.add("confirm $it"); confirm() },
                { calls.add("status"); pending() })
        }
    }

    @Test fun emptyOrFailedReadBackNeverConfirms() {
        assertTrue(attempt(start = { "" }).isFailure)
        assertTrue(attempt(keep = { false }).isFailure)
        assertEquals(listOf("start", "start", "read-back"), calls)
    }

    private fun keepByItself(told: String? = "sample", keep: Boolean = true, repaired: Boolean = false) = runBlocking {
        paired = true
        calls.clear()
        keepRecoveryKey(
            { paired },
            ask = { calls.add("ask"); if (repaired) paired = false; told },
            keep = { calls.add("keep $it"); keep },
            confirm = { calls.add("confirm $it") },
        )
        calls.toList()
    }

    @Test fun theRecoveryKeyIsKeptByItselfAndConfirmedOnlyOnceItReadsBack() {
        assertEquals(listOf("ask", "keep sample", "confirm ${BackupKeys.idOf("sample")}"), keepByItself())
        assertEquals(listOf("ask"), keepByItself(told = null))
        assertEquals(listOf("ask", "keep sample"), keepByItself(keep = false))
        assertEquals(listOf("ask"), keepByItself(repaired = true))
    }

    @Test fun changedPairingStopsBeforeStorage() {
        assertTrue(attempt(start = { paired = false; "sample" }).isFailure)
        assertEquals(listOf("start"), calls)
    }

    @Test fun changedPairingAfterStorageStopsBeforeConfirmation() {
        assertTrue(attempt(keep = { paired = false; true }).isFailure)
        assertEquals(listOf("start", "read-back"), calls)
    }

    @Test fun rejectedConfirmationRetriesOnlyTheStoredId() {
        assertTrue(attempt(confirm = { error("different pending key") }).isFailure)
        assertTrue(attempt().getOrThrow())
        val confirmation = "confirm " + BackupKeys.idOf("sample")
        assertEquals(listOf("start", "read-back", confirmation, "status", confirmation), calls)
    }

    @Test fun lostReplyWithoutPendingKeyDoesNotClaimDirectAcknowledgment() {
        assertFalse(attempt(confirm = { error("lost") }, pending = { false }).getOrThrow())
        assertEquals("status", calls.last())
    }

    @Test fun staleStatusCannotConfirmForAnotherComputer() {
        assertTrue(attempt(confirm = { error("lost") }, pending = { paired = false; false }).isFailure)
    }

    @Test fun staleReplyCannotConfirmForAnotherComputer() {
        assertTrue(attempt(confirm = { paired = false }).isFailure)
    }
}
