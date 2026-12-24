package com.ericedouard.life.maclink

import com.ericedouard.life.MacLinkAddress
import computer.iroh.BiStream
import computer.iroh.Connection
import computer.iroh.Endpoint
import computer.iroh.EndpointBuilder
import computer.iroh.RelayMode
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import java.net.Socket
import java.util.concurrent.CopyOnWriteArrayList

/** A made-up computer's side of the Mac link in this process, as `mac-link.ts` behaves, over real iroh on the loopback
 * with no relay: nothing leaves the machine. Its streams go to `port`, or to `answer` when a test scripts them. */
class MadeUpComputer(private val port: Int = 0) : AutoCloseable {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val endpoint: Endpoint = runBlocking {
        EndpointBuilder().run {
            applyMinimal()
            relayMode(RelayMode.disabled())
            alpns(listOf("life/1".toByteArray(), "life/pair/1".toByteArray()))
            bindAddr("127.0.0.1:0")
            bind()
        }
    }
    val paired = CopyOnWriteArrayList<String>()
    val proofs = CopyOnWriteArrayList<List<String>>()

    /** The paired phones' connections, in order, and how many streams they opened. */
    val connections = CopyOnWriteArrayList<Connection>()
    val streams = CopyOnWriteArrayList<BiStream>()
    var answer: suspend (BiStream) -> Unit = { pipe(it) }

    val address = MacLinkAddress(endpoint.id().toString(), "https://relay.example./")

    /** The phone's link, dialing this computer directly. */
    fun phone(secret: ByteArray? = ByteArray(32) { 7 }, now: () -> Long = { System.nanoTime() / 1_000_000 }) = phone({ secret }, now = now)

    fun phone(
        secret: () -> ByteArray?, renew: () -> Unit = {}, now: () -> Long = { System.nanoTime() / 1_000_000 },
        log: (String) -> Unit = {}, bindMillis: Long = 10_000L, bindEndpoint: suspend (EndpointBuilder) -> Endpoint = { it.bind() },
    ) = MacLink(
        secret, renew, now = now, log = log, relay = { RelayMode.disabled() },
        direct = { endpoint.boundSockets().filter { it.startsWith("127.") } },
        bindMillis = bindMillis, bindEndpoint = bindEndpoint,
    )

    init {
        scope.launch {
            while (true) {
                val incoming = endpoint.acceptNext() ?: break
                launch { runCatching { carry(incoming.accept().connect()) } }
            }
        }
    }

    private suspend fun carry(connection: Connection) {
        val id = connection.remoteId().toString()
        if (connection.alpn().decodeToString() == "life/pair/1") {
            val stream = connection.acceptBi()
            val lines = stream.recv().readToEnd(512u).decodeToString().split("\n").also(proofs::add)
            val isTaken = lines.take(2) == listOf(CODE, SECRET)
            if (isTaken) paired += id
            stream.send().writeAll((if (isTaken) "ok" else "refused").toByteArray())
            stream.send().finish()
            connection.closed()
            return
        }
        if (id !in paired) return connection.close(401, "not paired".toByteArray())
        connections += connection
        while (true) {
            val stream = connection.acceptBi().also(streams::add)
            scope.launch { runCatching { answer(stream) } }
        }
    }

    private suspend fun pipe(stream: BiStream) = Socket("127.0.0.1", port).use { socket ->
        val up = scope.launch {
            while (true) {
                val piece = stream.recv().read(65536u)
                if (piece.isEmpty()) break
                socket.getOutputStream().write(piece)
            }
        }
        val buffer = ByteArray(65536)
        while (true) {
            val count = socket.getInputStream().read(buffer)
            if (count < 0) break
            stream.send().writeAll(buffer.copyOf(count))
        }
        stream.send().finish()
        up.cancel()
    }

    override fun close() {
        runBlocking { endpoint.shutdown() }
        scope.cancel()
    }

    companion object {
        const val CODE = "ABC234"
        val SECRET = "p".repeat(43)

        /** The request's head and body, read to the end the phone gave it. */
        suspend fun BiStream.request() = recv().readToEnd(16_000_000u)
        suspend fun BiStream.say(text: String) = send().writeAll(text.toByteArray())
    }
}
