package com.ericedouard.life.settings

import com.ericedouard.life.settings.phone.NightlyReport
import com.ericedouard.life.settings.phone.NightlyReport.Account
import com.ericedouard.life.settings.phone.NightlyReport.Act
import com.ericedouard.life.settings.phone.NightlyReport.Last
import java.time.Instant
import java.time.ZoneId
import java.util.Locale
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Regression case `nightly-report-by-email` (the iPhone's `NightlyReportTests`). */
class NightlyReportTest {
    private val ada = "ada@example.com"
    private val bob = "bob@example.com"
    private fun report(vararg accounts: Account, last: Last? = null) = NightlyReport(accounts.toList(), "phone", last)

    @Test fun eachChoiceSaysWhatATapDoes() {
        val ready = report(Account(ada, true), Account(bob, false))
        assertEquals(listOf(Act.TurnOn(ada), Act.SignIn), ready.choices(null).map { it.act })
        assertEquals(listOf(true, false), ready.choices(ada).map { it.isChosen })
        assertEquals(Act.Nothing, ready.choices(ada).first().act)
        // An account he signed out of stays shown while the report goes to it.
        val gone = ready.choices("cam@example.com")
        assertTrue(gone.size == 3 && gone.first().isChosen && gone.first().act == Act.SignIn)
        assertEquals(listOf(Act.SignIn), report().choices(null).map { it.act })
        // Google unread is never "connect Google".
        assertEquals(listOf(Act.Nothing), NightlyReport(null, "phone").choices(null).map { it.act })
        assertEquals(listOf(true), NightlyReport(null, "phone").choices(ada).map { it.isChosen })
    }

    @Test fun aSignInReadiesOnlyItsOwnAccount() {
        val before = listOf(Account(ada, true), Account(bob, false))
        val bobs = report(*before.toTypedArray()).choices(null).last()
        assertNull(report(*before.toTypedArray()).newlyReady(bobs, before))
        val after = report(Account(ada, true), Account(bob, true))
        assertEquals(bob, after.newlyReady(bobs, before))
        val connect = report().choices(null).single()
        assertEquals(ada, report(Account(ada, true)).newlyReady(connect, emptyList()))
        // Two at once: which one he meant can't be told.
        assertNull(after.newlyReady(connect, emptyList()))
        // A refused email's own tile signs in again, whatever permission Google lists.
        val refused = report(Account(ada, true), last = Last("failed", "2026-12-28T05:32:00.000Z", true))
        assertEquals(listOf(Act.SignIn), refused.choices(ada).map { it.act })
    }

    /** "Off" tapped while the read after a sign-in is still going wins over the tap before it. */
    @Test fun aLaterTapDropsTheWaitingOne() {
        val none = report()
        val signedIn = report(Account(ada, true))
        val connect = none.choices(null).single()
        val tap = NightlyReport.WaitingTap()
        tap.hold(connect, none)
        val dropped = tap.held
        tap.drop()
        assertNull(tap.take(dropped, signedIn))
        tap.hold(connect, none)
        val first = tap.held
        assertEquals(ada, tap.take(first, signedIn))
        assertNull(tap.take(first, signedIn))
        // Closed without signing in: over, whoever signs in later.
        tap.hold(connect, none)
        val cancelled = tap.held
        assertNull(tap.take(cancelled, none))
        assertNull(tap.held)
        assertNull(tap.take(cancelled, signedIn))
        // Closed without signing in, then a second sign-in before the first read is back: the second waits for its own.
        tap.hold(connect, none)
        val closed = tap.held
        tap.hold(connect, none)
        val second = tap.held
        assertNull(tap.take(closed, none))
        assertEquals(ada, tap.take(second, signedIn))
        assertNull(tap.held)
    }

    @Test fun theLastEmailIsSaidAsItWent() {
        val now = Instant.parse("2026-12-28T09:00:00Z")
        fun standing(last: Last?, canSend: Boolean = true) =
            report(Account(ada, canSend), last = last).standing(ada, now, ZoneId.of("UTC"), Locale.UK)
        assertEquals("First one tomorrow morning", standing(null).words)
        assertEquals("Last sent today, 05:32", standing(Last("sent", "2026-12-28T05:32:00.000Z")).words)
        assertEquals("Last sent yesterday, 05:32", standing(Last("sent", "2026-12-27T05:32:00.000Z")).words)
        assertTrue(standing(Last("failed", "2026-12-28T05:32:00.000Z")).isFlagged)
        assertEquals("Google needs you to sign in again.", standing(Last("failed", "2026-12-28T05:32:00.000Z", true)).words)
        assertTrue(standing(null, canSend = false).isFlagged)
        assertFalse(standing(Last("unsure", "2026-12-28T05:32:00.000Z")).isFlagged)
    }
}
