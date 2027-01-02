package com.ericedouard.life.settings

import com.ericedouard.life.settings.phone.ComputerSystem
import com.ericedouard.life.connector.FakeLife
import com.ericedouard.life.connector.FakeLife.Companion.answer
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeOAuth
import com.ericedouard.life.connector.MCPClient
import com.ericedouard.life.settings.phone.RememberedScreen
import com.ericedouard.life.settings.phone.ScreenToday
import com.ericedouard.life.settings.phone.ScreenTodayModel
import com.ericedouard.life.settings.phone.ScreenTodayModel.Forgetting
import java.io.File
import java.time.Instant
import java.time.ZoneOffset
import java.util.Collections
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.job
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.ConnectionPool
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Today on his computer's screen, read and forgotten against a made-up Life. */
class ScreenTodayTest {
    private val fixture = File("../../../fixtures/wire/life/read_screen_words_today.json").readText()
    private val now = Instant.parse("2026-11-10T10:05:00Z")
    private val life = FakeLife()
    private val store = FakeLife.Memory()
    private val deletions: MutableList<JsonObject> = Collections.synchronizedList(mutableListOf())
    /** What Life answers a deletion's preview with, when it refuses. */
    @Volatile private var refusal: String? = null

    @After fun stop() = life.close()

    init {
        life.mcp = { exchange, body ->
            val params = Json.parseToJsonElement(body).jsonObject["params"]!!.jsonObject
            val text = when (params["name"]!!.jsonPrimitive.content) {
                "read_screen_words_today" -> fixture
                "delete_from_memory" -> refusal ?: """{"confirm":"digest-1"}""".also { deletions += params["arguments"]!!.jsonObject }
                else -> error("no such tool here")
            }
            exchange.answer(
                200,
                """{"jsonrpc":"2.0","id":1,"result":{"isError":${text == refusal},"content":[{"type":"text","text":${Json.encodeToString(text)}}]}}""",
            )
        }
    }

    private val client by lazy {
        val http = LifeOAuth.defaultHttp.newBuilder().connectionPool(ConnectionPool(0, 1, TimeUnit.SECONDS)).build()
        MCPClient(store, http = { http })
    }

    private suspend fun CoroutineScope.model(): ScreenTodayModel {
        store.held = life.pair()
        val api = { store.held?.let { LifeAPI(client, it.pairingId) } }
        return ScreenTodayModel(api, SettingsModel(api, this), this) { now }.also { it.read() }
    }

    private suspend fun CoroutineScope.settled() = coroutineContext.job.children.forEach { it.join() }

    @Test fun lifesAnswerIsReadAndPlacedOnHisDay() {
        val today = ScreenToday.parse(fixture)
        assertEquals(today.count, today.marks.size)
        assertEquals(listOf("Diary"), today.apps.filter { it.isExcluded }.map { it.name })
        val strip = today.strip(now)
        assertEquals(1f, strip.place(now))
        assertTrue(strip.hours(ZoneOffset.UTC).size in 1..3)
        assertEquals("1,240 windows", ScreenToday.windows(1240))
        assertEquals("1 window", ScreenToday.windows(1))
    }

    @Test fun onlyWhatHeSawChosenGoesOnLifesOwnPreview() = runBlocking<Unit> {
        val model = model()
        model.choose(ScreenToday.Span.Hour)
        assertEquals(listOf("Alder cabin, by the lake"), model.chosen.map { it.title })
        model.forget()
        settled()
        assertEquals(Forgetting.Done, model.forgetting)
        assertEquals(2, deletions.size)
        assertTrue("screen-words:2026-11-10T09:05:00Z/2026-11-10T10:04:58Z" in deletions.first()["refs"].toString())
        assertNull(deletions.first()["confirm"])
        assertEquals("digest-1", deletions.last()["confirm"]!!.jsonPrimitive.content)
    }

    @Test fun nothingLeftThereIsForgottenAndARefusalIsNot() = runBlocking<Unit> {
        val model = model()
        model.choose(ScreenToday.Span.Today)
        refusal = "Life is busy."
        model.forget()
        settled()
        assertEquals(Forgetting.Unsure, model.forgetting)
        refusal = "no screen words there."
        model.forget()
        settled()
        assertEquals(Forgetting.Done, model.forgetting)
        assertTrue(deletions.isEmpty())
    }

    @Test fun theSameTimeAgainPutsTheMarksBack() = runBlocking<Unit> {
        val model = model()
        model.choose(ScreenToday.Span.Quarter)
        model.choose(ScreenToday.Span.Quarter)
        assertNull(model.span)
        assertTrue(model.chosen.isEmpty())
    }

    @Test fun itsLineSaysWhatItReadOrTheOneThingItNeeds() {
        fun line(isOn: Boolean, status: MacStep.Status, windows: Int?, system: ComputerSystem = ComputerSystem.Unknown): String? {
            val view = SettingsView(
                sections = emptyList(),
                settings = listOf(Setting("screen.remembersWords", "A", section = "host", value = JsonPrimitive(isOn), isChanged = true)),
                macSteps = listOf(MacStep("computer_screen", "A", section = "host", status = status, canOpen = true)),
            )
            return RememberedScreen.of(view, windows, system) { it.value }.line
        }
        assertEquals("1,240 windows today", line(true, MacStep.Status.Done, 1240))
        assertEquals("Nothing yet today", line(true, MacStep.Status.Done, 0))
        assertNull(line(true, MacStep.Status.Done, null))
        assertEquals("Needs Screen Recording", line(true, MacStep.Status.Needed, 3))
        assertEquals("Needs text reading", line(true, MacStep.Status.Needed, 3, ComputerSystem.Windows))
        assertEquals("Waiting for your computer", line(true, MacStep.Status.Waiting, 3))
        assertEquals("Find anything you saw on it", line(false, MacStep.Status.Needed, 3))
    }
}
