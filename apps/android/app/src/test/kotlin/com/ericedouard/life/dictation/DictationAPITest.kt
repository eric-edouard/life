package com.ericedouard.life.dictation

import com.ericedouard.life.Pairing
import com.ericedouard.life.connector.FakeLife.Companion.answer
import com.sun.net.httpserver.HttpServer
import java.net.InetSocketAddress
import java.util.Collections
import java.util.Locale
import kotlinx.coroutines.runBlocking
import okhttp3.OkHttpClient
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

/** The real calls against a made-up computer. */
class DictationAPITest {
    private val computer = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
    private val asked: MutableList<String> = Collections.synchronizedList(mutableListOf())
    private val previews: MutableList<String> = Collections.synchronizedList(mutableListOf())
    @Volatile private var says: Pair<Int, String> = 200 to """{"text":"Book a table"}"""

    init {
        computer.createContext("/voice/") {
            val type = it.requestHeaders.getFirst("content-type")
            it.requestHeaders.getFirst("x-preview")?.let(previews::add)
            asked += "${it.requestMethod} ${it.requestURI} $type ${it.requestHeaders.getFirst("authorization")} ${it.requestBody.readBytes().decodeToString()}"
            it.answer(says.first, says.second)
        }
        computer.start()
    }

    @After fun stop() = computer.stop(0)

    private val api = DictationAPI(Pairing("http://127.0.0.1:${computer.address.port}/voice/", "made-up-token-0001"), OkHttpClient())
    private val range = QuietRange("6f1c1d0e-0000-4000-8000-000000000001", "2026-12-23T09:59:58Z", "2026-12-23T10:00:07Z")

    private fun failure(status: Int, body: String): ComputerSpeechError {
        says = status to body
        return assertThrows(ComputerSpeechError::class.java) { runBlocking { api.words(byteArrayOf(1), DictationAPI.Route.Field) } }
    }

    @Test fun `each choice has its own way`() = runBlocking<Unit> {
        for (route in DictationAPI.Route.entries) assertEquals("Book a table", api.words("ogg".toByteArray(), route))
        assertEquals(
            listOf("dictation/transcript", "dictation/composer", "dictation/composer/remote").map { "POST /voice/$it audio/ogg Bearer made-up-token-0001 ogg" }, asked,
        )
        assertTrue("a whole recording is no preview", previews.isEmpty())
        api.words("ogg".toByteArray(), DictationAPI.Route.Composer, isLive = true)
        assertEquals(listOf("1"), previews)
    }

    @Test fun `only Ask Life has routes of its own, and only it can ask for the cloud`() {
        fun routes(target: String) = DictationMode.entries.map { DictationAPI.Route.of(it, FieldDictations.isComposer(target)) }
        val askLife = listOf(DictationAPI.Route.Field, DictationAPI.Route.Composer, DictationAPI.Route.Cloud)
        assertEquals(askLife, routes(""))
        assertEquals(askLife, routes("settings/vocabulary"))
        assertEquals(List(3) { DictationAPI.Route.Field }, routes(FieldDictations.ofField("vocabulary/add")))
    }

    @Test fun `its refusals are its own, and a silent one was never reached`() {
        assertTrue(failure(503, """{"error":"identity_busy","message":"the speech service is busy"}""").isBusy)
        val failed = failure(502, """{"error":"transcription_failed","message":"Some of its words are missing."}""") as ComputerSpeechError.Refused
        assertEquals("Some of its words are missing" to "transcription_failed", failed.reason to failed.code)
        assertNull((failure(401, "") as ComputerSpeechError.Refused).code)
        for (status in listOf(502, 503, 504, 530)) assertTrue(failure(status, "<html>") is ComputerSpeechError.NotReached)
        assertTrue(failure(200, "<html>") is ComputerSpeechError.NotReached)
        computer.stop(0)
        assertTrue(failure(200, "") is ComputerSpeechError.NotReached)
    }

    @Test fun `a stretch to leave out goes until his computer has it or will never take it`() = runBlocking<Unit> {
        says = 200 to "{}"
        assertTrue(api.leaveOut(range))
        assertEquals(
            "POST /voice/quiet-ranges application/json; charset=utf-8 Bearer made-up-token-0001 " +
                """{"id":"${range.id}","source":"dictation","startedAt":"${range.startedAt}","endedAt":"${range.endedAt}"}""", asked.single(),
        )
        for (status in listOf(401, 408, 429, 500, 503)) {
            says = status to ""
            assertFalse("$status", api.leaveOut(range))
        }
        says = 400 to ""
        assertTrue("never taken, it must not hold the pendant's pages for good", api.leaveOut(range))
        computer.stop(0)
        assertFalse(api.leaveOut(range))
    }

    @Test fun `the phone's language, as its recognizer has it`() {
        fun pick(his: String, here: List<String>, known: List<String> = emptyList()) = DictationLanguage.pick(Locale.forLanguageTag(his), here, known)
        fun why(his: String, here: List<String>, known: List<String>) = assertThrows(PhoneSpeechError::class.java) { pick(his, here, known) }.why
        assertEquals("fr-FR", pick("fr-FR", listOf("en-US", "fr-CA", "fr-FR")))
        assertEquals("another country's", "fr-CA", pick("fr-FR", listOf("en-US", "fr-CA")))
        assertEquals("the country, whatever else is said", "en-GB", pick("en-GB-u-mu-celsius", listOf("en-US", "en-GB")))
        assertEquals("a recognizer that lists none is tried", "it-IT", pick("it-IT", emptyList()))
        assertEquals(PhoneSpeechError.Why.LanguageMissing, why("it-IT", listOf("en-US"), listOf("en-US", "it-IT")))
        assertEquals(PhoneSpeechError.Why.NoLanguage, why("th-TH", listOf("en-US"), listOf("it-IT")))
    }

    @Test fun `pieces are as sure as they are long`() {
        assertEquals(Heard("Book it now", null), Heard.of(listOf(Heard("Book it"), Heard("now"))))
        val both = Heard.of(listOf(Heard("abcdefgh", 0.9f), Heard("no", 0.4f)))
        assertEquals("abcdefgh no", both.text)
        assertEquals(0.8f, both.confidence!!, 0.001f)
        assertEquals(Heard(""), Heard.of(emptyList()))
    }

    @Test fun `the time he has left`() {
        assertEquals(listOf("10:00", "9:58", "0:07", "0:00"), listOf(600_000L, 597_400L, 7_000L, 0L).map(::wordsOf))
    }
}
