package com.ericedouard.life.settings

import com.ericedouard.life.connector.FakeLife
import com.ericedouard.life.connector.FakeLife.Companion.answer
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeOAuth
import com.ericedouard.life.connector.MCPClient
import java.util.Collections
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.job
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.ConnectionPool
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import com.ericedouard.life.settings.privacy.DataSource
import com.ericedouard.life.settings.privacy.PairedApps
import com.ericedouard.life.settings.privacy.SourceUse
import com.ericedouard.life.settings.privacy.choose
import com.ericedouard.life.settings.privacy.connectedAppsLine
import com.ericedouard.life.settings.privacy.kindOf

/** His data sources and paired apps, by the iPhone's cases (`PrivacyFactsTests.swift`), and what each tap sends to a made-up Life. */
class PrivacyPagesTest {
    @Test fun activityIsOptionalAndUnknownCategoriesStayUnknown() {
        assertNull(wireSettings().aiOverview?.privacy)
        val activity = LifeAPI.json.decodeFromString<com.ericedouard.life.settings.ai.AiOverview.Activity>(
            """{"coverage":"partial","since":"2026-12-29T11:00:00Z","events":[{"at":"2026-12-29T18:00:00Z","recipient":"openrouter","categories":["text"],"outcome":"attempted"},{"at":"2026-12-29T17:00:00Z","recipient":"openrouter","categories":["text","image"],"outcome":"attempted"}]}""",
        )
        assertEquals(listOf("Text", "Text and pictures"), activity.events.map { it.materials })
        assertEquals("Unknown", activity.events.first().copy(categories = listOf("other")).materials)
    }

    private val life = FakeLife()
    private val store = FakeLife.Memory()
    @Volatile private var on = """["notes","line"]"""
    @Volatile private var hidden = """["notes"]"""
    @Volatile private var paired = listOf("one", "two")
    @Volatile private var refusal: String? = null
    /** Life does as asked, then its answer is lost. */
    @Volatile private var isAnswerLost = false
    /** Each change Life got: the setting and its value, or the pairing ended. */
    private val changes = Collections.synchronizedList(mutableListOf<Pair<String, String>>())

    @After fun stop() = life.close()

    init {
        life.mcp = { exchange, body ->
            val params = Json.parseToJsonElement(body).jsonObject["params"]!!.jsonObject
            val arguments = params["arguments"]!!.jsonObject
            val tool = params["name"]!!.jsonPrimitive.content
            when (tool) {
                "change_setting" -> {
                    val change = arguments["changes"]!!.jsonArray.single().jsonObject
                    val (key, value) = change["key"]!!.jsonPrimitive.content to change["value"].toString()
                    changes += key to value
                    if (refusal == null) if (key == "sources") on = value else hidden = value
                }
                "revoke_paired_app" -> {
                    val client = arguments["client"]!!.jsonPrimitive.content
                    changes += tool to client
                    if (refusal == null) paired = paired - client
                }
            }
            val isRead = tool == "read_settings"
            val text = if (isRead) settings() else refusal ?: "{}"
            if (isAnswerLost && !isRead) exchange.answer(502)
            else exchange.answer(200, """{"jsonrpc":"2.0","id":1,"result":{"isError":${!isRead && refusal != null},"content":[{"type":"text","text":${Json.encodeToString(text)}}]}}""")
        }
    }

    private fun settings(): String {
        fun row(key: String, value: String) =
            """{"key":"$key","label":"$key","section":"sources","value":$value,"isChanged":true,"control":{"kind":"multi","options":["notes","line","git"]},"rules":["confirm"],
              "choices":[{"label":"Notes","value":"notes"},{"label":"LINE","value":"line"},{"label":"Git","value":"git"}]}"""
        val apps = paired.joinToString(",") { """{"client":"$it","name":"Claude","isPhone":false}""" }
        return """{"sections":[],"settings":[${row("sources", on)},${row(SettingsMap.HIDDEN_SOURCES, hidden)}],"pairedApps":[$apps]}"""
    }

    private fun api(): LifeAPI? = store.held?.let { LifeAPI(client, it.pairingId) }
    private val client by lazy {
        val http = LifeOAuth.defaultHttp.newBuilder().connectionPool(ConnectionPool(0, 1, TimeUnit.SECONDS)).build()
        MCPClient(store, http = { http })
    }

    private fun CoroutineScope.model(): SettingsModel {
        store.held = life.pair()
        return SettingsModel(::api, this)
    }

    private suspend fun CoroutineScope.settled() = coroutineContext.job.children.forEach { it.join() }

    private fun SettingsModel.source(id: String) = DataSource.all(view!!, null, ::shown)!!.first { it.id == id }
    private fun SettingsModel.choose(use: SourceUse, id: String) = choose(use, source(id), view!!)

    private fun line(state: Integration.State, needsSignIn: Boolean) =
        listOf(Integration("network:line", "LINE", "messaging", needsSignIn = needsSignIn, state = state, source = "line"))

    @Test fun aSourceSaysWhetherItIsReadHiddenOrOff() {
        fun all(integrations: List<Integration>?) = DataSource.all(settingsOf(settings()), integrations) { it.value }
        val signedOut = line(Integration.State.WaitingOnUser, needsSignIn = true)
        assertEquals(listOf("Hidden", "Signed out", "Off"), all(signedOut)!!.map { it.word })
        assertEquals(listOf(true, true, false), all(signedOut)!!.map { it.isInUse })
        assertEquals("Needs attention", all(line(Integration.State.Broken, needsSignIn = false))!![1].word)
        assertEquals("read as it should", null, all(null)!![1].word)
        on = """["notes"]"""
        assertEquals("off does not hide a lost sign-in", "Signed out", all(signedOut)!![1].word)
        assertEquals("Off", all(line(Integration.State.Broken, needsSignIn = false))!![1].word)
        assertNull("not known is not off", DataSource.all(settingsOf(settings()), null) { null })
        assertNull(DataSource.all(settingsOf("""{"sections":[],"settings":[]}"""), null) { it.value })
    }

    @Test fun aSourceIsHiddenBeforeItIsRead() = runBlocking<Unit> {
        val model = model()
        model.refresh()
        model.choose(SourceUse.Hidden, "git")
        assertEquals("Hide Git from memory?", model.question!!.title)
        model.answer(isYes = true)
        settled()
        assertEquals("nothing reads it before his second yes", listOf(SettingsMap.HIDDEN_SOURCES to """["notes","git"]"""), changes)
        assertEquals("Read Git?", model.question!!.title)
        model.answer(isYes = true)
        settled()
        assertEquals("sources" to """["notes","line","git"]""", changes.last())
        assertEquals(SourceUse.Hidden, model.source("git").use)
    }

    @Test fun aSourceIsReadBeforeItIsShown() = runBlocking<Unit> {
        on = """["line"]"""
        val model = model()
        model.refresh()
        model.choose(SourceUse.Shown, "notes")
        model.answer(isYes = true)
        settled()
        assertEquals("Show Notes in memory?", model.question!!.title)
        model.answer(isYes = true)
        settled()
        assertEquals(listOf("sources" to """["notes","line"]""", SettingsMap.HIDDEN_SOURCES to "[]"), changes)
        // Off keeps what it knows as it was, and asks nothing.
        model.choose(SourceUse.Off, "notes")
        assertNull(model.question)
        settled()
        assertEquals("sources" to """["line"]""", changes.last())
    }

    @Test fun aHideLifeRefusesNeverTurnsTheSourceOn() = runBlocking<Unit> {
        val model = model()
        model.refresh()
        refusal = "Not now."
        model.choose(SourceUse.Hidden, "git")
        model.answer(isYes = true)
        settled()
        assertEquals("only the hide went", 1, changes.size)
        assertNull(model.question)
        assertEquals("Not now.", model.refusal(SettingsMap.HIDDEN_SOURCES))
        assertEquals(SourceUse.Off, model.source("git").use)
    }

    @Test fun aQuestionOfAnotherPairingSendsNothing() = runBlocking<Unit> {
        val model = model()
        model.refresh()
        val old = model.view!!
        model.choose(SourceUse.Hidden, "git")
        val asked = model.question!!
        store.held = life.pair()
        asked.yes()
        model.ask(old, "T", "M", "A", isDestructive = false) { error("asked under a pairing that ended") }
        assertNull(model.question)
        settled()
        assertTrue(changes.isEmpty())
    }

    @Test fun aPairingIsEndedAfterHisYesAndALostAnswerIsSettledByWhatLifeHolds() = runBlocking<Unit> {
        val model = model()
        model.refresh()
        val apps = PairedApps(model, this) { "two" }
        fun revoke(client: String) = apps.revoke(model.view!!.pairedApps.first { it.client == client }, model.view!!)
        revoke("one")
        model.answer(isYes = false)
        settled()
        assertTrue(changes.isEmpty())
        refusal = "Not now."
        revoke("one")
        model.answer(isYes = true)
        settled()
        assertEquals("one" to "Not now.", apps.refusal)
        refusal = null
        isAnswerLost = true
        revoke("one")
        model.answer(isYes = true)
        settled()
        assertEquals(listOf("two"), model.view!!.pairedApps.map { it.client })
        assertNull(apps.refusal)
        assertNull(apps.revoking)
    }

    @Test fun revokingThisVeryPhoneSaysSo() = runBlocking<Unit> {
        val model = model()
        model.refresh()
        val apps = PairedApps(model, this) { "mine" }
        fun said(client: String, isPhone: Boolean): String {
            apps.revoke(PairedApp(client, "Life for Android", isPhone = isPhone), model.view!!)
            return model.question!!.message.also { model.answer(isYes = false) }
        }
        assertEquals("This phone loses Life right away. What’s on it stays until you tap Forget.", said("mine", isPhone = true))
        assertEquals("It loses access right away. What’s on it stays: tap Forget on that phone, or erase it.", said("other", isPhone = true))
        assertEquals("It loses access right away. Pairing it again takes a new code.", said("other", isPhone = false))
        assertTrue(changes.isEmpty())
    }

    @Test fun aLostRevokeStillListedSaysLifeDidNotGetIt() = runBlocking<Unit> {
        val model = model()
        model.refresh()
        val apps = PairedApps(model, this) { null }
        refusal = "Not now."
        isAnswerLost = true
        apps.revoke(model.view!!.pairedApps.first(), model.view!!)
        model.answer(isYes = true)
        settled()
        assertEquals("one" to SettingsModel.NOT_KEPT, apps.refusal)
    }

    @Test fun aSourceShownOnAnotherPhoneIsHiddenAgainBeforeItIsRead() = runBlocking<Unit> {
        on = """["line"]"""
        val model = model()
        model.refresh()
        hidden = "[]"
        model.choose(SourceUse.Hidden, "notes")
        settled()
        assertEquals(listOf(SettingsMap.HIDDEN_SOURCES to """["notes"]"""), changes)
        assertEquals("Read Notes?", model.question!!.title)
    }

    @Test fun anOpenQuestionIsNeverReplaced() = runBlocking<Unit> {
        val model = model()
        model.refresh()
        model.choose(SourceUse.Hidden, "git")
        model.ask(model.view!!, "Another?", "M", "A", isDestructive = false) { error("never asked") }
        assertEquals("Hide Git from memory?", model.question!!.title)
        model.answer(isYes = true)
        settled()
        assertEquals(1, changes.size)
    }

    @Test fun oneAppPairedTwiceIsOneRow() {
        val phone = PairedApp("p", "Life for iPhone", isPhone = true)
        val agent = PairedApp("a", "Codex", agent = "codex")
        val claude = PairedApp("c", "Claude")
        assertEquals("None", connectedAppsLine(emptyList()))
        assertEquals("1 app can reach Life", connectedAppsLine(listOf(claude, claude.copy(client = "d"))))
        assertEquals("3 apps can reach Life", connectedAppsLine(listOf(phone, agent, claude)))
        assertEquals(listOf("Phone", "Agent", "App", "App, paired 2 times"), listOf(listOf(phone), listOf(agent), listOf(claude), listOf(claude, claude)).map { kindOf(it) })
        val own = { app: PairedApp -> app.client == "p" }
        assertEquals("This phone", kindOf(listOf(phone), own))
        assertEquals("This phone and 1 more", kindOf(listOf(phone, phone.copy(client = "q")), own))
    }
}
