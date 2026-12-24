package com.ericedouard.life.thread

import com.ericedouard.life.answers.AnswerRecords
import com.ericedouard.life.blocks.LifeBlock
import com.ericedouard.life.blocks.LinkHost
import com.ericedouard.life.connector.AskedFrom
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Pure JVM tests covering Order T2c (A033, A050, A052, A084, A095, A096, A258). */
class ThreadPolishT2cTest {
    private class MemoryRecords : AnswerRecords {
        val held = mutableMapOf<String, String>()
        override fun read(name: String): String? = held[name]
        override fun write(name: String, text: String): Boolean {
            held[name] = text
            return true
        }
    }

    /** A084 — `LinkHost.matches` checks exact host/subdomain and `/path` boundaries, rejecting spoofs. */
    @Test fun linkHostMatchesHostAndPathAndRejectsSpoofs() {
        assertTrue(LinkHost.matches("https://www.paypal.com/pay", "paypal.com"))
        assertTrue(LinkHost.matches("https://paypal.me/pat", "paypal.me"))
        assertTrue(LinkHost.matches("https://google.com/maps/place/foo", "google.com/maps"))
        assertTrue(LinkHost.matches("https://google.com/maps", "google.com/maps"))

        assertFalse("Query string spoof must not match", LinkHost.matches("https://evil.example/?u=paypal.com", "paypal.com"))
        assertFalse("Suffix spoof must not match", LinkHost.matches("https://paypal.com.evil.io/pay", "paypal.com"))
        assertFalse("Path prefix spoof must not match", LinkHost.matches("https://google.com/mapsearch", "google.com/maps"))
        assertFalse("Non-http(s) scheme must not match", LinkHost.matches("javascript:paypal.com", "paypal.com"))

        assertEquals("PayPal", LinkHost.kindOf("https://paypal.me/pat").name)
        assertEquals("Google Maps", LinkHost.kindOf("https://maps.google.com/?q=bkk").name)
        assertEquals("example.org", LinkHost.kindOf("https://www.example.org/docs").name)
        assertEquals("E", LinkHost.kindOf("https://www.example.org/docs").letter)

        assertEquals("https://example.org/page", LinkHost.standaloneWebLink("  https://example.org/page  "))
        assertNull(LinkHost.standaloneWebLink("See https://example.org/page"))
        assertNull(LinkHost.standaloneWebLink("life:matter_0123456789ab"))
    }

    /** A095 — `LifeBlock.Settings` decodes optional `keys` and `offer` cleanly. */
    @Test fun settingsBlockDecodesKeysAndOffer() {
        val empty = LifeBlock.of("settings", "{}") as LifeBlock.Settings
        assertNull(empty.keys)
        assertNull(empty.offer)

        val withOffer = LifeBlock.of(
            "settings",
            """{"keys":["phone.appearance","quietHours"],"offer":{"key":"quiet","label":"Turn on quiet hours"}}""",
        ) as LifeBlock.Settings
        assertEquals(listOf("phone.appearance", "quietHours"), withOffer.keys)
        assertEquals(LifeBlock.Settings.Offer("quiet", "Turn on quiet hours"), withOffer.offer)

        val partialOffer = LifeBlock.of("settings", """{"keys":["a"],"offer":{"key":"only-key"}}""") as LifeBlock.Settings
        assertEquals(listOf("a"), partialOffer.keys)
        assertNull(partialOffer.offer)
    }

    /** A096 — `AppliedSettingTracker` applies each `(pairingId, changeId)` ONCE, survives restarts, isolates pairings. */
    @Test fun appliedSettingTrackerAppliesOncePerPairingAndSurvivesRestart() {
        val records = MemoryRecords()
        val first = AppliedSettingTracker(records)

        assertTrue(first.consumeOnce("pairing-1", "ask-key-1"))
        assertFalse("Second read must never re-apply", first.consumeOnce("pairing-1", "ask-key-1"))
        assertTrue("Distinct change applies once", first.consumeOnce("pairing-1", "ask-key-2"))
        assertFalse(first.consumeOnce("pairing-1", ""))

        // Simulated process restart reading from persisted AnswerRecords.
        val restarted = AppliedSettingTracker(records)
        assertFalse("Restart must not re-apply", restarted.consumeOnce("pairing-1", "ask-key-1"))
        assertFalse(restarted.consumeOnce("pairing-1", "ask-key-2"))

        // Pairing change isolates cleanly.
        assertTrue("Different pairing starts fresh", restarted.consumeOnce("pairing-2", "ask-key-1"))
        restarted.clear()
        assertTrue(restarted.consumeOnce("pairing-1", "ask-key-1"))

        assertTrue(AppliedSettingTracker.replyHasSettingAct("""{"kind":"reply","acts":[{"kind":"setting"}]}"""))
        assertFalse(AppliedSettingTracker.replyHasSettingAct("""{"kind":"reply","acts":[{"kind":"done"}]}"""))
        assertFalse(AppliedSettingTracker.replyHasSettingAct("not json"))
    }

    /** A258 — While adding to a request, the original request row stays pinned at the top. */
    @Test fun threadScrollKeepsOriginalRequestPinnedWhileAdding() {
        var state = ThreadScrollState().jumped(Jump.Target.Pin("req-1"))
        assertEquals("req-1", state.pinned("req-1"))

        // Follow-up added while req-1 is active: req-1 stays pinned instead of swapping to req-2.
        state = state.jumped(Jump.Target.Pin("req-2", isAdding = true))
        assertEquals("req-1", state.pinned("req-2", isAdding = true))
        assertEquals("req-1", pinRowFor("req-2", isAdding = true, ThreadScrollState.Mode.Pinned("req-1")))

        // Normal new ask (not adding) pins the new ask as usual.
        state = state.jumped(Jump.Target.Pin("req-3", isAdding = false))
        assertEquals("req-3", state.pinned("req-3"))

        // Dragging away and resting releases the pin cleanly.
        state = state.seen(isAtBottom = false).dragged().rested()
        assertNull(state.pinned("req-3", isAdding = true))
    }

    /** A052 — `screenContextFor` trims/caps titles at 500 chars and omits empty context. */
    @Test fun screenContextForCapsTitleAndDropsEmptyContext() {
        assertNull(screenContextFor(null, "  ", ""))
        val longTitle = "a".repeat(650)
        val ctx = screenContextFor(open = "matter_0123456789ab", tab = "life", title = longTitle)
        assertNotNull(ctx)
        assertEquals("matter_0123456789ab", ctx?.open)
        assertEquals("life", ctx?.tab)
        assertEquals(500, ctx?.title?.length)
    }
}
