package com.ericedouard.life.answers

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The iPhone's `AnswerRouteTests`, `AnswerTapsTests` and `SendTapTests`. */
class AnswerRouteTest {
    private val send = AnswerRequest("obs_1", listOf("send"))

    private fun route(
        request: AnswerRequest = send, target: String? = "mac", pairing: String? = "mac", isRunning: Boolean = false,
        running: AnswerRequest? = null, delivery: DeliveryMode = DeliveryMode.QUEUE_IF_OUT_OF_REACH, isOutOfReach: Boolean = false,
    ) = AnswerRoute.of(request, target, pairing, isRunning, running, delivery, isOutOfReach)

    @Test fun anAnswerIsRefusedUnpairedAndNotPairedOnAStalePairing() {
        assertEquals(AnswerRoute.Refused, route(target = null))
        // Decided for no Life while one runs: the running answer's card is left as it is.
        assertEquals(AnswerRoute.NotPaired, route(target = null, isRunning = true))
        assertEquals(AnswerRoute.NotPaired, route(pairing = "another"))
        assertEquals(AnswerRoute.NotPaired, route(pairing = "another", isRunning = true, running = send))
    }

    @Test fun anAnswerRunningOnItsCardIsNeverSentTwiceOrQueuedOver() {
        assertEquals(AnswerRoute.SameAnswerRunning, route(isRunning = true, running = send))
        assertEquals(AnswerRoute.AnotherAnswerRunning, route(isRunning = true, running = AnswerRequest.later("obs_1")))
        assertEquals(AnswerRoute.AnotherAnswerRunning, route(isRunning = true, running = null))
        assertEquals(AnswerRoute.SameAnswerRunning, route(isRunning = true, running = send, isOutOfReach = true))
    }

    @Test fun onlyAScreensAnswerToANamedMacIsQueuedWhileOutOfReach() {
        assertEquals(AnswerRoute.Queued("mac"), route(isOutOfReach = true))
        assertEquals(AnswerRoute.SendNow("mac"), route(AnswerRequest.undoing("obs_1"), isOutOfReach = true))
        assertEquals(AnswerRoute.SendNow("mac"), route(delivery = DeliveryMode.SEND_NOW, isOutOfReach = true))
        assertEquals(AnswerRoute.SendNow("mac"), route())
    }

    // Taps

    private val yes = AnswerRequest("c1", listOf("yes"))
    private var made = 0
    private fun taps(records: AnswerRecords = MemoryRecords()) = AnswerTaps(records) { "k${++made}" }

    @Test fun aDroppedTapKeepsItsKeyAndAnyResultRenewsIt() {
        val taps = taps()
        assertEquals("k1", taps.key(yes, "a"))
        taps.ended(yes, failed(CallError.StreamDropped))
        assertEquals("k1", taps.key(yes, "a"))
        taps.ended(yes, ActionState.Failed(ActionFailure("not sent", isRetryAllowed = true)))
        assertEquals("k2", taps.key(yes, "a"))
        taps.ended(yes, ActionState.Idle)
        assertEquals("k3", taps.key(yes, "a"))
        assertEquals("k4", taps.key(AnswerRequest("c2", listOf("yes")), "a"))
    }

    /** A dropped "yes" he leaves for "no" on the same card: "no" never carries the key Life may hold for "yes". */
    @Test fun anotherAnswerToTheSameCardIsANewKey() {
        val taps = taps()
        assertEquals("k1", taps.key(yes, "a"))
        taps.ended(yes, failed(CallError.Unreachable))
        assertEquals("k2", taps.key(AnswerRequest("c1", listOf("no")), "a"))
        assertEquals("k3", taps.key(AnswerRequest("c1", listOf("no"), note = "later"), "a"))
    }

    /** Android's own: the key outlives the app, is no other pairing's, and what is kept never holds his words. */
    @Test fun aTapsKeyIsKeptAcrossARestartForItsPairingAloneAndWithoutHisWords() {
        val records = MemoryRecords()
        val said = AnswerRequest("c1", emptyList(), "v1", note = "his own words")
        val key = taps(records).key(said, "a")
        assertEquals(key, taps(records).key(said, "a"))
        assertFalse(records.held.values.any { "his own words" in it })
        assertNotEquals(key, taps(records).key(said.copy(cardVersion = "v2"), "a"))
        assertNotEquals(taps(records).key(said, "a"), taps(records).key(said, "b"))
        // What it cannot read holds no key, and stops nothing.
        records.held["answer_taps"] = "{"
        assertTrue(taps(records).key(said, "a").isNotEmpty())
    }

    @Test fun anAgentsSkipOptionIsNeverTheAppsPill() {
        assertEquals(listOf("life.skip", "life.guess", "life.done-picks"), listOf(AppPillId.SKIP, AppPillId.GUESS, AppPillId.DONE_PICKS))
    }

    // Sends

    private val mail = """{"to":"Mai Okafor","channel":"mail","from":"me@example.test","text":"Signed."}"""

    /** An agent's card to Mai Okafor: a chat draft unless `draft` says otherwise. */
    private fun draftCard(
        draft: String? = """{"to":"Mai Okafor","text":"See you at 8"}""", doneSeenBy: String? = null, extra: String = "",
    ) = card(
        """[{"id":"send","label":"Send","outgoing":true},{"id":"dont","label":"I’ll handle it"},
        {"id":"later","label":"Later","role":"later"},{"id":"done","label":"Done","ends":"step"},
        {"id":"drop","label":"Drop","icon":"drop"},{"id":"no-reply","label":"No reply needed"}${if (extra.isEmpty()) "" else ",$extra"}]""",
        listOfNotNull(draft?.let { "\"draft\":$it" }, doneSeenBy?.let { "\"doneSeenBy\":\"$it\"" }).joinToString(","),
    )

    @Test fun aDraftsChangeIsNeverQueuedNorAnOptionOfAnUnknownCard() {
        val edit = AnswerRequest.editing("dec_1", listOf(AnswerRequest.Edit.Bubble(0, "See you at 9")))
        for (shown in listOf(draftCard(), draftCard(mail), draftCard(null), null)) {
            assertEquals(DeliveryMode.SEND_NOW, SendTap.delivery(edit, shown))
            assertEquals(DeliveryMode.SEND_NOW, SendTap.delivery(AnswerRequest.revising("dec_1", "Shorter"), shown))
            assertEquals(DeliveryMode.QUEUE_IF_OUT_OF_REACH, SendTap.delivery(AnswerRequest.later("dec_1"), shown))
        }
        assertEquals(DeliveryMode.SEND_NOW, SendTap.delivery(AnswerRequest("dec_1", listOf("send")), null))
    }

    @Test fun outwardActionsAreNeverQueuedAndCarryComputerReasons() {
        val extra = """{"id":"signin","label":"Sign in","signsIn":true},{"id":"cal","label":"Add to calendar","adds":true},
            {"id":"access","label":"Show on my computer","looks":true},
            {"id":"opaque-handoff","label":"Open elsewhere","role":"show-on-computer"}"""
        val (chat, mailed) = draftCard(extra = extra) to draftCard(mail, extra = extra)
        val access = draftCard(null, "access", extra)
        for ((id, on, reason) in listOf(
            Triple("send", chat, "Sending needs your computer."),
            Triple("send", mailed, "Sending needs your computer."),
            Triple("signin", chat, "Signing in needs your computer."),
            Triple("cal", chat, "Adding to Calendar needs your computer."),
            Triple("access", access, "Checking this needs your computer."),
            Triple("opaque-handoff", chat, "Needs your computer to answer."),
        )) {
            assertEquals(id, DeliveryMode.SEND_NOW, SendTap.delivery(AnswerRequest("dec_1", listOf(id)), on))
            assertTrue(id, SendTap.isOutwardAction(on.option(id), on))
            assertEquals(reason, SendTap.outOfReachReason(on.option(id), on))
        }
        // His word about himself waits, with no reason to be off.
        for (id in listOf("done", "dont", "later", "drop", "no-reply")) {
            assertEquals(id, DeliveryMode.QUEUE_IF_OUT_OF_REACH, SendTap.delivery(AnswerRequest("dec_1", listOf(id)), mailed))
            assertNull(id, SendTap.outOfReachReason(mailed.option(id), mailed))
        }
    }
}
