package com.ericedouard.life.settings.privacy

import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class BackupStorageTest {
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
