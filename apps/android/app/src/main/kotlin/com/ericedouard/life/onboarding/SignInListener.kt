package com.ericedouard.life.onboarding

import java.io.Closeable
import java.io.IOException
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

/**
 * Loopback listener for an OAuth sign-in redirect (`SignInListener.swift`): binds only on `127.0.0.1` (and `::1` for
 * `localhost`), accepts a single matching GET on the expected port/path/state, answers 200 OK once, then closes.
 * Never logs, persists, or leaks the redirect URL or one-time code in errors.
 */
class SignInListener(private val page: SignInPage) : Closeable {
    sealed class Failure : Exception() {
        data object PortTaken : Failure()
        data object Closed : Failure()
    }

    private val sockets = mutableListOf<ServerSocket>()
    private val clients = mutableSetOf<Socket>()
    private val taken = AtomicBoolean(false)
    private val closed = AtomicBoolean(false)
    private val result = CompletableDeferred<String>()
    private val pool = Executors.newCachedThreadPool { runnable ->
        Thread(runnable, "life-sign-in-listener").apply { isDaemon = true }
    }

    /** Binds the loopback socket(s); throws `Failure.PortTaken` if already held. */
    fun start() {
        check(!closed.get()) { "listener already closed" }
        try {
            val v4 = ServerSocket(page.port, 8, InetAddress.getByName("127.0.0.1"))
            synchronized(sockets) { sockets += v4 }
            pool.execute { acceptLoop(v4) }
            if (page.host == "localhost") {
                try {
                    val v6 = ServerSocket(page.port, 8, InetAddress.getByName("::1"))
                    synchronized(sockets) { sockets += v6 }
                    pool.execute { acceptLoop(v6) }
                } catch (e: java.net.BindException) {
                    throw e
                } catch (_: IOException) {
                    // Host has no IPv6 loopback enabled; IPv4 loopback above still catches redirects.
                }
            }
        } catch (_: IOException) {
            close()
            throw Failure.PortTaken
        }
    }

    /** Suspends until one matching redirect arrives, `close()` is called, or the coroutine is cancelled. */
    suspend fun callback(): String = suspendCancellableCoroutine { cont ->
        cont.invokeOnCancellation { close() }
        result.invokeOnCompletion { cause ->
            if (!cont.isActive) return@invokeOnCompletion
            if (cause != null) cont.resumeWithException(cause)
            else {
                val value = runCatching { result.getCompleted() }
                value.onSuccess { cont.resume(it) }.onFailure { cont.resumeWithException(it) }
            }
        }
    }

    override fun close() {
        if (!closed.compareAndSet(false, true)) return
        if (!taken.get()) result.completeExceptionally(Failure.Closed)
        stopListening()
        synchronized(clients) {
            clients.forEach { runCatching { it.close() } }
            clients.clear()
        }
        pool.shutdownNow()
    }

    private fun stopListening() {
        synchronized(sockets) {
            sockets.forEach { runCatching { it.close() } }
            sockets.clear()
        }
    }

    private fun acceptLoop(server: ServerSocket) {
        while (!closed.get() && !server.isClosed) {
            val socket = try {
                server.accept()
            } catch (_: IOException) {
                if (!taken.get()) result.completeExceptionally(Failure.Closed)
                return
            }
            synchronized(clients) { clients += socket }
            pool.execute { handle(socket) }
        }
    }

    private fun handle(socket: Socket) {
        try {
            socket.soTimeout = 5_000
            val head = readHead(socket) ?: return
            val line = head.substringBefore("\r\n").substringBefore("\n")
            val match = if (!taken.get()) page.callback(line) else null
            val accepted = match != null && taken.compareAndSet(false, true)
            val (status, words) = if (accepted) "200 OK" to "Done. Go back to Life." else "404 Not Found" to "Nothing here."
            val bytes = words.toByteArray(Charsets.UTF_8)
            val response = buildString {
                append("HTTP/1.1 $status\r\n")
                append("Content-Type: text/plain; charset=utf-8\r\n")
                append("Content-Length: ${bytes.size}\r\n")
                append("Cache-Control: no-store\r\n")
                append("Connection: close\r\n\r\n")
            }.toByteArray(Charsets.UTF_8) + bytes
            if (accepted) stopListening()
            runCatching {
                socket.getOutputStream().write(response)
                socket.getOutputStream().flush()
            }
            if (accepted) {
                result.complete(match)
                close()
            }
        } catch (_: IOException) {
            // Ignored: malformed or aborted loopback connection.
        } finally {
            synchronized(clients) { clients -= socket }
            runCatching { socket.close() }
        }
    }

    private fun readHead(socket: Socket): String? {
        val input = socket.getInputStream()
        val buffer = ByteArray(HEAD_BYTES)
        var count = 0
        while (count < HEAD_BYTES) {
            val read = input.read(buffer, count, HEAD_BYTES - count)
            if (read <= 0) return null
            count += read
            val current = String(buffer, 0, count, Charsets.UTF_8)
            if ("\r\n\r\n" in current) return current
        }
        return null
    }

    companion object {
        /** Largest HTTP request head read: Google's redirect carries its long `scope`. */
        private const val HEAD_BYTES = 16_384
    }
}
