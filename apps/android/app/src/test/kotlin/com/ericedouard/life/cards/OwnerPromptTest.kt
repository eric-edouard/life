package com.ericedouard.life.cards

import com.ericedouard.life.answers.OwnerCheck.Outcome
import com.ericedouard.life.answers.PhoneProtection
import com.ericedouard.life.answers.passed
import javax.crypto.Cipher
import kotlinx.coroutines.async
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.yield
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** One prompt, one check: only its own success, while it is up, says it is him. */
class OwnerPromptTest {
    /** A screen whose prompts a test ends. */
    private class MadeUpScreen : OwnerPrompt.Screen {
        val prompts = mutableListOf<(Outcome) -> Unit>()
        var closed = 0
        override fun ask(reason: String, cipher: Cipher?, ended: (Outcome) -> Unit): () -> Unit {
            prompts += ended
            return { closed++ }
        }
    }

    private val screen = MadeUpScreen()
    private val prompt = OwnerPrompt().apply { came(screen) }

    @Test fun itsOwnSuccessPasses() = runBlocking {
        val check = async { prompt.check("Confirm") }
        yield()
        screen.prompts.single()(passed())
        assertTrue(check.await() is Outcome.Passed)
    }

    @Test fun aScreenMadeAgainEndsItsPromptAndALateSuccessCountsForNothing() = runBlocking {
        val check = async { prompt.check("Confirm") }
        yield()
        prompt.left(screen)
        val again = MadeUpScreen()
        prompt.came(again)
        screen.prompts.single()(passed())
        assertEquals(OwnerPrompt.stopped, check.await())
        assertEquals(1, screen.closed)
        // Nor for the next check, which has its own prompt; and the old screen going late ends nothing of the new one.
        val next = async { prompt.check("Confirm") }
        yield()
        screen.prompts.single()(passed())
        prompt.left(screen)
        yield()
        assertTrue(next.isActive)
        again.prompts.single()(OwnerPrompt.failed(10))
        assertEquals(OwnerPrompt.failed(10), next.await())
    }

    @Test fun oneAtATimeAndNoneWithoutAScreen() = runBlocking {
        val check = async { prompt.check("Confirm") }
        yield()
        assertEquals(OwnerPrompt.stopped, prompt.check("Confirm"))
        assertEquals(1, screen.prompts.size)
        check.cancelAndJoin()
        assertEquals("let go of, it closes", 1, screen.closed)
        prompt.left(screen)
        assertEquals(OwnerPrompt.stopped, prompt.check("Confirm"))
        assertEquals(1, screen.prompts.size)
    }

    /** By Android's own numbers: every end but a success says why, and that nothing went. */
    @Test fun everyOtherEndSaysWhy() {
        val words = (1..16).associateWith { OwnerPrompt.failed(it).why }
        assertTrue(words.values.all { "Nothing was sent" in it })
        assertEquals("You cancelled. Nothing was sent from this phone.", words[10])
        assertEquals(OwnerPrompt.stopped.why, words[5])
        assertEquals(OwnerPrompt.noScreenLock.why, words[14])
        assertTrue(words.getValue(7).startsWith("Too many tries.") && words[7] == words[9])
        assertTrue(words.getValue(1).startsWith("This phone couldn’t check"))
    }

    /** Of Android's ends, only "no screen lock" proves one is missing: a cancel, a lockout, no sensor, a busy one and a number
     * it adds later never do. */
    @Test fun onlyAMissingScreenLockIsSaidToBeMissing() {
        assertEquals(listOf(14), (1..99).filter { OwnerPrompt.failed(it).missing != null })
        assertEquals(PhoneProtection.ScreenLock, OwnerPrompt.failed(14).missing)
        assertEquals(listOf(7, 9), (1..99).filter { OwnerPrompt.failed(it).isLockout })
    }
}
