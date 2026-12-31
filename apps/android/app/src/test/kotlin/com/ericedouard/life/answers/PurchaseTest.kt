package com.ericedouard.life.answers

import com.ericedouard.life.cards.oneTapOptions
import com.ericedouard.life.home.HomeGlance
import com.ericedouard.life.signin.PaymentCard
import com.ericedouard.life.watch.WatchSnapshotBuilder
import java.net.SocketTimeoutException
import java.time.Instant
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.async
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Test

class PurchaseTest {
    private val now = Instant.parse("2026-12-31T12:00:00Z")
    private val value = PaymentCard.of("4242424242424242", "", "2029-08", "123", now)!!
    private val option = """[{"id":"go","label":"Pay","pays":true},{"id":"no","label":"No"}]"""
    private val need = decoded<List<Need>>(fixture("ask_needs.json")).single { it.kind == Need.Kind.PURCHASE }
    private val request = card(option).copy(needs = listOf(need), deadline = now.plusSeconds(60))

    @Test fun onlyThePhoneAndOnlyWhileCurrent() {
        assertTrue(request.canPay(now))
        assertFalse(request.canPay(now.plusSeconds(60)))
        assertFalse(request.copy(deadline = null).canPay(now))
        assertFalse(request.copy(needs = emptyList()).canPay(now))
        assertEquals("shop.example", need.purchase?.checkout?.seller)
        for (c in listOf(request, card(option, """"needs":[{"kind":"future","line":"test"}]"""))) {
            assertNull(c.answer(c.option("go")))
            assertNull(c.answer("yes"))
            assertNull(c.copy(multiSelect = true).answer(setOf("go")))
            assertFalse(c.oneTapOptions.any { it.pays })
            assertTrue(CardNotification.actions(c).isEmpty())
            assertNull(CardNotification.answer("option:go", null, c))
            assertTrue(WatchSnapshotBuilder.isSensitiveCard(c))
            assertFalse(WatchSnapshotBuilder.canSendOnWatch(c))
            assertEquals("life://open?ref=dec_1", HomeGlance.cardOf(c, null, null).link)
        }
    }

    @Test fun oneReadOnePostEvenAfterRestart() = runBlocking {
        val records = MemoryRecords()
        val payments = Purchases(records)
        val gate = CompletableDeferred<Unit>()
        var reads = 0
        var posts = 0
        suspend fun press(p: Purchases) = p.approve("key", { true }, { reads++; gate.await(); value }) {
            posts++
            assertEquals(mapOf("key" to "spent"), records.held)
            throw SocketTimeoutException()
        }
        val first = async(start = kotlinx.coroutines.CoroutineStart.UNDISPATCHED) { press(payments) }
        assertNull(press(payments))
        gate.complete(Unit)
        assertEquals(PurchaseStep.Unknown, first.await())
        val restarted = Purchases(records)
        assertEquals(PurchaseStep.Unknown, restarted.status("key").value?.step)
        assertNull(press(restarted))
        assertEquals(1, reads)
        assertEquals(1, posts)
    }

    @Test fun noCardOrVersionChangedDuringBiometrics() = runBlocking {
        val payments = Purchases(MemoryRecords())
        assertNull(payments.approve("key", { true }, { null }) { error("no card") })
        var current = true
        assertEquals(PurchaseStep.Closed, payments.approve("key", { current }, { current = false; value }) { error("stale") })
        assertEquals(PurchaseStep.Closed, payments.status("key").value?.step)
    }

    @Test fun repliesAndFinalBankRecord() {
        fun result(word: String) = purchaseReply(200, """{"outcome":"$word","attempt":"browser"}""", "browser")
        assertEquals(PurchaseStep.Paid, result("paid"))
        assertEquals(PurchaseStep.Hand, result("hand"))
        assertEquals(PurchaseStep.Bank, result("bankCheck"))
        assertEquals(PurchaseStep.Unknown, result("unknown"))
        assertEquals(PurchaseStep.Unknown, result("future"))
        assertEquals(PurchaseStep.Unknown, purchaseReply(200, """{"outcome":"hand"}""", "browser"))
        for (code in listOf(400, 403, 409)) assertEquals(PurchaseStep.Refused, purchaseReply(code, "", "browser"))
        assertEquals(PurchaseStep.Changed, purchaseReply(412, "", "browser"))
        assertEquals(PurchaseStep.Unknown, purchaseReply(500, "", "browser"))
        val closed = decoded<RequestThreadItem.Closed>("""{"purchaseResult":{"outcome":"paid","at":"$now"}}""")
        assertEquals(PurchaseStep.Paid, purchaseStep(closed.purchaseResult, PurchaseStep.Bank))
        assertEquals(PurchaseStep.Unknown, purchaseStep(PurchaseResult("unknown", now), PurchaseStep.Bank))
    }

    @Test fun reportsAreOrdinaryVersionedAnswers() {
        for (word in listOf("paid", "notPaid")) {
            val report = card("""[{"id":"done","label":"Report","purchaseReport":{"attempt":"browser","outcome":"$word"}}]""")
            assertEquals(word, report.option("done").purchaseReport?.outcome)
            assertEquals(AnswerRequest(report.ref, listOf("done"), report.cardVersion), report.answer(report.option("done")))
        }
    }
}
