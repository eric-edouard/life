package com.ericedouard.life.signin

import com.ericedouard.life.answers.OwnerCheck.Outcome
import com.ericedouard.life.answers.passed
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class VaultLoginDisplayTest {
    private val saved = List(9) { SavedLogin("site$it.example", "account$it", "made-up") }

    @Test fun cancellingDuringEitherReadRejectsEvenANonCooperativeCompletion() = runBlocking {
        for (cancelInPrompt in listOf(true, false)) {
            var reads = 0
            var opened = false
            val unlock = launch {
                val result = readUnlockedLogins(
                    checkOwner = {
                        if (cancelInPrompt) cancel()
                        passed()
                    },
                    read = {
                        reads++
                        cancel()
                        Result.success(saved)
                    },
                    denied = { error("The owner check passed") },
                )
                opened = result?.isSuccess == true
            }
            unlock.join()
            assertTrue(unlock.isCancelled)
            assertFalse(opened)
            assertEquals(if (cancelInPrompt) 0 else 1, reads)
        }
    }

    @Test fun denialDoesNotReadAndANewUnlockCanOpen() = runBlocking {
        val denial = Outcome.NotPassed.cancelled
        assertNull(readUnlockedLogins({ denial }, { error("Locked") }) { assertEquals(denial, it) })
        assertEquals(saved, readUnlockedLogins({ passed() }, { Result.success(saved) }) { error("Denied") }?.getOrThrow())
    }

    @Test fun changingSearchPermanentlyRemovesDeletedRowsAndKeepsAFilterAccessible() {
        val rows = indexLogins(saved)
        val remaining = removeDeletedLogins(rows, setOf(rows.first().id))
        assertEquals(saved.drop(1), remaining.map { it.login })
        assertFalse(remaining.any { "account0" in it.folded })
        assertTrue(showLoginSearch(rows.size, ""))
        assertTrue(showLoginSearch(remaining.size, "account0"))
        assertFalse(showLoginSearch(remaining.size, ""))
    }

    @Test fun unlockKeepsTheFourPlateIdentities() {
        val rows = indexLogins(saved)
        for (index in 0..3) assertEquals(loginRowKey(index, null), loginRowKey(index, rows[index]))
        assertEquals(rows[4].id, loginRowKey(4, rows[4]))
    }
}
