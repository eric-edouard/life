package com.ericedouard.life.voice

import com.ericedouard.life.maclink.Pairing
import com.ericedouard.life.connector.FakeLife
import com.ericedouard.life.connector.FakeLife.Companion.answer
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.MCPClient
import com.sun.net.httpserver.HttpServer
import java.io.File
import java.net.InetSocketAddress
import java.util.Base64
import java.util.Collections
import java.util.concurrent.Executors
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.job
import kotlinx.coroutines.runBlocking
import com.ericedouard.life.signedVoice
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** His voice, end to end: the real calls against a made-up voice server and a made-up Life. */
class OwnerVoiceTest {
    private val life = FakeLife().apply { answer = { File("../../../fixtures/wire/life/$it.json").readText() } }
    private val credentials = life.pair()
    private val threads = Executors.newCachedThreadPool()
    private val computer = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)

    /** Each request, with what it sent. */
    private val asked: MutableList<String> = Collections.synchronizedList(mutableListOf())
    @Volatile private var exemplars = 2
    @Volatile private var isDown = false
    @Volatile private var refuses = false
    @Volatile private var status = 200

    init {
        computer.createContext("/voice/owner-voice") {
            val body = it.requestBody.readBytes().decodeToString()
            asked += "${it.requestMethod} ${it.requestURI} $body".trim()
            when {
                it.requestHeaders.getFirst("authorization") != "Bearer $TOKEN" -> it.answer(401)
                isDown -> it.answer(502)
                status != 200 -> it.answer(status)
                it.requestURI.path.endsWith("/candidates") -> it.answer(200, """{"candidates":[${clip(3, "Call me", " back ")},${clip(4)},${clip(5, "Bread")}]}""")
                it.requestURI.path.endsWith("/clip") -> it.answer(200, """{"wav":"${Base64.getEncoder().encodeToString(byteArrayOf(1, 2, 3))}"}""")
                refuses && it.requestURI.path.endsWith("/confirm") -> it.answer(200, """{"state":"refused","reason":"model_unavailable"}""")
                it.requestURI.path.endsWith("/confirm") -> {
                    exemplars++
                    it.answer(200, """{"state":"added","reason":null}""")
                }
                else -> it.answer(200, """{"state":"ready","exemplars":$exemplars}""")
            }
        }
        computer.executor = threads
        computer.start()
    }

    @After fun stop() {
        life.close()
        computer.stop(0)
        threads.shutdown()
    }

    private fun clip(turn: Int, vararg words: String) =
        """{"jobId":"$JOB","turnIndex":$turn,"start":1.5,"end":4,"day":"2026-12-20","words":[${words.joinToString(",") { """{"text":"$it","start":1.5,"end":2}""" }}]}"""

    private fun api(token: String = TOKEN) = OwnerVoiceAPI(Pairing("http://127.0.0.1:${computer.address.port}/voice/", token), signedVoice(token))

    private fun CoroutineScope.voice(server: OwnerVoiceAPI? = api()) =
        OwnerVoice({ server }, { LifeAPI(MCPClient(FakeLife.Memory(credentials)), credentials.pairingId) }, this)

    private suspend fun CoroutineScope.settled() = coroutineContext.job.children.forEach { it.join() }

    @Test fun aYesTeachesLifeHisVoiceAndANoOnlyPutsTheClipAway() = runBlocking<Unit> {
        val voice = voice()
        voice.readStatus()
        assertEquals("fewer than three clips", false, voice.status!!.isConfirmed)
        voice.readClips()
        assertEquals("one without words is never shown", listOf("Call me back", "Bread"), voice.clips!!.map { it.said })
        assertTrue(asked.last(), asked.last().endsWith("""{"turns":[{"jobId":"job-live-ref","turnIndex":3}]}"""))
        val sent = asked.size
        voice.answer(voice.clips!![1], isHim = false)
        settled()
        assertEquals("a no sends nothing", sent, asked.size)
        voice.answer(voice.clips!!.single(), isHim = true)
        settled()
        assertEquals("""POST /voice/owner-voice/confirm {"jobId":"$JOB","turnIndex":3,"start":1.5,"end":4.0}""", asked[sent])
        assertEquals(true, voice.status!!.isConfirmed)
        voice.readClips()
        assertEquals("neither is asked again", emptyList<VoiceClip>(), voice.clips)
    }

    @Test fun aYesThatDidNotArriveKeepsItsClip() = runBlocking<Unit> {
        val voice = voice()
        voice.readClips()
        isDown = true
        voice.answer(voice.clips!![0], isHim = true)
        settled()
        assertEquals(2, voice.clips!!.size)
        assertNotNull(voice.problem)
        assertNull(voice.confirming)
        // What can't be read is not known, and no clips read are not "none".
        voice.readStatus()
        assertNull(voice.status)
    }

    @Test fun aYesHisComputerCouldNotLearnFromKeepsItsClipAndSaysSo() = runBlocking<Unit> {
        val voice = voice()
        voice.readClips()
        refuses = true
        voice.answer(voice.clips!![0], isHim = true)
        settled()
        assertEquals(2, voice.clips!!.size)
        assertTrue(voice.problem!!.contains("couldn’t learn"))
        voice.answer(voice.clips!![0], isHim = false)
        assertEquals("a no still puts it away", 1, voice.clips!!.size)
        assertNull(voice.problem)
    }

    /** Only a missing route proves his computer older, and only a state this app doesn't know proves this app older. */
    @Test fun onlyAProvenOlderSideNeedsAnUpdate() = runBlocking<Unit> {
        val voice = voice()
        for ((answered, isOlder) in listOf(404 to true, 403 to false, 500 to false, 200 to false)) {
            status = answered
            voice.readStatus()
            assertEquals("$answered", if (isOlder) "Update Life on your computer to set up your voice." else null, voice.needsUpdate)
        }
        voice.updateStatus(OwnerVoiceStatus(state = OwnerVoiceStatus.State.Unknown))
        assertEquals("Update Life on this phone to set up your voice.", voice.needsUpdate)
        voice.updateStatus(OwnerVoiceStatus(state = OwnerVoiceStatus.State.Busy))
        assertNull(voice.needsUpdate)
    }

    @Test fun clipsThatCannotBeReadAreNeverSaidToBeNone() = runBlocking<Unit> {
        for (server in listOf(null, api(token = "another"))) {
            val voice = voice(server)
            voice.readClips()
            assertNull(voice.clips)
            assertNotNull(voice.problem)
        }
    }

    @Test fun anAnswerFromBeforeAnotherPairingSaysNothing() = runBlocking<Unit> {
        val voice = voice()
        voice.readClips()
        voice.answer(voice.clips!![0], isHim = true)
        voice.forget()
        settled()
        assertTrue(voice.clips == null && voice.status == null && voice.confirming == null)
    }

    @Test fun aClipIsHeardAsItsComputerCutIt() = runBlocking<Unit> {
        assertArrayEquals(byteArrayOf(1, 2, 3), api().sound(VoiceClip(JOB, 3, 1.5, 4.0)))
        assertEquals("GET /voice/owner-voice/clip?jobId=$JOB&turnIndex=3", asked.last())
    }

    private companion object {
        const val JOB = "00000000-0000-4000-8000-000000000042"
        const val TOKEN = "made-up-token"
    }
}
