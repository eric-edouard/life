package com.ericedouard.life.answers

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The iPhone's `CardWordsTests`. */
class CardWordsTest {
    private val said = """{"by":"Nora","channel":"whatsapp","text":"Renew the lease"}"""
    private val since = """{"by":"Nora","channel":"whatsapp","text":"Signed it this morning"}"""

    private fun lease(group: String = "agent question", more: String = "") =
        card(more = more, group = group, title = "Is it done?", question = "Is the lease renewed?")

    @Test fun aCardsWordsAreTheAppsOnEverySurface() {
        val ending = lease("ending", """"said":$said,"since":$since""")
        assertEquals(listOf(CardWord.Sentence("Nora wrote “Signed it this morning”. Is **Renew the lease** done?")), ending.cardWords)
        assertNull(ending.leadQuestion(ending.title, drawsPeople = false))
        assertTrue(lease(more = """"said":$said""").cardWords.isEmpty())
        assertEquals("Renew the lease", (lease("guessed person", """"said":$said""").cardWords.single() as CardWord.Said).said.text)
    }

    @Test fun theLeadQuestionNeverRepeatsTheTitleNorThePickersPrompt() {
        assertEquals("Is the lease renewed?", lease().leadQuestion("Is it done?", drawsPeople = true))
        assertNull(lease().leadQuestion("Is the lease renewed?", drawsPeople = true))
        val picks = card("""[{"id":"p","label":"Pick","takes":"person"}]""", question = "Who is it?")
        // The app draws the people and their prompt; the notification, which draws none, asks it.
        assertNull(picks.leadQuestion("t", drawsPeople = true))
        assertEquals("Who is it?", picks.leadQuestion("t", drawsPeople = false))
    }

    @Test fun aDraftLeadsWithItsReasonOnEverySurface() {
        val context = """"context":"Is the lease renewed?\n\nNora asked twice.""""
        val drafted = lease(more = """$context,"draft":{"to":"Nora","text":"Renewed."}""")
        assertNull(drafted.leadQuestion(drafted.title, drawsPeople = false))
        assertEquals("Is the lease renewed?\n\nNora asked twice.", drafted.leadContext(drafted.title))
        val plain = lease(more = context)
        assertEquals("Is the lease renewed?", plain.leadQuestion(plain.title, drawsPeople = false))
        assertEquals("Nora asked twice.", plain.leadContext(plain.title))
    }

    @Test fun aCallIsItsOwnPartAndOneItCantDialARow() {
        fun kit(number: String) = """{"kind":"call","line":"Call Kit, +33 1 99 00 12 34","name":"Kit","source":"Mail","number":"$number"}"""
        val parts = lease(more = """"needs":[${kit("+33199001234")},${kit("112")}]""").needParts
        assertEquals(2, parts.size)
        assertEquals("+33 1 99 00 12 34", (parts[0] as NeedPart.Dial).call.number)
        assertEquals(NeedPart.Rows(listOf(NeedRow(NeedRow.Glyph.NOTE, "Call Kit, +33 1 99 00 12 34"))), parts[1])
    }

    /** With no button drawn (a number the phone refuses, a payment's code drawn instead) Life's pick keeps its fill. */
    @Test fun aCallWithAButtonIsTheCardsOnePrimaryAction() {
        fun call(number: String) = """{"kind":"call","line":"Call Kit","name":"Kit","source":"Mail","number":"$number"}"""
        fun pick(vararg needs: String) = lease(more = """"recommended":"called","needs":[${needs.joinToString(",")}]""").filledPick
        assertNull(pick(call("+33199001234")))
        assertEquals("called", pick(call("112")))
        assertEquals("called", pick(call("+33199001234"), """{"kind":"qr","line":"QR code","source":"Mail","payload":"p"}"""))
        assertEquals("called", pick())
    }

    @Test fun theNeedsAreDrawnInOneOrder() {
        val parts = lease(
            more = """"needs":[{"kind":"text","line":"Reference: R-7","label":"Reference","text":"R-7"},
            {"kind":"amount","line":"4,500 THB","value":4500,"currency":"THB"},
            {"kind":"link","line":"pay.example.com","url":"https://pay.example.com/i/1"}]""",
        ).needParts
        assertEquals(3, parts.size)
        assertEquals(Need.Kind.LINK, (parts[0] as NeedPart.Link).need.kind)
        assertEquals("4,500 THB", (parts[1] as NeedPart.Amount).row.text)
        val reference = NeedRow(NeedRow.Glyph.NOTE, "Reference: R-7", action = NeedRow.Action.Copy("R-7", "Copy Reference"))
        assertEquals(NeedPart.Rows(listOf(reference)), parts[2])
    }

    @Test fun aCaptchaCardOffersToSolveItOrLeaveTheSite() {
        val card = decoded<RequestForOwner>(
            """{"ref":"dec_1","cardVersion":"v1","group":"agent question","title":"example.com is showing a CAPTCHA","question":"Solve it?","asker":"worker","clips":[],"likelyPeople":[],"links":[],
            "options":[{"id":"skip","label":"Skip this site"}],"recommended":"skip",
            "needs":[{"kind":"browser","mode":"captcha","line":"CAPTCHA on example.com","browser":"web_0123456789abcdef","site":"example.com"}]}""",
        )
        assertEquals("example.com", card.captchaSite)
        assertNull(card.browserPageSite)
        assertEquals(emptyList<NeedPart>(), card.needParts)
        assertNull(card.filledPick)
        assertFalse(card.takesSomethingElse)
        // Its notification and the watch: Skip alone, never Later or a Reply, for a page that waits only minutes.
        assertEquals(listOf("option:skip"), CardNotification.actions(card).map { it.id })
        assertNull(CardNotification.onlyInLife(card))
        assertNull(CardNotification.answer(CardNotification.LATER, null, card))
        assertNull(CardNotification.answer(CardNotification.REPLY, "ok", card))
    }

    @Test fun aBrowserPageCardIdentifiesItsSiteAndPlainDoneOption() {
        val card = decoded<RequestForOwner>(
            """{"ref":"dec_2","cardVersion":"v1","group":"agent question","title":"Pay €42 at shop.example","question":"Finish checkout?","asker":"worker","clips":[],"likelyPeople":[],"links":[],
            "options":[{"id":"paid","label":"I paid"},{"id":"no","label":"Didn’t pay","plainNo":true},{"id":"see","label":"See my computer","showsComputer":true}],"recommended":"paid",
            "needs":[{"kind":"browser","mode":"page","line":"Checkout on shop.example","browser":"web_0123456789abcdef","site":"shop.example"}]}""",
        )
        assertEquals("shop.example", card.browserPageSite)
        assertNull(card.captchaSite)
        assertEquals(emptyList<NeedPart>(), card.needParts)
        assertNull(card.filledPick)
        assertFalse(card.takesLater)
        assertEquals("paid", card.browserPageDone?.id)
    }

    /** Only a handed-over page's https address opens in his own browser: never another scheme, nor a CAPTCHA's. */
    @Test fun aCheckoutAddressIsTakenOnlyOverHttpsAndOnAPage() {
        fun address(mode: String, url: String) = decoded<RequestForOwner>(
            """{"ref":"dec_2","cardVersion":"v1","group":"agent question","title":"Pay €42 at shop.example","question":"Finish checkout?","asker":"worker","clips":[],"likelyPeople":[],"links":[],
            "options":[{"id":"paid","label":"I paid"}],
            "needs":[{"kind":"browser","mode":"$mode","line":"Page on shop.example","browser":"web_0123456789abcdef","site":"shop.example","checkoutUrl":$url}]}""",
        ).browserCheckoutUrl
        assertEquals("https://shop.example/cart/12345:1", address("page", "\"https://shop.example/cart/12345:1\""))
        assertNull(address("captcha", "\"https://shop.example/cart/12345:1\""))
        for (refused in listOf("\"http://shop.example/c\"", "\"javascript:alert(1)\"", "\"file:///etc/hosts\"", "\"https:\"", "\"\"", "null")) {
            assertNull(refused, address("page", refused))
        }
    }

    /** In-app checkout applies only to a `page` need with `inAppCheckout: true` and no `checkoutUrl` (Tier 1 beats Tier 2). */
    @Test fun inAppCheckoutAppliesOnlyToAPageWithoutACheckoutUrl() {
        fun browserCard(mode: String, extra: String) = decoded<RequestForOwner>(
            """{"ref":"dec_3","cardVersion":"v1","group":"agent question","title":"Pay €42 at shop.example","question":"Finish checkout?","asker":"worker","clips":[],"likelyPeople":[],"links":[],
            "options":[{"id":"paid","label":"I paid"}],
            "needs":[{"kind":"browser","mode":"$mode","line":"Page on shop.example","browser":"web_0123456789abcdef","site":"shop.example"$extra}]}""",
        )
        val tier2 = browserCard("page", ""","inAppCheckout":true""")
        assertEquals(true, tier2.needs.single().inAppCheckout)
        assertTrue(tier2.hasInAppCheckout)

        val tier1WithFlag = browserCard("page", ""","checkoutUrl":"https://shop.example/cart/1","inAppCheckout":true""")
        assertFalse("Tier 1 checkoutUrl wins over Tier 2 inAppCheckout", tier1WithFlag.hasInAppCheckout)

        val captchaWithFlag = browserCard("captcha", ""","inAppCheckout":true""")
        assertFalse("CAPTCHA never opens in-app checkout", captchaWithFlag.hasInAppCheckout)

        val tier3False = browserCard("page", ""","inAppCheckout":false""")
        assertFalse(tier3False.hasInAppCheckout)

        val tier3Absent = browserCard("page", "")
        assertNull(tier3Absent.needs.single().inAppCheckout)
        assertFalse(tier3Absent.hasInAppCheckout)
    }
}
