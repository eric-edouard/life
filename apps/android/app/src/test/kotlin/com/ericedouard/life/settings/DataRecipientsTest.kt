package com.ericedouard.life.settings

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import com.ericedouard.life.settings.ai.AiAccount
import com.ericedouard.life.settings.ai.AiOverview
import com.ericedouard.life.settings.privacy.DataRecipient
import com.ericedouard.life.settings.privacy.Product
import com.ericedouard.life.settings.agents.RegisteredAgent
import com.ericedouard.life.settings.agents.RegisteredAgents
import com.ericedouard.life.settings.privacy.listed
import com.ericedouard.life.settings.privacy.mapColumns
import com.ericedouard.life.settings.privacy.sharedWithDeveloper

/** Who receives his data, by the iPhone's cases (`PrivacyFactsTests.swift`), with Google in Apple's place. */
class DataRecipientsTest {
    private val noAgents = RegisteredAgents(agents = emptyList())
    private fun view(vararg rows: String, overview: AiOverview? = null) =
        settingsOf("""{"sections":[],"settings":[${rows.joinToString(",")}]}""").copy(aiOverview = overview)
    private fun row(key: String, value: String, more: String = "") =
        """{"key":"$key","label":"$key","section":"x","value":$value,"isChanged":true$more}"""
    private fun all(view: SettingsView, agents: RegisteredAgents? = noAgents) = DataRecipient.all(view, agents) { it.value }
    private fun names(view: SettingsView) = all(view).recipients.map { it.name }

    /** The memory on `engine`; Ask Life and the agents on account "a", which `driver` runs and he calls `named`. */
    private fun overview(engine: String, driver: String, named: String, askLife: String = "a", vararg more: AiAccount) = AiOverview(
        AiOverview.Memory("Memory’s", engine), AiOverview.User("$named · big", askLife), AiOverview.User("$named · big", "a"),
        accounts = listOf(AiAccount("a", driver, named)) + more,
    )

    @Test fun speechGoesToMicrosoftOnlyWhereHeChoseIt() {
        fun speech(view: SettingsView) = DataRecipient.speech { view.setting(it)?.value }
        assertTrue(speech(view(row("voice.transcriber", "null"), row("voice.heyLifeTranscriber", "\"local\""))).isEmpty())
        assertEquals(listOf("All recordings"), speech(view(row("voice.transcriber", "\"mai\""))))
        val some = all(view(row("voice.transcriber", "\"mai\"")))
        assertEquals("All recordings", some.recipients.first { it.id == "microsoft" }.gets)
        assertTrue("the rest isn't known", "some speech to text" in some.unknown)
    }

    @Test fun chatVoiceNotesGoToMicrosoftWithACloudTranscriber() {
        fun microsoft(transcriber: String) = view(row("voice.transcriber", "\"$transcriber\"")).let { view -> DataRecipient.microsoft { view.setting(it)?.value } }
        for (cloud in listOf("mai", "hybrid")) {
            val (gets, never) = microsoft(cloud)
            assertTrue(cloud, "Voice messages in your chats" in gets)
            assertEquals("Your written messages and notes", never)
        }
        assertEquals(listOf("Your custom words, so names are spelled right") to "Your messages and notes", microsoft("local"))
    }

    @Test fun theMemorysAiGetsHealthAndPhotosOnlyWhereTheyAreOn() {
        fun got(sources: String) = view(row("sources", sources)).let { view -> DataRecipient.fromPhone { view.setting(it)?.value } }
        assertEquals("Sleep and workouts, and your photos’ places, dates, words and names", got("""["photos","apple-health"]"""))
        assertEquals("Sleep and workouts", got("""["apple-health"]"""))
        assertEquals("Your photos’ places, dates, words and names", got("""["photos"]"""))
        assertEquals(null, got("""["notes"]"""))
        // Ask Life's account is marked, in the memory's row where they share a company: it translates.
        val apart = all(view(overview = overview("openrouter", "claudeAgent", "Work"))).recipients
        assertEquals(listOf("Claude"), apart.filter { it.isAskLife }.map { it.name })
        val shared = all(view(overview = overview("claude", "claudeAgent", "Work"))).recipients
        assertEquals(listOf(true), shared.filter { it.isAskLife }.map { it.buildsMemory })
    }

    @Test fun agentsLifeCannotReadAreUnknownNotNone() {
        fun unknown(service: RegisteredAgents.Service) = all(view(), RegisteredAgents(agents = emptyList(), agentService = service)).unknown
        assertTrue("AI for some agents" in unknown(RegisteredAgents.Service.Unreadable))
        assertFalse("AI for some agents" in unknown(RegisteredAgents.Service.Off))
    }

    @Test fun aRecipientIsNeverLeftOutInSilence() {
        val nothing = all(view(), agents = null)
        assertEquals(listOf("google"), nothing.recipients.map { it.id })
        assertEquals(listOf("your AI", "AI for some agents", "speech to text", "usage and diagnostics"), nothing.unknown)
        assertTrue("AI for some projects" in all(view(row(DataRecipient.SCOPES, "null", ""","isUnavailable":true"""))).unknown)

        val reports = SettingsMap.reports.mapIndexed { index, key -> row(key, "${index == 0}") }
        val speech = DataRecipient.speechKeys.map { row(it, "\"local\"") }
        val scope = row(
            DataRecipient.SCOPES,
            """{"project:garden":{"selection":{"instanceId":"other"}},"project:pond":{"selection":{"instanceId":"codex"}},"project:shed":{"selection":{"instanceId":"claude"}}}""",
        )
        val known = all(view(*(reports + speech + scope).toTypedArray(), overview = overview("openrouter", "claudeAgent", "Work")))
        assertTrue("${known.unknown}", known.unknown.isEmpty())
        assertEquals(listOf("OpenRouter", "Claude", "Another AI", "ChatGPT", "Google", "Life’s developer"), known.recipients.map { it.name })
        assertEquals("Some diagnostics", known.recipients.last().gets)
    }

    @Test fun googleSaysWhatPushBringsItOnlyWhileItDoes() {
        fun google(isPushed: Boolean) = DataRecipient.all(view(), noAgents, isPushed) { it.value }.recipients.single { it.id == "google" }.gets
        assertEquals("Code scanner and location help", google(false))
        assertEquals("Notification ids, code scanner, location help", google(true))
        assertEquals(2, DataRecipient.google(false).first.size)
        val (gets, never) = DataRecipient.google(true)
        assertTrue(gets.any { "kind, level and ids" in it })
        assertTrue(never, "Your words" in never)
    }

    @Test fun anAccountsNameNeverHidesWhoReceives() {
        // A Codex account he calls "Claude", beside a real Claude.
        val misnamed = all(view(overview = overview("claude", "codex", "Claude"))).recipients
        assertEquals(listOf("Claude", "ChatGPT", "Google"), misnamed.map { it.name })
        assertEquals(listOf(Product.Claude, Product.Chatgpt, Product.Google), misnamed.map { it.product })
        // A project's own account, signed out and so not listed: its id says who it is.
        val scope = row(DataRecipient.SCOPES, """{"project:garden":{"selection":{"instanceId":"codex_0123456789ab"}}}""")
        assertEquals(
            listOf("OpenRouter", "Claude", "ChatGPT", "Google"), names(view(scope, overview = overview("openrouter", "claudeAgent", "ChatGPT"))),
        )
        // Pi sends to whichever company he set, so two of its accounts stay two, by his names for them.
        val pis = overview("claude", "pi", "Garden", askLife = "b", AiAccount("b", "pi", "Pond"))
        assertEquals(listOf("Claude", "Pond", "Garden", "Google"), names(view(overview = pis)))
    }

    @Test fun oneCompanyIsOneRecipientThatSaysAllItDoes() {
        val both = all(view(overview = overview("claude", "claudeAgent", "Work"))).recipients
        assertEquals(2, both.size)
        assertTrue(both[0].buildsMemory && both[0].runsAgents && !both[0].isForSome)
        val scope = row(DataRecipient.SCOPES, """{"project:garden":{"selection":{"instanceId":"claudeAgent"}},"project:pond":{"selection":{"instanceId":"claudeAgent_0123456789ab"}}}""")
        val apart = all(view(scope, overview = overview("claude", "codex", "Work"))).recipients
        assertEquals(listOf("Claude", "ChatGPT", "Google"), apart.map { it.name })
        assertTrue(apart[0].buildsMemory && apart[0].runsAgents && apart[0].isForSome)
        assertEquals("Messages, notes, some agents’ work", apart[0].gets)
    }

    @Test fun anAgentsOwnAccountCountsWhileItWorks() {
        fun agent(status: RegisteredAgent.Status) = RegisteredAgents(agents = listOf(RegisteredAgent("g", "Garden", status = status, runtime = "grok")))
        val view = view(overview = overview("claude", "claudeAgent", "Work"))
        assertTrue(all(view, agent(RegisteredAgent.Status.Waiting)).recipients.any { it.name == "Grok" })
        for (over in listOf(RegisteredAgent.Status.Ended, RegisteredAgent.Status.HandedOver, RegisteredAgent.Status.Stopped)) assertFalse("$over", all(view, agent(over)).recipients.any { it.name == "Grok" })
    }

    /** Older history and imports go to the AI he picked for them, else to the memory's (SECURITY.md). */
    @Test fun whoReadsOlderHistoryIsNeverLeftOut() {
        fun history(value: String, engine: String, driver: String = "claudeAgent") =
            all(view(row(DataRecipient.HISTORY, value, ""","choices":[{"label":"Example AI","value":"example-plugin"}]"""), overview = overview(engine, driver, "Work")))
        fun reader(everyone: DataRecipient.Everyone) = everyone.recipients.single { it.readsHistory }
        assertTrue("not picked, the memory's own", reader(history("null", "openrouter")).buildsMemory)
        assertTrue("picked, and the same", reader(history("\"claude\"", "claude")).buildsMemory)
        val alone = reader(history("\"codex\"", "openrouter"))
        assertEquals(listOf("ChatGPT", "Older messages and imports"), listOf(alone.name, alone.gets))
        assertEquals("Set by your plan", DataRecipient.dataKept(alone, overview("openrouter", "claudeAgent", "Work")))
        assertEquals("Example AI", reader(history("\"example-plugin\"", "claude")).name)
        val merged = reader(history("\"claude\"", "openrouter"))
        assertEquals(listOf("Claude", "Older messages, questions and tasks"), listOf(merged.name, merged.gets))
        val unread = all(view(row(DataRecipient.HISTORY, "null", ""","isUnavailable":true"""), overview = overview("openrouter", "claudeAgent", "Work")))
        assertTrue("AI for older history" in unread.unknown)
        assertFalse(unread.recipients.any { it.readsHistory })
    }

    @Test fun recordingsAreNotSharedOnlyWhereNoneCanPass() {
        val everyWord = "Recordings, and the pictures in your photo library"
        fun notShared(engine: String, vararg speech: String?): String? {
            val held = DataRecipient.speechKeys.zip(speech).mapNotNull { (key, value) -> value?.let { row(key, "\"$it\"") } }
            val view = view(*held.toTypedArray(), overview = overview(engine, "codex", "Work"))
            return DataRecipient.notShared(all(view).recipients.first()) { view.setting(it)?.value }
        }
        assertEquals(everyWord, notShared("openrouter", "local", "local"))
        assertEquals("The pictures in your photo library", notShared("openrouter", "hybrid", "local"))
        assertEquals("The pictures in your photo library", notShared("openrouter", "local", "mai"))
        assertEquals("unread, it may pass", "The pictures in your photo library", notShared("openrouter", "local", null))
        assertEquals(everyWord, notShared("claude", "mai", "mai"))
    }

    /** Portraits go to Claude alone, on a memory of its own or where he picked it (SECURITY.md). */
    @Test fun whoDrawsPortraitsIsNeverLeftOut() {
        fun drawing(value: String, engine: String, driver: String) = all(view(row(DataRecipient.PORTRAITS, value), overview = overview(engine, driver, "Work")))
            .recipients.filter { it.drawsPortraits }
        assertTrue(drawing("null", "openrouter", "claudeAgent").isEmpty())
        val alone = drawing("\"claude\"", "openrouter", "codex").single()
        assertEquals("Claude" to false, alone.name to (alone.buildsMemory || alone.runsAgents))
        assertEquals("Set by your plan", DataRecipient.dataKept(alone, overview("openrouter", "codex", "Work")))
        assertTrue(drawing("\"claude\"", "openrouter", "claudeAgent").single().runsAgents)
        assertTrue(drawing("null", "claude", "codex").single().buildsMemory)
        val noHistories = view(row(DataRecipient.PORTRAITS, "\"claude\""), row("personal.histories", "null"), overview = overview("openrouter", "codex", "Work"))
        assertFalse(all(noHistories).recipients.any { it.drawsPortraits })
        assertTrue("AI for portraits" in all(view(row(DataRecipient.PORTRAITS, "null", ""","isUnavailable":true"""))).unknown)
    }

    @Test fun lifesOwnAnswerIsRead() {
        val claude = all(wireSettings()).recipients.first()
        assertEquals("Claude" to "Set by your plan", claude.name to DataRecipient.dataKept(claude, wireSettings().aiOverview))
    }

    @Test fun lifesDeveloperIsSaidToReceiveOnlyWhatIsKnownToBeOn() {
        fun shared(vararg rows: String) = sharedWithDeveloper(view(*rows)) { it.value }
        assertEquals(emptyList<String>() to emptyList<String>(), shared())
        assertEquals(emptyList<String>() to emptyList<String>(), shared(row("reporting.setup", "false"), row("reporting.analytics", "null", ""","isUnavailable":true""")))
        assertEquals(
            listOf("Kinds of errors", "Which features you use", "Your internet address and a random ID") to listOf("Sync failed, twice"),
            shared(row("reporting.diagnostics", "true"), row("reporting.analytics", "true"), row("reporting.setup", "false")),
        )
    }

    @Test fun theMapsColumnsStayEven() {
        assertEquals(emptyList<Int>(), mapColumns(0))
        assertEquals(listOf(0, 1, 2), mapColumns(3))
        // Nine: five, then four; the fifth column ends a row above.
        assertEquals(listOf(5, 6, 7, 8, 4), mapColumns(9))
        assertEquals("a, b and c", listed(listOf("a", "b", "c")))
    }
}
