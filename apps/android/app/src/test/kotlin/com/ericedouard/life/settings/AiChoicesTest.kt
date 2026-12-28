package com.ericedouard.life.settings

import com.ericedouard.life.connector.LifeAPI
import kotlinx.serialization.json.JsonNull
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import com.ericedouard.life.settings.agents.AISelection
import com.ericedouard.life.settings.ai.AccountDefaults
import com.ericedouard.life.settings.ai.AiChoice
import com.ericedouard.life.settings.ai.AiOverview
import com.ericedouard.life.settings.ai.MonthSpending
import com.ericedouard.life.settings.ai.agentAccounts
import com.ericedouard.life.settings.ai.agentNotes
import com.ericedouard.life.settings.ai.memoryChoices
import com.ericedouard.life.settings.ai.spendingAmounts
import com.ericedouard.life.settings.ai.stepped
import com.ericedouard.life.settings.ai.typedNumber

/** What each AI choice says and sends: the iPhone's cases. */
class AiChoicesTest {
    private val choices: List<Setting.Choice> = LifeAPI.json.decodeFromString(
        """
        [{"label":"None","value":null},
         {"label":"","value":{"instanceId":"a","model":"big-1"},"agent":{"account":"Claude","instanceId":"a","model":"Big","modelId":"big-1","effort":"High"}},
         {"label":"","value":{"instanceId":"b","model":"other"},"agent":{"account":"ChatGPT","instanceId":"b","model":"Other","modelId":"other"}}]
        """,
    )

    private fun overview(ask: String = "") = LifeAPI.json.decodeFromString<AiOverview>(
        """{"memory":{"provider":"OpenRouter"},"askLife":{"effective":"Claude"$ask},"agents":{"effective":"Claude"},
            "accounts":[{"instanceId":"a","driver":"claudeAgent","label":"Claude"},{"instanceId":"z","driver":"pi","label":"Old one"}]}""",
    )

    @Test fun eachAiSaysWhatItKeepsAndCosts() {
        val setting = settingOf(
            """{"key":"engine","label":"","section":"ai","control":{"kind":"pills"},"default":"claude","value":"claude","isChanged":false,
                "choices":[{"label":"Claude","value":"claude"},{"label":"New","value":"new"},{"label":"OpenRouter","value":"openrouter"}]}""",
        )
        assertEquals(
            "the recommended one first, one this app doesn’t know last",
            listOf(
                "OpenRouter" to "Recommended. Depends on the model. Pay as you go.", "Claude" to "Your plan sets what it keeps. Included in your plan.",
                "New" to "What it keeps is unknown. Price unknown.",
            ),
            memoryChoices(setting).map { it.name to it.terms },
        )
    }

    @Test fun theAccountInUseStaysWhenItIsNoLongerListed() {
        assertEquals(listOf("a", "b"), agentAccounts(choices, overview(), "a").map { it.id })
        val gone = agentAccounts(choices, overview(), "z").last()
        assertEquals(AiChoice("z", "Old one", "What it keeps is unknown. Pay as you go."), gone)
    }

    @Test fun aFailedSwitchIsNeverSaidAsUnderWay() {
        fun said(status: String) = agentNotes(overview(""","switch":{"status":"$status","target":"ChatGPT","reason":"It is signed out."}"""))
        assertEquals(listOf("Ask Life could not switch to ChatGPT: It is signed out."), said("failed"))
        assertEquals(listOf("Ask Life is switching to ChatGPT: It is signed out."), said("pending"))
        assertEquals(emptyList<String>(), agentNotes(overview()))
    }

    @Test fun oneAccountsStartChangesThatOneAlone() {
        val held = json("""{"a":{"model":"big-1"},"gone":{"model":"old"}}""")
        val defaults = AccountDefaults(held)
        assertEquals(json("""{"model":"big-1","instanceId":"a"}"""), defaults.selection("a"))
        assertEquals(AISelection.account("b"), defaults.selection("b"))
        assertEquals(json("""{"a":{"model":"big-1"},"gone":{"model":"old"},"b":{"model":"other"}}"""), defaults.setting("b", json("""{"instanceId":"b","model":"other"}""")))
        assertEquals("the account’s own again", json("""{"gone":{"model":"old"}}"""), defaults.setting("a", AISelection.account("a")))
        assertEquals(JsonNull, AccountDefaults(json("""{"a":{"model":"big-1"}}""")).setting("a", AISelection.account("a")))
    }

    @Test fun theMonthsSpendingSaysWhatItKnows() {
        fun spent(router: String) = MonthSpending.of(LifeAPI.json.decodeFromString("""{"month":{"amount":5.8,"currency":"USD"},"openRouter":{"memoryAndVoice":{"meteredUsageCost":{"amount":4,"currency":"USD"}$router}}}"""))!!
        assertNull(MonthSpending.of(null))
        assertEquals("\$5.80 spent", spent("").words)
        assertNull("not guessed in its first days", spent("").endWords)
        // What else was charged so far stands beside memory and voice at their month's end.
        assertEquals("About \$12 by month end", spent(""","monthEnd":{"amount":10,"currency":"USD"}""").endWords)
        assertEquals("At least \$5.80 spent", spent(""","hasCompleteCostData":false""").words)
    }

    @Test fun hisOwnAmountTakesThePlaceOfTheNearest() {
        assertEquals(listOf(10.0, 20.0, 40.0), spendingAmounts(null))
        assertEquals(listOf(10.0, 25.0, 40.0), spendingAmounts(25.0))
        assertEquals(listOf(10.0, 20.0, 100.0), spendingAmounts(100.0))
    }

    @Test fun aNumberThatReadsTwoWaysIsNotTaken() {
        assertEquals(12.5, typedNumber(" 12,50 ")!!, 0.0)
        assertEquals(20.0, typedNumber("$20")!!, 0.0)
        for (words in listOf("1,000", "1.000", "", "-5", "ten", "1e9")) assertNull(words, typedNumber(words))
    }

    @Test fun oneTapMovesALimitByWhatSuitsIt() {
        assertEquals(76.0, stepped(75.0, 1, 0.0..100.0), 0.0)
        assertEquals("never past its end", 100.0, stepped(100.0, 1, 0.0..100.0), 0.0)
        assertEquals("a quarter hour for minutes", 45.0, stepped(30.0, 1, 0.0..1440.0), 0.0)
        assertEquals(0.9, stepped(1.0, -1, 0.1..10.0), 0.0)
        assertEquals(2.0, stepped(1.0, 1, 0.1..10.0), 0.0)
    }
}
