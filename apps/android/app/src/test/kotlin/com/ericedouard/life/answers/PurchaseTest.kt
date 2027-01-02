package com.ericedouard.life.answers

import com.ericedouard.life.cards.CardLoadPhase
import com.ericedouard.life.cards.cardLoadPhase
import com.ericedouard.life.cards.oneTapOptions
import com.ericedouard.life.cards.pay
import com.ericedouard.life.connector.FakeLife
import com.ericedouard.life.connector.FakeLife.Companion.answer
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.MCPClient
import com.ericedouard.life.home.HomeGlance
import com.ericedouard.life.signin.PaymentCard
import com.ericedouard.life.thread.parseThread
import com.ericedouard.life.watchrelay.WatchSnapshotBuilder
import java.net.SocketTimeoutException
import java.time.Instant
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.async
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PurchaseTest {
    private val now = Instant.parse("2026-12-31T12:00:00Z")
    private val value = PaymentCard.of("4242424242424242", "", "2029-08", "123", now)!!
    private val option = """[{"id":"go","label":"Pay","pays":true},{"id":"no","label":"No"}]"""
    private val need = decoded<List<Need>>(fixture("ask_needs.json")).single { it.kind == Need.Kind.PURCHASE }
    private val request = card(option).copy(needs = listOf(need), deadline = now.plusSeconds(60))

    @Test fun completeServerCardsUseTheExplicitDropAndBothReports() {
        val cards = decoded<List<RequestForOwner>>(fixture("ask_request_parts.json"))
        val asking = cards.single { it.isPurchase }
        assertTrue(asking.canPay(asking.deadline!!.minusSeconds(1)))
        assertEquals("drop", asking.purchaseDecline?.id)
        val report = cards.single { c -> c.options.any { it.purchaseReport != null } }
        assertEquals(setOf("paid", "notPaid"), report.options.mapNotNull { it.purchaseReport?.outcome }.toSet())
        for (pick in report.options.filter { it.purchaseReport != null }) {
            assertEquals(AnswerRequest(report.ref, listOf(pick.id), report.cardVersion), report.answer(pick))
        }
    }

    @Test fun settledThreadKeepsThePaidResultBesideTheCheckout() {
        val item = LifeAPI.parseThread(fixture("read_life_conversation_purchase.json")).cards.single()
        assertEquals("shop.example", item.asked?.needs?.single()?.purchase?.checkout?.seller)
        assertEquals(PurchaseStep.Paid, purchaseStep(item.closed?.purchaseResult, null))
        assertEquals(Instant.parse("2026-11-18T10:00:00Z"), item.closed?.purchaseResult?.at)
        assertEquals(CardLoadPhase.Ask(item.ref), cardLoadPhase(item, false, false, true))
    }

    @Test fun realBrowserDocumentAndOnlyTheSecureShopOrigin() {
        val raw = fixture("ask_needs.json")
        assertTrue(raw.contains("1798753581739.723"))
        val shop = requireNotNull(decoded<List<Need>>(raw).single { it.kind == Need.Kind.PURCHASE }.purchase).checkout
        assertEquals("https://shop.example/", shop.origin)
        assertEquals("https://shop.example:8443/", shop.copy(address = "https://shop.example:8443/cart?redirect=https://else.example/#secret").origin)
        for (address in listOf("http://shop.example", "https://shop.example@else.example", "file:///test", "life://open", "//shop.example", "https://else.example/")) {
            assertNull(shop.copy(address = address).origin)
        }
    }

    @Test fun priceChangedOnlyWithADifferentEarlierTotal() {
        val purchase = requireNotNull(need.purchase)
        assertEquals("EUR 11.00", purchase.earlierPrice)
        assertNull(purchase.copy(checkout = purchase.checkout.copy(earlierTotal = purchase.total)).earlierPrice)
        assertNull(purchase.copy(checkout = purchase.checkout.copy(earlierTotal = null)).earlierPrice)
    }

    @Test fun changedCheckoutDoesNotRearmTheApproval() = runBlocking {
        val payments = Purchases(MemoryRecords())
        assertEquals(PurchaseStep.Changed, payments.approve("key", { true }, { value }) { purchaseReply(412, "", "browser") })
        assertNull(payments.approve("key", { true }, { value }) { error("cannot pay twice") })
        assertEquals(PurchaseStep.Changed, payments.status("key").value?.step)
    }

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

    @Test fun onlyMacLinkAndOnePostWithTheApprovedParts() = runBlocking {
        FakeLife().use { life ->
            val paired = life.pair()
            val store = FakeLife.Memory(paired)
            val hits = mutableListOf<String>()
            var rightParts = false
            life.route("/purchase") { ex ->
                hits += ex.requestMethod
                val body = wireJson.parseToJsonElement(ex.requestBody.readBytes().decodeToString()).jsonObject
                val parts = body.getValue("parts").jsonArray.associate {
                    it.jsonObject.getValue("part").jsonPrimitive.content to it.jsonObject.getValue("value").jsonPrimitive.content
                }
                rightParts = body.getValue("ref").jsonPrimitive.content == request.ref &&
                    body.getValue("cardVersion").jsonPrimitive.content == request.cardVersion &&
                    parts == mapOf("number" to value.number, "expiry" to "08/29", "code" to value.code)
                ex.answer(200, """{"outcome":"paid"}""")
            }
            fun api(trusted: Boolean) = LifeAPI(MCPClient(store, trustsLoopback = trusted), paired.pairingId)
            assertEquals(PurchaseStep.Refused, api(false).pay(request, value))
            assertTrue(hits.isEmpty())
            assertEquals(PurchaseStep.Paid, api(true).pay(request, value))
            assertEquals(listOf("POST"), hits)
            assertTrue(rightParts)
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

    @Test fun eachOutcomeStaysTrueAfterRestart() = runBlocking {
        for (step in listOf(PurchaseStep.Changed, PurchaseStep.Refused, PurchaseStep.Hand, PurchaseStep.Paid, PurchaseStep.Bank)) {
            val records = MemoryRecords()
            Purchases(records).approve("key", { true }, { value }) { step }
            val restarted = Purchases(records)
            assertEquals(step, restarted.status("key").value?.step)
            assertNull(restarted.approve("key", { true }, { value }) { error("cannot pay twice") })
        }
    }

    @Test fun noCardOrVersionChangedDuringBiometrics() = runBlocking {
        val payments = Purchases(MemoryRecords())
        assertNull(payments.approve<PaymentCard>("key", { true }, { null }) { error("no card") })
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
        val item = RequestThreadItem(request.ref, state = RequestThreadItem.State.SETTLED, isOpen = false, asked = request, closed = closed)
        assertEquals(CardLoadPhase.Ask(request.ref), cardLoadPhase(item, false, false, true))
        assertEquals(PurchaseStep.Paid, purchaseStep(closed.purchaseResult, PurchaseStep.Bank))
        assertEquals(PurchaseStep.Unknown, purchaseStep(PurchaseResult("unknown", now), PurchaseStep.Bank))
    }
}
