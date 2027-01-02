package com.ericedouard.life.settings

import com.ericedouard.life.answers.HisClock
import com.ericedouard.life.connector.LifeAPI
import java.io.File
import java.time.Instant
import java.time.YearMonth
import java.time.ZoneId
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import com.ericedouard.life.settings.ai.AccountShare
import com.ericedouard.life.settings.ai.AiMonth
import com.ericedouard.life.settings.ai.agentAiWords
import com.ericedouard.life.settings.ai.ModelSpending
import com.ericedouard.life.settings.ai.ModelsInUse
import com.ericedouard.life.settings.ai.Money
import com.ericedouard.life.settings.ai.isPaidByUse
import com.ericedouard.life.settings.ai.priceOf
import com.ericedouard.life.settings.ai.shares
import com.ericedouard.life.settings.ai.spendingWords

private val now = Instant.parse("2026-12-21T12:00:00Z")
private val clock = HisClock(ZoneId.of("Europe/London"), is24Hour = true)

/** What is left on each account, whose it is and which to offer: the iPhone's cases. */
class AccountShareTest {
    private fun overview(used: Int, spare: String = "", backup: String? = null): AiOverview = LifeAPI.json.decodeFromString(
        """
        {"memory":{"provider":"OpenRouter"},${backup?.let { "\"backup\":\"$it\"," }.orEmpty()}
         "askLife":{"effective":"Claude · Big","instanceId":"a"},"agents":{"effective":"Claude · Big","instanceId":"a"},
         "accounts":[
          {"instanceId":"a","driver":"claudeAgent","label":"Claude","windows":[{"id":"w","kind":"session","label":"Session","resetsAt":"2026-12-21T18:00:00Z","usedPercent":$used}]},
          {"instanceId":"b","driver":"codex","label":"ChatGPT","windows":[{"id":"w","kind":"session","label":"Session"$spare}]}]}
        """,
    )

    private val choices: List<Setting.Choice> = LifeAPI.json.decodeFromString(
        """
        [{"label":"None","value":null},
         {"label":"","value":{"instanceId":"a","model":"big-1"},"agent":{"account":"Claude","instanceId":"a","model":"Big","modelId":"big-1","effort":"High"}},
         {"label":"","value":{"instanceId":"b","model":"other"},"agent":{"account":"ChatGPT","instanceId":"b","model":"Other","modelId":"other"}}]
        """,
    )

    @Test fun aUsedUpAccountOffersOnlyOneKnownToHaveRoom() {
        val known = overview(100, ""","usedPercent":12""")
        val shares = AccountShare.of(known, null, choices)
        assertEquals("one account’s use says nothing of another’s", listOf("Unknown", "Used up"), shares.map { it.figure })
        assertEquals("Ask Life and agents", shares[1].jobWords)
        assertEquals("Resets at 18:00", shares[1].foot(now, clock))
        assertEquals("b", AccountShare.offer(shares, known, choices)?.id)
        assertNull("never one his agents can’t run on", AccountShare.offer(shares, known, emptyList()))
        assertEquals("Ask Life and agents are paused.", AccountShare.paused(shares, null))
        assertEquals("Agents use your backup, ChatGPT.", AccountShare.paused(shares, "ChatGPT"))
        val unread = overview(100)
        assertNull("unknown is never room", AccountShare.offer(AccountShare.of(unread, null, choices), unread, choices))
        val open = overview(38)
        val fine = AccountShare.of(open, null, choices)
        assertEquals("62% left", fine[1].figure)
        assertNull(AccountShare.paused(fine, null))
        assertNull(AccountShare.offer(fine, open, choices))
        assertEquals("the one nothing runs on is last", listOf("memory", "a", "b"), AccountShare.all(open, null, choices).map { it.id })
        assertEquals("Not in use", AccountShare.all(open, null, choices).last().jobWords)
    }

    /** The iPhone's cases: what stands for his AIs while they are off comes from `setup` alone, never from the word "Off". */
    @Test fun anAiThatIsOffSaysOnlyWhyTheComputerDeclared() {
        for ((setup, words) in listOf("needed" to "Not set up yet", "paused" to "Automatic work is off", "later" to "Off", null to null)) {
            val overview = AiOverview(
                AiOverview.Memory("OpenRouter"), AiOverview.User("Off", setup = setup), AiOverview.User("Off"), backup = "ChatGPT · Small",
            )
            assertEquals("$setup", words, overview.offWords)
            val view = SettingsView(sections = emptyList(), settings = emptyList(), macSteps = emptyList(), aiOverview = overview)
            assertEquals("$setup", words ?: "Off", view.agentAiWords { null })
            assertEquals("$setup", if (setup == null) "ChatGPT · Small takes over" else "Nobody takes over now", overview.backupWords)
            assertEquals("Nobody takes over", overview.copy(backup = null).backupWords)
        }
    }

    @Test fun aCreditIsWhatIsLeftOfItAndOfTheMonth() {
        val spending = LifeAPI.json.decodeFromString<ModelSpending>("""{"openRouter":{"creditLeft":{"amount":15,"currency":"USD"},"memoryAndVoice":{"meteredUsageCost":{"amount":5,"currency":"USD"}}}}""")
        val memory = AccountShare.of(overview(1), spending, choices).first()
        assertEquals(0.75, memory.left!!, 0.0)
        assertEquals("$15.00 left", memory.figure)
        assertEquals("Pay as you go", memory.foot(now, clock))
    }

    @Test fun theBarIsOfTheMostUsedWindowThatCountsAModelInUse() {
        fun window(id: String, used: Int, gone: Int, more: String = "") =
            """{"id":"$id","label":"","usedPercent":$used,"windowDurationMins":100,"resetsAt":"${now.plusSeconds((100 - gone) * 60L)}"$more}"""
        val text = """
            {"memory":{"provider":"Claude","usage":{"usedPercent":50,"resetsAt":"2027-01-01T00:00:00Z"}},
             "askLife":{"effective":"Claude · Big","instanceId":"a"},"agents":{"effective":"Claude · Big","instanceId":"a"},
             "accounts":[{"instanceId":"a","driver":"claudeAgent","label":"Claude","windows":[${window("a", 20, 10)},${window("b", 70, 80)},${window("c", 95, 10, ",\"modelIds\":[\"small\"]")}]}]}
        """
        val shares = AccountShare.of(LifeAPI.json.decodeFromString(text), null, choices)
        assertEquals(0.5, shares[0].left!!, 0.0)
        assertNull("Life isn’t told how long memory’s window is", shares[0].window)
        assertEquals("Resets 1 January", shares[0].foot(now, clock))
        assertEquals("b", shares[1].window!!.id)
        assertEquals(UsagePace.State.Under, shares[1].window!!.pace(now)!!.state)
    }

    @Test fun lifesOwnAnswerIsRead() {
        val overview = LifeAPI.json.decodeFromString<AiOverview>(File("../../../fixtures/wire/life/read_settings_ai_accounts.json").readText())
        val shares = AccountShare.all(overview, null, emptyList())
        assertEquals(listOf("Claude", "Claude, second account", "Claude"), shares.map { it.name })
        assertEquals("Permission needed", shares[2].foot(now, clock))
        assertEquals("90% left", shares[1].figure)
        assertEquals("Resets Friday", shares[1].foot(now, clock))
        assertEquals("Claude, second account, claude-opus-5-5", overview.agents.words)
    }
}

class UsagePaceTest {
    /** A window of 100 minutes, `gone` of them passed. */
    private fun pace(used: Double?, gone: Double?, minutes: Long? = 100) =
        AiAccount.Window("w", "Session", resetsAt = gone?.let { now.plusSeconds(((100 - it) * 60).toLong()) }, usedPercent = used, windowDurationMins = minutes).pace(now)

    @Test fun itIsAheadOnOrUnderByMoreThanFivePoints() {
        val cases = mapOf(60.0 to 40.0 to "Ahead of pace", 42.0 to 40.0 to "On pace", 20.0 to 40.0 to "Under pace", 55.0 to 50.0 to "On pace", 56.0 to 50.0 to "Ahead of pace", 45.0 to 50.0 to "On pace", 44.0 to 50.0 to "Under pace")
        for ((at, words) in cases) assertEquals("$at", words, pace(at.first, at.second)!!.words)
        assertEquals("Under pace: some will be left when it resets.", pace(20.0, 40.0)!!.spoken)
    }

    @Test fun theMarkSitsAtWhatAnEvenUseWouldLeaveAndInsideTheBar() {
        assertEquals(0.75, pace(20.0, 25.0)!!.evenLeft, 0.0)
        assertEquals("the window has not begun", 1.0, pace(0.0, -10.0)!!.evenLeft, 0.0)
        assertEquals(0.98, pace(0.0, 0.0)!!.place, 0.0)
        assertEquals(0.02, pace(98.0, 99.5)!!.place, 0.0)
    }

    @Test fun anUnknownPaceIsNeverGuessed() {
        val unknown = listOf(pace(null, 40.0), pace(40.0, null), pace(40.0, 40.0, null), pace(40.0, 40.0, 0), pace(40.0, 100.0), pace(40.0, 120.0), pace(100.0, 40.0))
        assertTrue("$unknown", unknown.all { it == null })
    }
}

class ModelSpendingTest {
    private val month = YearMonth.of(2026, 12)

    @Test fun aMonthAddsUpItsKindsAndUnknownStaysUnknown() {
        val spending = LifeAPI.json.decodeFromString<ModelSpending>("""{"byKind":[{"kind":"night","tokens":18000000},{"kind":"daytime","tokens":3000000},{"kind":"agents"}],"month":{"amount":3,"currency":"USD"}}""")
        val december = AiMonth.of(month, spending)
        assertEquals("21 million tokens", AiMonth.words(december.memory))
        assertEquals("Unknown", AiMonth.words(december.agents))
        assertEquals(listOf("1.5 million tokens", "500 thousand tokens", "0 tokens", "2 thousand tokens"), listOf(1_500_000L, 500_000L, 0L, 2_001L).map(AiMonth::words))
        assertEquals("nothing ran", 0L, AiMonth.of(month, ModelSpending(byKind = emptyList())).memory)
        assertNull("not read", AiMonth.of(month, null).memory)
        assertEquals("months before the first use are left out", listOf(december), AiMonth.shown(listOf(december, AiMonth.of(month.minusMonths(1), null))))
    }

    @Test fun theLimitsRowSaysOnlyWhatIsKnown() {
        assertEquals("$5.80 of $20 this month", spendingWords(Money(5.8), 20.0))
        assertEquals("$20.50 a month", spendingWords(null, 20.5))
        assertEquals("$5.80 this month, no limit", spendingWords(Money(5.8), null))
        assertEquals("No limit", spendingWords(null, null))
        assertEquals(true, isPaidByUse(listOf("openrouter"), null))
        assertNull(isPaidByUse(listOf("claude", null), null))
        assertEquals(false, isPaidByUse(listOf("claude"), ModelSpending(month = Money(0.0))))
    }

    @Test fun lifesOwnAnswerIsRead() {
        val spending = LifeAPI.json.decodeFromString<ModelSpending>(File("../../../fixtures/wire/life/read_model_spending.json").readText())
        assertEquals(AiMonth(month, 1000, 500_000), AiMonth.of(month, spending))
        assertEquals("$0.35", spending.month!!.words)
    }
}
