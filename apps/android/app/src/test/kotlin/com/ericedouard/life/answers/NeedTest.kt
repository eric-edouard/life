package com.ericedouard.life.answers

import com.ericedouard.life.answers.NeedRow.Action
import com.ericedouard.life.answers.NeedRow.Glyph
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The iPhone's `NeedTests` and `PaymentTests`. */
class NeedTest {
    private fun need(json: String) = decoded<Need>(json)
    private fun texts(need: Need) = need.rows.map { it.text }
    private fun lineAlone(line: String) = listOf(NeedRow(Glyph.NOTE, line))

    @Test fun anAccountDrawsItsBankNumberAndHolderAndCopiesTheDigitsOnly() {
        val rows = need(
            """{"kind":"account","line":"Bank 012-3-45678-9, Reef Co.","bank":"Bank","number":"012-3-45678-9","holder":"Reef Co."}""",
        ).rows
        assertEquals(listOf("Bank", "012-3-45678-9", "Reef Co."), rows.map { it.text })
        assertNull(rows[0].action)
        assertNull(rows[2].action)
        assertEquals(Action.Copy("0123456789", "Copy the account number"), rows[1].action)
        assertTrue(rows[1].isFigure)
    }

    @Test fun anIBANKeepsItsLettersWhenCopied() {
        val rows = need("""{"kind":"account","line":"FR76 3000 6000 0112","number":"FR76 3000 6000 0112"}""").rows
        assertEquals(Action.Copy("FR76300060000112", "Copy the account number"), rows[0].action)
    }

    @Test fun aLinkToAnotherAppIsItsLineAlone() {
        assertEquals(lineAlone("Open the shop"), need("""{"kind":"link","line":"Open the shop","url":"shopapp://pay.example.test/1"}""").rows)
    }

    @Test fun anAmountShowsLifesWordsAndCopiesThePlainNumber() {
        val whole = need("""{"kind":"amount","line":"4,500 THB","value":4500,"currency":"THB"}""").rows.single()
        assertEquals("4,500 THB", whole.text)
        assertEquals(Action.Copy("4500", "Copy the amount"), whole.action)
        val cents = need("""{"kind":"amount","line":"39.90 €","value":39.9,"currency":"EUR"}""").rows.single()
        assertEquals(Action.Copy("39.90", "Copy the amount"), cents.action)
    }

    @Test fun aLinkShowsItsFullHostAndOpensOnlyByATap() {
        val url = "https://billing.fibrenet.example.test/pay/1"
        val row = need("""{"kind":"link","line":"Pay on Fibrenet","vendor":"Fibrenet","url":"$url"}""").rows.single()
        assertEquals(listOf("Fibrenet", "billing.fibrenet.example.test"), listOf(row.text, row.detail))
        assertEquals(Action.Open(url, "Open billing.fibrenet.example.test"), row.action)
    }

    @Test fun aTextCopiesByDefaultUnlessDisabled() {
        val copied = need("""{"kind":"text","line":"Reference: R-7","label":"Reference","text":"R-7","copy":true}""").rows
        assertEquals(listOf(NeedRow(Glyph.NOTE, "Reference: R-7", action = Action.Copy("R-7", "Copy Reference"))), copied)
        val bring = """{"kind":"text","line":"Bring the receipt","text":"Bring the receipt""""
        assertEquals(Action.Copy("Bring the receipt", "Copy it"), need("$bring}").rows[0].action)
        assertNull(need("$bring,\"copy\":false}").rows[0].action)
    }

    @Test fun aKindThisBuildDoesNotKnowIsItsLineAlone() {
        assertEquals(lineAlone("Hand over 500 THB"), need("""{"kind":"cash","line":"Hand over 500 THB","notes":[500]}""").rows)
    }

    private fun call(number: String) = need(
        """{"kind":"call","line":"Call Kit Rowan, +33 1 99 00 12 34","name":"Kit Rowan","number":"$number","role":"Notary",
        "source":"Kit’s mail of 20 Nov","url":"https://evil.example.test"}""",
    )

    @Test fun aCallDialsTheNumberItShows() {
        val shown = call("+33199001234").call!!
        assertEquals("tel:+33199001234", shown.url)
        assertEquals("+33 1 99 00 12 34", shown.number)
        assertEquals(listOf("Kit Rowan", "Notary", "Kit’s mail of 20 Nov"), listOf(shown.name, shown.role, shown.source))
        // Life's grouping of another number is never shown over the one dialled.
        assertEquals("+33199001235", call("+33199001235").call?.number)
    }

    @Test fun aCallThisPhoneWontDialIsItsLineAlone() {
        for (number in listOf(
            "0199001234", "33199001234", "+0199001234", "112", "+112", "15", "3639", "*21#", "+33199001234#", "+33*199001234",
            "+33199001234,12", "+33199001234;ext=2", "+33 1 99 00 12 34", "+33199001234\\n", "+1800FLOWERS", "tel:+33199001234",
            "+1234567890123456", "+٣٣١٩٩٠٠١٢٣٤",
        )) {
            assertNull(number, call(number).call)
            assertEquals(number, lineAlone("Call Kit Rowan, +33 1 99 00 12 34"), call(number).rows)
        }
    }

    @Test fun aFieldInAShapeThisBuildDoesNotKnowFallsBackToTheLine() {
        assertEquals(lineAlone("4,500 THB"), need("""{"kind":"amount","line":"4,500 THB","value":"lots"}""").rows)
    }

    @Test fun lifesDoneSeenOnACardDecodesAndAnUnknownStateIsTolerated() {
        fun seen(state: String) = card(more = """"doneSeen":{"state":"$state","line":"Not in your accounts yet"}""").doneSeen
        assertEquals(RequestForOwner.DoneSeen(RequestForOwner.DoneSeen.State.NOT_FOUND, "Not in your accounts yet"), seen("not_found"))
        assertEquals(RequestForOwner.DoneSeen.State.UNKNOWN, seen("refunded")?.state)
    }

    @Test fun anUnknownTakesStillLetsHimAnswerInWordsOnAnAgentsCard() {
        val card = card("""[{"id":"slip","label":"Send the slip","takes":"file"}]""")
        assertEquals(RequestForOwner.Option.Takes.UNKNOWN, card.options[0].takes)
        assertNull(card.answer(card.options[0]))
        assertTrue(card.takesOwnWords)
    }

    @Test fun hisWordThatAStepIsDoneIsHeldAndNeverANotificationButton() {
        val card = card("""[{"id":"done","label":"It’s done","ends":"step"},{"id":"later","label":"Later","role":"later"}]""")
        assertEquals(RequestForOwner.Option.Ends.STEP, card.options[0].ends)
        assertTrue(card.isEnding(AnswerRequest("dec_1", listOf("done"))))
        assertFalse(card.isEnding(AnswerRequest("dec_1", listOf("done"), note = "and paid")))
        assertFalse(card.isEnding(AnswerRequest.later("dec_1")))
        assertEquals(listOf("reply", "later"), CardNotification.actions(card).map { it.id })
        assertNull(CardNotification.answer("option:done", null, card))
        assertEquals(AnswerRequest.later("dec_1"), CardNotification.answer("later", null, card))
        assertEquals(
            AnswerRequest("dec_1", emptyList(), card.cardVersion, note = "Still waiting"), CardNotification.answer("reply", "Still waiting", card),
        )
    }

    @Test fun aPlaceShowsItsNameThenEachHttpsLinkByATap() {
        val rows = need(
            """{"kind":"place","line":"Paint shop","name":"Paint shop","googleMapsUrl":"https://maps.example.test/g","boltUrl":"http://ride.example.test/r"}""",
        ).rows
        assertEquals(listOf("Paint shop", "Google Maps"), rows.map { it.text })
        assertEquals(Action.Open("https://maps.example.test/g", "Open in Google Maps"), rows[1].action)
    }

    @Test fun anAppShowsItsNameAndOpensOnlyAnHTTPSLink() {
        val row = need("""{"kind":"app","line":"In Grab","name":"Grab","url":"https://grab.example.test/a"}""").rows.single()
        assertEquals(listOf("Grab", "grab.example.test"), listOf(row.text, row.detail))
        assertEquals(Action.Open("https://grab.example.test/a", "Open grab.example.test"), row.action)
        assertNull(need("""{"kind":"app","line":"In Grab","name":"Grab","url":"grab://x"}""").rows[0].action)
    }

    @Test fun anEventShowsItsTimeItsPlaceAndWhenItReminds() {
        assertEquals(
            listOf("Dive course, 2026-12-01 08:00", "Blue Reef", "Reminders: 1 h before, 1 day before, 30 min before"),
            texts(need("""{"kind":"event","line":"Dive course, 2026-12-01 08:00","place":"Blue Reef","reminders":[60,1440,30]}""")),
        )
    }

    @Test fun aLinkIsAKindOnlyByItsOwnHost() {
        for ((link, entry, expected) in listOf(
            Triple("https://www.paypal.com/request/x", "paypal.com", true),
            Triple("https://paypal.com", "paypal.com", true),
            Triple("https://evil.example/?u=paypal.com", "paypal.com", false),
            Triple("https://evil.example/paypal.com/pay", "paypal.com", false),
            Triple("https://paypal.com.evil.io/x", "paypal.com", false),
            Triple("https://notpaypal.com/x", "paypal.com", false),
            Triple("https://fernway-bakery.fr/order", "paypal.com", false),
            Triple("https://www.google.com/maps/place/x", "google.com/maps", true),
            Triple("https://www.google.com/mapsfoo", "google.com/maps", false),
            Triple("https://www.google.com/search?q=maps", "google.com/maps", false),
            Triple("https://evil.example/google.com/maps/x", "google.com/maps", false),
            Triple("paypal.com", "paypal.com", false),
            Triple("tel:+33600000000", "paypal.com", false),
            Triple("mailto:a@paypal.com", "paypal.com", false),
        )) assertEquals(link, expected, LinkHost.matches(link, entry))
    }

    @Test fun aLinkRowOpensOnlyHttps() {
        fun rows(url: String) = need("""{"kind":"link","line":"Pay","url":"$url"}""").rows
        assertNotNull(rows("https://pay.example.test/1").first().action)
        for (url in listOf("http://pay.example.test/1", "tel:+33600000000", "mailto:a@example.test", "shopapp://x/1")) {
            assertTrue(url, rows(url).all { it.action == null })
        }
    }

    @Test fun aPaymentShowsOnlyThePayeeItsAccountNames() {
        fun payee(holder: String) = decoded<RequestForOwner>(
            """{"ref":"c1","cardVersion":"0","group":"agent question","title":"t","question":"q","asker":"Codex","options":[],"clips":[],
            "likelyPeople":[{"ref":"person:paul","name":"Paul Garnier","kind":"person","line":null,"picture":null}],"links":[],
            "needs":[{"kind":"account","line":"x","number":"FR76 3000","holder":"$holder"}],"deadline":"2026-11-19T18:00:00Z"}""",
        ).namedPayee
        assertEquals("person:paul", payee("Paul Garnier")?.ref)
        assertNull(payee("Plomberie Garnier"))
    }

    // Payments

    private val account =
        """{"kind":"account","line":"Bank 012-3-45678-9, Reef Co.","bank":"Bank","number":"012-3-45678-9","holder":"Reef Co.","scheme":"th_account"}"""
    private val amount = """{"kind":"amount","line":"4,500 THB","value":4500,"currency":"THB"}"""
    private val reference = """{"kind":"text","line":"Reference: R-7","label":"Reference","text":"R-7","copy":true}"""
    private val codeLine = "QR code from their WhatsApp of Tue"

    /** A code as Life sends it: `asks` its amount when Life read one, `other` when that is not the card's. */
    private fun qr(payload: String? = "p", asks: String? = null, other: Boolean = false) =
        """{"kind":"qr","line":"$codeLine","source":"their WhatsApp of Tue"""" + payload?.let { ""","payload":"$it"""" }.orEmpty() +
            asks?.let { ""","asks":"$it"""" }.orEmpty() + (if (other) ""","asksOther":true""" else "") + "}"

    private fun paying(vararg needs: String, options: String = "[]", doneSeenBy: String = "payment") =
        card(options, """"doneSeenBy":"$doneSeenBy","needs":[${needs.joinToString(",")}]""")

    @Test fun aCodeKeepsTheRefOfTheMessageHoldingIt() {
        val code = """{"kind":"qr","line":"l","source":"s","ref":"msg:wa|1","payload":"p","asks":"10 THB"}"""
        assertEquals("msg:wa|1", paying(account, code).payCode?.ref)
    }

    @Test fun aCodeWithItsTextIsTheHeroWithTheAmountAndTheNameTheBankShows() {
        val card = paying(account, amount, qr(asks = "4,500 THB"), reference)
        assertEquals(PayCode("p", "their WhatsApp of Tue", null, "4,500 THB", null, "Reef Co."), card.payCode)
        // The hero shows the account, the amount and the code: what is left is the reference.
        assertEquals(listOf("Reference: R-7"), card.shownNeedRows.map { it.text })
        assertEquals(RequestForOwner.DoneSeenBy.PAYMENT, card.doneSeenBy)
    }

    @Test fun aCodeAskingAnotherAmountShowsItsOwnAndTheInvoices() {
        fun amounts(card: RequestForOwner) = card.payCode.let { it?.amount to it?.invoiceAmount }
        assertEquals("4,800.50 THB" to "4,500 THB", amounts(paying(account, amount, qr(asks = "4,800.50 THB", other = true))))
        val euros = """{"kind":"amount","line":"120 €","value":120,"currency":"EUR"}"""
        assertEquals("4,500 THB" to "120 €", amounts(paying(account, euros, qr(asks = "4,500 THB", other = true))))
    }

    @Test fun theServersReadingOfACodeIsWhatTheCardShows() {
        val card = card(more = """"doneSeenBy":"payment","needs":${fixture("ask_needs.json")}""")
        assertEquals("4,800.50 THB", card.payCode?.amount)
        assertEquals("4,500 THB", card.payCode?.invoiceAmount)
        // Life says it watches only on a card it watches.
        assertNull(paying(account, amount, qr(asks = "4,800.50 THB", other = true), doneSeenBy = "tap").needsFoot)
        assertTrue(paying(account, amount).needsFoot!!.startsWith("I watch your bank"))
    }

    @Test fun aCodeLifeReadNoAmountOfShowsTheCardsAmountOnly() {
        val card = paying(account, amount, qr())
        assertEquals("4,500 THB", card.payCode?.amount)
        assertNull(card.payCode?.invoiceAmount)
        assertEquals("4,500 THB", paying(account, qr(asks = "4,500 THB")).payCode?.amount)
    }

    @Test fun twoIdenticalCodesKeepTheSecondAsItsLine() {
        val code = qr(asks = "4,500 THB")
        assertEquals(lineAlone(codeLine), paying(account, amount, code, code).shownNeedRows)
    }

    @Test fun aSecondCodeIsStillShownAsItsLine() {
        assertEquals(lineAlone(codeLine), paying(account, amount, qr(asks = "4,500 THB"), qr(null)).shownNeedRows)
    }

    @Test fun aCodeWithoutItsTextIsItsLineAmongTheRows() {
        val card = paying(account, amount, qr(null))
        assertNull(card.payCode)
        assertEquals(NeedRow(Glyph.NOTE, codeLine), card.shownNeedRows.last())
    }

    @Test fun theBankAppIsChosenByTheAccountsScheme() {
        assertEquals(BankApp.KPLUS, paying(account).bankApp)
        assertEquals(BankApp.REVOLUT, paying(account.replace("th_account", "iban")).bankApp)
        assertNull(paying(account.replace("th_account", "other")).bankApp)
        assertNull(paying(amount).bankApp)
        assertTrue(BankApp.entries.all { it.storePage == "https://play.google.com/store/apps/details?id=${it.packageName}" })
    }

    @Test fun aPlansStartLeadsOverItsBankApp() {
        val plan = """[{"id":"no","label":"Not this plan","role":"decline"},{"id":"go","label":"Start the plan","role":"start"}]"""
        assertNull(paying(account, options = plan).bankApp)
        assertEquals(BankApp.KPLUS, paying(account, options = """[{"id":"paid","label":"Paid"}]""").bankApp)
    }

    @Test fun theAmountSplitsIntoItsFigureAndItsCurrency() {
        fun figure(amount: String?) = PayCode("p", "s", null, amount, null, null).figure
        assertEquals("4,500" to "THB", figure("4,500 THB"))
        assertEquals("120" to null, figure("120"))
        assertNull(figure(null))
    }
}
