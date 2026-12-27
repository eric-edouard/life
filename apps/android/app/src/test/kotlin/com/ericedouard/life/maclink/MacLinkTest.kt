package com.ericedouard.life.maclink

import com.ericedouard.life.FakePreferences
import com.ericedouard.life.LifePairing
import com.ericedouard.life.PairLink
import com.ericedouard.life.Pairing
import com.ericedouard.life.connector.FakeLife
import com.ericedouard.life.connector.LifeCredentials
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.connector.LifeOAuth
import com.ericedouard.life.connector.MCPClient
import com.ericedouard.life.maclink.MadeUpComputer.Companion.request
import com.ericedouard.life.maclink.MadeUpComputer.Companion.say
import com.ericedouard.life.pendant.LimitlessClock
import com.ericedouard.life.pendant.Outbox
import com.ericedouard.life.pendant.PendantStore
import com.ericedouard.life.pendant.Presses
import com.ericedouard.life.pendant.Uploader
import com.ericedouard.life.pendant.record
import computer.iroh.Endpoint
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import okhttp3.MediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.RequestBody.Companion.toRequestBody
import okio.BufferedSink
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.rules.Timeout
import java.io.IOException
import java.net.SocketTimeoutException
import java.net.URI
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import kotlin.concurrent.thread

/** The link over real iroh, both ends in this process. What only a phone proves: docs/plans/2026-12-23-android-parity/mac-link-proof.md. */
class MacLinkTest {
    @get:Rule val folder = TemporaryFolder()
    @get:Rule val limit: Timeout = Timeout.seconds(60)

    private val life = FakeLife()
    private val computer = MadeUpComputer(URI(life.origin).port)
    private var clock = 0L
    private val phone = computer.phone { clock }
    private val client: OkHttpClient get() = phone.client(computer.address)

    @After fun stop() {
        computer.close()
        life.close()
    }

    private fun prove(code: String = MadeUpComputer.CODE) = runBlocking { phone.prove(code, MadeUpComputer.SECRET, computer.address) }
    private fun link() = LifePairing(life.origin, MadeUpComputer.CODE, MadeUpComputer.SECRET, computer.address)
    private fun paired(): LifeCredentials = prove().let { LifeOAuth(phone::client).pair(link()) }
    private fun failure(block: suspend () -> Unit) = runBlocking { runCatching { block() }.exceptionOrNull() }
    private fun get(path: String = "/") = Request.Builder().url("http://127.0.0.1:46200$path").build()
    private fun post(body: RequestBody) = Request.Builder().url("http://127.0.0.1:46200/").post(body).build()

    /** A paired phone and a computer that answers each stream by `script`. */
    private fun scripted(script: suspend (computer.iroh.BiStream) -> Unit) {
        assertTrue(prove())
        computer.answer = script
    }

    @Test fun pairsSignsInAsksAndUploadsOverTheLink() = runBlocking {
        val credentials = paired()
        val id = MacLink.idOf(ByteArray(32) { 7 })
        assertEquals(listOf(listOf(MadeUpComputer.CODE, MadeUpComputer.SECRET, id)), computer.proofs)
        assertEquals(listOf(id), computer.paired)
        assertEquals(MadeUpComputer.SECRET, life.approval["phoneProof"])

        val lines = mutableListOf<String>()
        val mcp = MCPClient(FakeLife.Memory(credentials), phone::client)
        assertEquals("""{"ok":true}""", mcp.call(credentials.pairingId, "ask_life", answerKey = "tap-1") { lines += it })
        assertEquals(listOf("""{"kind":"thinking"}"""), lines)
        // Every request of the pairing shared one connection, each on its own stream.
        assertEquals(1, computer.connections.size)

        val outbox = Outbox(folder.root)
        val voice = Pairing("${life.origin}/voice", "device-token", computer.address)
        outbox.append(Uploader.SHARED_SOURCE, (0L until 1200).map { it to record(it.toInt()) })
        outbox.close()
        computer.answer = { stream ->
            val first = stream.request().decodeToString().substringAfter("/pages/").substringBefore(" ").toLong()
            val body = """{"highestPage":${first + 499},"labeledUntil":null}"""
            stream.say("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: ${body.length}\r\n\r\n$body")
            stream.send().finish()
        }
        assertTrue(Uploader(voice, outbox, folder.newFolder(), client, LimitlessClock(PendantStore(FakePreferences())), Presses(FakePreferences())) { error("Unexpected reband") }.upload())
        assertEquals(0L, outbox.count)
    }

    @Test fun aRefusedProofPairsNothing() {
        assertFalse(prove("ZZZ999"))
        assertThrows(MacLinkNotPaired::class.java) { client.newCall(get()).execute() }
        assertTrue(computer.streams.isEmpty())
    }

    @Test fun aLinkWithNoSecretOfTheQrIsNotProved() = runBlocking {
        assertFalse(phone.takesThisPhone(PairLink(link().copy(phoneProof = null), null)))
        assertTrue(phone.takesThisPhone(PairLink(LifePairing("https://life.example", "ABC234"), null)))
        assertTrue(computer.proofs.isEmpty())
    }

    /** B44, and the plan's rule: not paired is never a 401, so no token is spent and no refresh ends the pairing. */
    @Test fun aComputerThatForgotThisPhoneSaysSoAndThePairingStays() {
        val credentials = paired()
        computer.paired.clear()
        phone.networkChanged()
        for (held in listOf(credentials, credentials.copy(tokens = credentials.tokens.copy(expiresAt = 0)))) {
            val store = FakeLife.Memory(held)
            val mcp = MCPClient(store, phone::client)
            assertEquals(LifeError.UnknownPhone, failure { mcp.call(held.pairingId, "answer_request_for_owner", answerKey = "tap-1") })
            assertEquals(held, store.held)
        }
        assertEquals(0, life.refreshes)
        assertTrue(life.bodies.isEmpty())
    }

    @Test fun aPhoneWhoseSecretCannotBeReadDialsNobody() {
        val locked = computer.phone(secret = null)
        assertThrows(MacLinkKeyUnusable::class.java) { locked.client(computer.address).newCall(get()).execute() }
        assertTrue(computer.connections.isEmpty())
        val held = FakeLife.Memory(paired())
        val mcp = MCPClient(held, locked::client)
        assertEquals(LifeError.KeyUnusable, failure { mcp.call(held.held!!.pairingId, "answer_request_for_owner", answerKey = "tap-1") })
    }

    /** A key that fails for good is replaced as he pairs, before anything is dialed. */
    @Test fun pairingAgainReplacesABrokenKey() {
        var secret: ByteArray? = null
        val broken = computer.phone(secret = { secret }, renew = { secret = ByteArray(32) { 9 } })
        assertThrows(MacLinkKeyUnusable::class.java) { broken.client(computer.address).newCall(get()).execute() }
        assertTrue(runBlocking { broken.prove(MadeUpComputer.CODE, MadeUpComputer.SECRET, computer.address) })
        assertEquals(listOf(MacLink.idOf(ByteArray(32) { 9 })), computer.paired)
    }

    @Test fun theFirstNetworkAfterStartingOfflineIsANewOne() {
        var changes = 0
        val offline = DefaultNetwork<String>(null) { changes++ }
        offline.available("wifi")
        assertEquals(1, changes)
        offline.available("wifi")
        assertEquals(1, changes)
        offline.available("mobile")
        assertEquals(2, changes)
        DefaultNetwork("wifi") { changes++ }.available("wifi")
        assertEquals("the network it started on is no new one", 2, changes)
    }

    @Test fun anAnswerArrivesPieceByPiece() {
        val heard = CompletableDeferred<Unit>()
        scripted { stream ->
            stream.request()
            stream.say("HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\n\r\ndata: one\n")
            heard.await()
            stream.say("data: two\n")
            stream.send().finish()
        }
        client.newCall(get()).execute().use {
            assertEquals("data: one", it.body.source().readUtf8Line())
            heard.complete(Unit)
            assertEquals("data: two", it.body.source().readUtf8Line())
            assertNull(it.body.source().readUtf8Line())
        }
    }

    @Test fun theRequestIsHttp10WithItsPathHostAndHeaders() {
        val seen = CompletableDeferred<String>()
        scripted { stream ->
            seen.complete(stream.request().decodeToString())
            stream.say("HTTP/1.1 204 No Content\r\n\r\n")
            stream.send().finish()
        }
        val request = post("{}".toRequestBody()).newBuilder().url("http://127.0.0.1:46200/a%20b?c=d").header("authorization", "Bearer t").build()
        assertEquals(204, client.newCall(request).execute().use { it.code })
        val sent = runBlocking { seen.await() }
        assertEquals("POST /a%20b?c=d HTTP/1.0\r\nHost: 127.0.0.1:46200\r\nConnection: close\r\nContent-Length: 2\r\nauthorization: Bearer t\r\n\r\n{}", sent)
    }

    @Test fun aLargeBodyArrivesWholeWithOrWithoutItsLength() {
        val bytes = ByteArray(3_000_000) { (it * 31).toByte() }
        for (length in listOf(bytes.size.toLong(), -1L)) {
            val seen = CompletableDeferred<ByteArray>()
            val answer: suspend (computer.iroh.BiStream) -> Unit = { stream ->
                seen.complete(stream.request())
                stream.say("HTTP/1.1 200 OK\r\n\r\n")
                stream.send().finish()
            }
            scripted(answer)
            val body = object : RequestBody() {
                override fun contentType(): MediaType? = null
                override fun contentLength() = length
                override fun writeTo(sink: BufferedSink) { sink.write(bytes) }
            }
            client.newCall(post(body)).execute().close()
            val sent = runBlocking { seen.await() }
            assertTrue("Content-Length: ${bytes.size}" in sent.copyOf(200).decodeToString())
            assertArrayEquals(bytes, sent.copyOfRange(sent.size - bytes.size, sent.size))
        }
    }

    /** The computer may refuse before the body is whole: its answer is read, never a lost connection. */
    @Test fun aRefusalMidUploadComesBackAsItself() {
        scripted { stream ->
            stream.recv().read(1000u)
            stream.say("HTTP/1.1 507 Insufficient Storage\r\nContent-Length: 4\r\n\r\nfull")
            stream.send().finish()
            stream.recv().stop(0u)
        }
        client.newCall(post(ByteArray(20_000_000).toRequestBody())).execute().use {
            assertEquals(507, it.code)
            assertEquals("full", it.body.string())
        }
    }

    @Test fun aSilentComputerEndsTheRequestAndTheNextOneDialsAgain() {
        scripted { awaitCancellation() }
        val quick = client.newBuilder().readTimeout(300, TimeUnit.MILLISECONDS).build()
        assertThrows(SocketTimeoutException::class.java) { quick.newCall(get()).execute() }
        scripted { stream ->
            stream.request()
            stream.say("HTTP/1.1 200 OK\r\n\r\nback")
            stream.send().finish()
        }
        assertEquals("back", quick.newCall(get()).execute().use { it.body.string() })
        assertEquals(2, computer.connections.size)
    }

    @Test fun aCancelEndsTheRequestAtOnceAndTellsTheComputer() {
        val told = CompletableDeferred<Unit>()
        scripted { stream ->
            stream.recv().read(1u)
            stream.say("HTTP/1.1 200 OK\r\n\r\nfirst")
            stream.send().stopped()
            told.complete(Unit)
        }
        val call = client.newBuilder().callTimeout(0, TimeUnit.SECONDS).readTimeout(0, TimeUnit.SECONDS).build().newCall(get())
        val response = call.execute()
        assertEquals("first", response.body.source().readUtf8(5))
        thread { Thread.sleep(200); call.cancel() }
        assertThrows(IOException::class.java) { response.body.source().readByte() }
        response.close()
        runBlocking { told.await() }
        // Before any answer too, long before the silence limit, and another request goes on over the same connection.
        val asked = CompletableDeferred<Unit>()
        val cancelled = CompletableDeferred<Unit>()
        computer.answer = { stream ->
            if ("/other" in stream.request().decodeToString()) {
                cancelled.await()
                stream.say("HTTP/1.1 200 OK\r\n\r\nwhole")
                stream.send().finish()
            } else {
                asked.complete(Unit)
                awaitCancellation()
            }
        }
        val heard = CompletableDeferred<String>()
        thread {
            runCatching { client.newCall(get("/other")).execute().use { it.body.string() } }
                .onSuccess { heard.complete(it) }.onFailure { heard.completeExceptionally(it) }
        }
        val early = client.newBuilder().callTimeout(0, TimeUnit.SECONDS).readTimeout(0, TimeUnit.SECONDS).build().newCall(get())
        thread { runBlocking { asked.await() }; early.cancel() }
        // No limit of its own: only the cancel can end it.
        assertThrows(IOException::class.java) { early.execute() }
        cancelled.complete(Unit)
        assertEquals("whole", runBlocking { withTimeout(5_000) { heard.await() } })
        assertEquals(1, computer.connections.size)
    }

    /** Every other call is answered while a poll waits, and leaving the page that held it costs them no new connection. */
    @Test fun aHeldPollIsInNobodysWay() = runBlocking {
        val credentials = paired()
        val asked = CompletableDeferred<Unit>()
        computer.answer = { stream ->
            if ("events/poll" in stream.request().decodeToString()) {
                asked.complete(Unit)
                awaitCancellation()
            }
            val result = """{"jsonrpc":"2.0","id":1,"result":{"content":[{"type":"text","text":"here"}]}}"""
            stream.say("HTTP/1.1 200 OK\r\ncontent-type: application/json\r\n\r\n$result")
            stream.send().finish()
        }
        val mcp = MCPClient(FakeLife.Memory(credentials), phone::client)
        val poll = launch { mcp.poll(credentials.pairingId, "chat.changed", cursor = "k1", waitMillis = 50_000) }
        withTimeout(5_000) { asked.await() }
        val connections = computer.connections.size
        assertEquals("here", withTimeout(5_000) { mcp.call(credentials.pairingId, "read_chat_list") })
        poll.cancelAndJoin()
        assertEquals("here", withTimeout(5_000) { mcp.call(credentials.pairingId, "read_chat_list") })
        assertEquals(connections, computer.connections.size)
    }

    /** His tap reached a computer that then says nothing: it may have run, so it is told apart from a drop, which repeats. */
    @Test fun aTapLeftInSilenceTimesOutAndLeavesOnce() {
        val credentials = paired()
        val requests = CopyOnWriteArrayList<String>()
        computer.answer = { stream ->
            requests += stream.request().decodeToString()
            awaitCancellation()
        }
        val mcp = MCPClient(FakeLife.Memory(credentials), phone::client, actionIdleMillis = 300)
        assertEquals(LifeError.TimedOut, failure { mcp.call(credentials.pairingId, "answer_request_for_owner", answerKey = "tap-1") {} })
        assertEquals(1, requests.size)
    }

    /** Bytes went out, then the stream broke: said once, never sent again by itself. */
    @Test fun aDroppedStreamIsNeverSentAgain() {
        val credentials = paired()
        val requests = CopyOnWriteArrayList<String>()
        val drops: List<suspend (computer.iroh.BiStream) -> Unit> = listOf(
            { it.send().reset(0u) },
            { it.say("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 500\r\n\r\n{"); it.send().finish() },
            { computer.connections.last().close(0, byteArrayOf()) },
        )
        for ((index, drop) in drops.withIndex()) {
            computer.answer = { stream ->
                requests += stream.request().decodeToString()
                drop(stream)
            }
            val mcp = MCPClient(FakeLife.Memory(credentials), phone::client)
            assertEquals(LifeError.StreamDropped, failure { mcp.call(credentials.pairingId, "answer_request_for_owner", answerKey = "tap-$index") })
            assertEquals(index + 1, requests.size)
        }
        // A stream the computer broke leaves the connection; a closed one is dialed again, unseen.
        assertEquals(1, computer.connections.size)
        computer.answer = { stream -> stream.request(); stream.say("HTTP/1.1 200 OK\r\n\r\nback"); stream.send().finish() }
        assertEquals("back", client.newCall(get()).execute().use { it.body.string() })
        assertEquals(2, computer.connections.size)
    }

    @Test fun aChunkedAnswerIsRefused() {
        scripted { stream ->
            stream.request()
            stream.say("HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n2\r\nok\r\n0\r\n\r\n")
            stream.send().finish()
        }
        assertThrows(IOException::class.java) { client.newCall(get()).execute() }
    }

    /** A bind that hangs past its limit is never kept: the next try binds afresh and pairs, and a late endpoint closes. */
    @Test fun aHungBindDoesNotBlockTheNextTry() = runBlocking {
        val gate = CompletableDeferred<Unit>()
        val first = CompletableDeferred<Endpoint>()
        val attempts = AtomicInteger(0)
        val logs = CopyOnWriteArrayList<String>()
        val retrying = computer.phone(
            secret = { ByteArray(32) { 7 } },
            log = { logs += it },
            bindMillis = 200L,
            bindEndpoint = { builder ->
                if (attempts.incrementAndGet() == 1) {
                    gate.await()
                    builder.bind().also { first.complete(it) }
                } else {
                    builder.bind()
                }
            },
        )
        try {
            assertTrue(runCatching { retrying.prove(MadeUpComputer.CODE, MadeUpComputer.SECRET, computer.address) }.exceptionOrNull() is MacLinkUnreachable)
            assertEquals(1, attempts.get())
            assertTrue(logs.any { it.startsWith("not bound in ") })
            // Attempt 2 runs while attempt 1 is still hung on `gate`, with no network change and no idle wait.
            assertTrue(retrying.prove(MadeUpComputer.CODE, MadeUpComputer.SECRET, computer.address))
            assertEquals(2, attempts.get())
            assertEquals(2, logs.count { it == "binding" })
            assertEquals(listOf(MacLink.idOf(ByteArray(32) { 7 })), computer.paired)
            gate.complete(Unit)
            val late = withTimeout(5_000) { first.await() }
            withTimeout(5_000) { while (!late.isClosed()) delay(20) }
        } finally {
            gate.complete(Unit)
            retrying.networkChanged()
        }
    }

    /** After another network, or a long idle (a sleep), the next request starts from a new endpoint. */
    @Test fun aNewNetworkOrALongIdleDialsAnew() {
        scripted { stream -> stream.request(); stream.say("HTTP/1.1 200 OK\r\n\r\nok"); stream.send().finish() }
        fun ask() = assertEquals("ok", client.newCall(get()).execute().use { it.body.string() })
        ask()
        ask()
        assertEquals(1, computer.connections.size)
        phone.networkChanged()
        ask()
        assertEquals(2, computer.connections.size)
        clock += MacLink.IDLE_MILLIS
        ask()
        assertEquals(3, computer.connections.size)
    }

    /** A stale Mac link that closes before headers redials once for idempotent reads, polls, and plain GETs. */
    @Test fun droppedConnectionRedialsOnceForIdempotentReads() = runBlocking {
        val credentials = paired()
        val mcp = MCPClient(FakeLife.Memory(credentials), phone::client)
        assertEquals(1, computer.connections.size)

        // read_chat_list: first stream's connection closes before headers -> redials once and succeeds.
        run {
            val dropped = AtomicInteger()
            computer.answer = { stream ->
                stream.request()
                if (dropped.incrementAndGet() == 1) {
                    computer.connections.last().close(0, byteArrayOf())
                } else {
                    val result = """{"jsonrpc":"2.0","id":1,"result":{"content":[{"type":"text","text":"ok-chat"}]}}"""
                    stream.say("HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: ${result.length}\r\n\r\n$result")
                    stream.send().finish()
                }
            }
            assertEquals("ok-chat", mcp.call(credentials.pairingId, "read_chat_list"))
            assertEquals(2, dropped.get())
            assertEquals(2, computer.connections.size)
        }

        // events/poll: redials once and succeeds.
        run {
            val dropped = AtomicInteger()
            computer.answer = { stream ->
                stream.request()
                if (dropped.incrementAndGet() == 1) {
                    computer.connections.last().close(0, byteArrayOf())
                } else {
                    val result = """{"jsonrpc":"2.0","id":1,"result":{"cursor":"k2","events":[]}}"""
                    stream.say("HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: ${result.length}\r\n\r\n$result")
                    stream.send().finish()
                }
            }
            assertTrue("k2" in mcp.poll(credentials.pairingId, "chat.changed", cursor = "k1", waitMillis = 5_000))
            assertEquals(2, dropped.get())
            assertEquals(3, computer.connections.size)
        }

        // GET /host-update (plain exchange): redials once and succeeds.
        run {
            val dropped = AtomicInteger()
            computer.answer = { stream ->
                stream.request()
                if (dropped.incrementAndGet() == 1) {
                    computer.connections.last().close(0, byteArrayOf())
                } else {
                    stream.say("HTTP/1.1 204 No Content\r\n\r\n")
                    stream.send().finish()
                }
            }
            assertEquals(204, mcp.exchange(credentials.pairingId, "/host-update").code)
            assertEquals(2, dropped.get())
            assertEquals(4, computer.connections.size)
        }
    }

    /** Pre-header EOF on a connection closed as "not paired" reports UnknownPhone with zero retry. */
    @Test fun preHeaderNotPairedEofNeverRetries() {
        val credentials = paired()
        val requests = AtomicInteger()
        computer.answer = { stream ->
            requests.incrementAndGet()
            stream.request()
            computer.connections.last().close(401, "not paired".toByteArray())
            stream.send().finish()
        }
        val mcp = MCPClient(FakeLife.Memory(credentials), phone::client)
        assertEquals(LifeError.UnknownPhone, failure { mcp.call(credentials.pairingId, "read_chat_list") })
        assertEquals(1, requests.get())
        assertEquals(1, computer.connections.size)
    }

    /** Mutations, unknown tools, inference tools, independent exclusions, and POST exchange never retry on drop. */
    @Test fun droppedConnectionNeverRetriesWritesOrExcludedCalls() {
        val credentials = paired()
        val mcp = MCPClient(FakeLife.Memory(credentials), phone::client)
        val nonRetryTools = listOf(
            "answer_request_for_owner", "act_in_chat", "ask_life", "change_setting",
            "read_hey_life_request_end", "read_custom_action", "search_custom_action",
        )
        for (tool in nonRetryTools) {
            val requests = AtomicInteger()
            computer.answer = { stream ->
                requests.incrementAndGet()
                stream.request()
                computer.connections.last().close(0, byteArrayOf())
            }
            assertEquals(tool, LifeError.Unreachable, failure { mcp.call(credentials.pairingId, tool) })
            assertEquals(tool, 1, requests.get())
        }

        // Independent exclusions on an allowlisted tool: isChange, answerKey, onProgress.
        run {
            val requests = AtomicInteger()
            computer.answer = { stream ->
                requests.incrementAndGet()
                stream.request()
                computer.connections.last().close(0, byteArrayOf())
            }
            assertEquals(LifeError.StreamDropped, failure { mcp.call(credentials.pairingId, "read_chat_list", isChange = true) })
            assertEquals(1, requests.get())
        }
        run {
            val requests = AtomicInteger()
            computer.answer = { stream ->
                requests.incrementAndGet()
                stream.request()
                computer.connections.last().close(0, byteArrayOf())
            }
            assertEquals(LifeError.StreamDropped, failure { mcp.call(credentials.pairingId, "read_chat_list", answerKey = "k1") })
            assertEquals(1, requests.get())
        }
        // Independent !isTap guard: answerKey alone must prohibit retry even when isChange is explicitly false.
        run {
            val requests = AtomicInteger()
            computer.answer = { stream ->
                requests.incrementAndGet()
                stream.request()
                computer.connections.last().close(0, byteArrayOf())
            }
            assertEquals(LifeError.Unreachable, failure { mcp.call(credentials.pairingId, "read_chat_list", answerKey = "k1", isChange = false) })
            assertEquals(1, requests.get())
        }
        run {
            val requests = AtomicInteger()
            computer.answer = { stream ->
                requests.incrementAndGet()
                stream.request()
                computer.connections.last().close(0, byteArrayOf())
            }
            assertEquals(LifeError.Unreachable, failure { mcp.call(credentials.pairingId, "read_chat_list") {} })
            assertEquals(1, requests.get())
        }

        // POST plain exchange never retries.
        run {
            val requests = AtomicInteger()
            computer.answer = { stream ->
                requests.incrementAndGet()
                stream.request()
                computer.connections.last().close(0, byteArrayOf())
            }
            assertEquals(LifeError.Unreachable, failure { mcp.exchange(credentials.pairingId, "/host-update", body = "{}") })
            assertEquals(1, requests.get())
        }
    }
}

class MacLinkSecretTest {
    private var kept: String? = null

    /** A seal that opens only what it closed; `isBusy`: the Keystore cannot tell now. */
    private class Flip(var isBusy: Boolean = false, var isBroken: Boolean = false) : Seal {
        override fun drop() { isBroken = false }
        override fun doesAnotherWork() = !isBusy
        override fun close(open: ByteArray): ByteArray {
            check(!isBusy)
            check(!isBroken)
            return byteArrayOf(1) + open
        }
        override fun open(sealed: ByteArray): ByteArray {
            check(!isBusy)
            check(!isBroken)
            if (sealed.firstOrNull() != 1.toByte()) throw Seal.Unopenable()
            return sealed.drop(1).toByteArray()
        }
    }

    private fun read(seal: Seal, keep: (String) -> Boolean = { kept = it; true }) = MacLinkSecret(seal, { kept }, keep).read()

    @Test fun isMadeOnceAndReplacedOnlyWhenNothingOpensIt() {
        val made = read(Flip())!!
        assertEquals(32, made.size)
        assertArrayEquals(made, read(Flip()))
        // Not readable now: no secret, and the one kept stays.
        val before = kept
        assertNull(read(Flip(isBusy = true)))
        assertEquals(before, kept)
        // Nor does pairing drop a key whose failure may pass, or one that fails for good before he pairs.
        val busy = Flip(isBusy = true)
        MacLinkSecret(busy, { kept }, { kept = it; true }).renewIfBroken()
        assertNull(read(Flip(isBroken = true)))
        assertEquals(before, kept)
        // No key opens it any more: a new one, kept.
        kept = "AAAA"
        assertArrayEquals(read(Flip()), read(Flip()))
        // One that could not be kept is not used: the next launch would be another phone.
        kept = null
        assertNull(read(Flip()) { false })
    }

    @Test fun aBrokenKeyIsReplacedOnlyAsHePairs() {
        val seal = Flip()
        val made = read(seal)!!
        seal.isBroken = true
        val secret = MacLinkSecret(seal, { kept }, { kept = it; true })
        assertNull(secret.read())
        secret.renewIfBroken()
        // What the dropped key sealed no longer opens.
        kept = "AAAA"
        val fresh = secret.read()!!
        assertFalse(made.contentEquals(fresh))
        assertArrayEquals(fresh, read(seal))
    }

    /** A phone short of memory gives a good key the error of a dead one: it passes, and the key stays. */
    @Test fun aFailureThatPassesDropsNoKey() {
        class Passing(var failures: Int, val another: Boolean) : Seal {
            var isDropped = false
            override fun close(open: ByteArray) = open.also { check(failures-- <= 0) }
            override fun open(sealed: ByteArray) = sealed
            override fun drop() { isDropped = true }
            override fun doesAnotherWork() = another
        }
        val wasShort = Passing(failures = 1, another = true)
        assertFalse(wasShort.renewIfBroken() || wasShort.isDropped)
        val isDown = Passing(failures = 9, another = false)
        assertFalse(isDown.renewIfBroken() || isDown.isDropped)
        val isDead = Passing(failures = 9, another = true)
        assertTrue(isDead.renewIfBroken() && isDead.isDropped)
    }
}
