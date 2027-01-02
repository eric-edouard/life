package com.ericedouard.life.cards

import com.ericedouard.life.answers.CardNotices

import com.ericedouard.life.FakePreferences
import com.ericedouard.life.answers.DraftReadyNotification
import com.ericedouard.life.answers.PushLevel
import com.ericedouard.life.answers.RequestThreadItem
import com.ericedouard.life.answers.RequestThreadItem.State
import com.ericedouard.life.answers.SaidOutcome
import com.ericedouard.life.answers.card
import com.ericedouard.life.connector.FakeLife
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.thread.ThreadPage
import com.ericedouard.life.thread.parseThread
import com.ericedouard.life.pairing.FlipSeal
import com.ericedouard.life.pairing.PairingStore
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

internal fun ask(ref: String, version: String = "v1", level: PushLevel? = PushLevel.ACTIVE, state: State = State.NEEDS_YOU, options: String = "[]") =
    RequestThreadItem(ref, state = state, card = card(options, ref = ref, version = version), pushLevel = level)

internal fun page(vararg asks: RequestThreadItem) = ThreadPage(emptyList(), asks.toList())

/** The shade: the version each card asks with, or what its answer did. `heard`: those that made a sound. */
internal class Shade : CardNotices {
    val asks = linkedMapOf<String, String>()
    val keptDrafts = linkedMapOf<String, DraftReadyNotification.Kept>()
    val said = mutableListOf<SaidOutcome>()
    val heard = mutableListOf<String>()
    val removed = mutableSetOf<String>()
    val removals = mutableListOf<Set<String>>()
    override fun post(ask: RequestThreadItem, alerts: Boolean) {
        asks[ask.ref] = ask.card!!.cardVersion
        if (alerts) heard += ask.ref
    }
    override fun say(ref: String, outcome: SaidOutcome, isUnderWay: Boolean) {
        if (isUnderWay) asks[ref] = CardNotices.UNDER_WAY else asks -= ref
        said += outcome
    }
    override fun asking() = asks.toMap()
    override fun draftReadyKept(ref: String): DraftReadyNotification.Kept? = keptDrafts[ref]
    override fun removePushed(pushIds: Set<String>) { removed += pushIds }
    override fun remove(refs: Set<String>) {
        asks -= refs
        removals += refs
    }
    override fun clear() = asks.clear()
}

class CardsToldTest {
    private val life = FakeLife()
    private val shade = Shade()
    private val prefs = FakePreferences()
    private val pairing = PairingStore(prefs, FlipSeal(), left = shade::clear)
    private val told = CardsTold(prefs, pairing, shade)

    @After fun stop() = life.close()

    private fun pair(id: String) = pairing.save(life.pair().copy(pairingId = id))
    private fun read(vararg asks: RequestThreadItem) = told.notify("A", page(*asks))

    @Test fun `a first look is the baseline, then each marked card is told once`() {
        pair("A")
        read(ask("old"))
        read(ask("old"), ask("new"), ask("quiet", level = null))
        assertEquals(listOf("new"), shade.heard)
        shade.asks.clear() // He dismissed it.
        read(ask("old"), ask("new"), ask("quiet", level = null))
        assertEquals(listOf("new"), shade.heard)
    }

    @Test fun `a notification leaves with its card, and one Life could not mark this once stays without ringing again`() {
        pair("A")
        read()
        read(ask("a"), ask("b"), ask("c"))
        read(ask("a", level = null), ask("b", state = State.SETTLED))
        assertEquals(setOf("a"), shade.asks.keys)
        assertEquals("together, so their stack's head goes too", listOf(setOf("b", "c")), shade.removals)
        read(ask("a"), ask("c"))
        assertEquals(listOf("a"), shade.heard)
    }

    @Test fun `after an outage every card that came shows, and only the loudest rings`() {
        pair("A")
        read()
        read(ask("one"), ask("quiet", level = PushLevel.PASSIVE), ask("urgent", level = PushLevel.TIME_SENSITIVE), ask("two"))
        assertEquals(setOf("one", "quiet", "urgent", "two"), shade.asks.keys)
        assertEquals(listOf("urgent"), shade.heard)
        // The next to come rings by itself.
        read(ask("one"), ask("quiet", level = PushLevel.PASSIVE), ask("urgent", level = PushLevel.TIME_SENSITIVE), ask("two"), ask("three"))
        assertEquals(listOf("urgent", "three"), shade.heard)
    }

    @Test fun `after an update of the computer the cards it marks at last ring once together`() {
        pair("A")
        read(ask("first", level = null))
        read(ask("first", level = null), ask("since", level = null), ask("later", level = null))
        assertEquals(emptyList<String>(), shade.heard)
        read(ask("first"), ask("since"), ask("later"))
        assertEquals(setOf("since", "later"), shade.asks.keys)
        assertEquals(1, shade.heard.size)
    }

    @Test fun `a card held at the first look rings once Life decides it`() {
        pair("A")
        read(ask("decided"), ask("held", level = null))
        read(ask("decided"), ask("held"))
        assertEquals(listOf("held"), shade.heard)
    }

    @Test fun `an answer the phone was stopped in stays said until its card closes`() {
        pair("A")
        read()
        read(ask("a"))
        shade.say("a", SaidOutcome("Sending…", ""), isUnderWay = true)
        read(ask("a", "v2"))
        assertEquals("its buttons never come back by themselves", mapOf("a" to CardNotices.UNDER_WAY), shade.asks)
        read(ask("a", state = State.SETTLED))
        assertEquals(emptyMap<String, String>(), shade.asks)
    }

    @Test fun `a card that changed is shown as it is now, without a sound`() {
        pair("A")
        read()
        read(ask("a", "v1"))
        read(ask("a", "v2"))
        assertEquals(mapOf("a" to "v2"), shade.asks)
        assertEquals(listOf("a"), shade.heard)
    }

    @Test fun `a card back from Later, or whose chat he unmutes, is not new`() {
        pair("A")
        read()
        read(ask("a"), ask("muted", level = PushLevel.NONE))
        read(ask("a", state = State.LATER, level = null), ask("muted", level = PushLevel.NONE))
        assertEquals(emptyMap<String, String>(), shade.asks)
        read(ask("a"), ask("muted"))
        assertEquals(listOf("a"), shade.heard)
    }

    @Test fun `a card he put off never notifies, whatever its level`() {
        pair("A")
        read()
        for (level in PushLevel.entries) read(ask("off-$level", level = level, state = State.LATER))
        assertEquals(emptyMap<String, String>(), shade.asks)
        assertEquals(emptyList<String>(), shade.heard)
    }

    @Test fun `a card not decided yet rings once it is, and what he edited by hand leaves the shade`() {
        pair("A")
        read()
        read(ask("held", level = null))
        assertEquals(emptyList<String>(), shade.heard)
        read(ask("held"))
        assertEquals(listOf("held"), shade.heard)
        read(ask("held", level = PushLevel.NONE))
        assertEquals("muted since, its words are still right", setOf("held"), shade.asks.keys)
        read(ask("held", "v2", level = PushLevel.NONE))
        assertEquals(emptyMap<String, String>(), shade.asks)
    }

    @Test fun `the thread in front tells its cards, and those in the shade wait for their answer`() {
        pair("A")
        read()
        read(ask("a"))
        told.shown("A", page(ask("a"), ask("b")))
        read(ask("a"), ask("b"))
        assertEquals(listOf("a"), shade.heard)
        assertEquals(setOf("a"), shade.asks.keys)
    }

    @Test fun `pairing again takes them down, and a late page of the old pairing tells nothing`() {
        pair("A")
        read()
        read(ask("a"))
        pair("B")
        assertEquals(emptyMap<String, String>(), shade.asks)
        read(ask("a"), ask("b"))
        told.notify("B", page(ask("c")))
        assertEquals(listOf("a"), shade.heard)
    }

    @Test fun `a level this app does not know is no level`() {
        fun level(said: String) = LifeAPI.parseThread("""{"items":[{"kind":"ask","ref":"dec_1","state":"needs_you","isOpen":true$said}]}""").card("dec_1")!!.pushLevel
        assertEquals(PushLevel.TIME_SENSITIVE, level(""","pushLevel":"time-sensitive""""))
        assertEquals(PushLevel.NONE, level(""","pushLevel":"none""""))
        assertNull(level(""","pushLevel":"critical""""))
        assertNull(level(""))
    }
}
