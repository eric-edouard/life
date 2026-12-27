package com.ericedouard.life.maclink

import com.ericedouard.life.MacLinkAddress
import computer.iroh.IrohException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import okhttp3.Call
import okhttp3.EventListener
import okhttp3.Headers
import okhttp3.Interceptor
import okhttp3.MediaType.Companion.toMediaTypeOrNull
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.ResponseBody.Companion.asResponseBody
import okio.Buffer
import okio.Sink
import okio.Source
import okio.Timeout
import okio.buffer
import java.io.IOException
import java.io.InterruptedIOException
import java.net.ProtocolException
import java.net.SocketTimeoutException
import java.util.concurrent.atomic.AtomicBoolean

/** The tag of a request whose answer the computer may hold a while (a poll): given up as it waits, it says nothing of the
 * connection, which the other requests go on using. */
internal object HeldAnswer

/**
 * One request over the Mac link, on a stream of its own (the wire in docs/architecture.md, "Mac link"): HTTP/1.0 with
 * `Connection: close`, its answer read to the end of the stream. It never goes on to OkHttp's own network, and it is
 * written once: whatever fails after its first byte is the caller's to judge. The client's read and write timeouts are
 * how long the link may move nothing; `Call.cancel` ends it at once and tells the computer.
 */
internal class MacLinkInterceptor(private val link: MacLink, private val address: MacLinkAddress) : Interceptor {
    override fun intercept(chain: Interceptor.Chain): Response {
        val request = chain.request()
        val exchange = MacLinkStream(link, address, chain.call(), chain.readTimeoutMillis().toLong(), chain.writeTimeoutMillis().toLong(), isHeld = request.tag(HeldAnswer::class.java) != null)
        try {
            exchange.open()
            // OkHttp's own word for it: from here the computer may have the request.
            chain.eventListener.requestHeadersStart(chain.call())
            send(request, exchange)
            return answer(request, exchange)
        } catch (e: Throwable) {
            exchange.close()
            throw e
        }
    }

    private fun send(request: Request, exchange: MacLinkStream) {
        val body = request.body
        // A body that does not know its length is held whole: the head must say it.
        val held = if (body != null && body.contentLength() < 0) Buffer().also(body::writeTo) else null
        val length = held?.size ?: body?.contentLength() ?: 0
        try {
            exchange.write(headOf(request, length))
            if (held != null) {
                exchange.sink.write(held, length)
            } else if (body != null) {
                val sink = exchange.sink.buffer()
                body.writeTo(sink)
                sink.flush()
            }
            if (exchange.written != length) throw ProtocolException("A body of ${exchange.written} bytes, $length promised")
            exchange.finish()
        } catch (_: MacLinkStream.Unwritten) {
            // The computer took no more of it: it may have answered already (a 401, a full disk), else the read fails.
        }
    }

    private fun answer(request: Request, exchange: MacLinkStream): Response {
        val read = Buffer()
        var end: Long
        while (true) {
            end = read.indexOf(HEAD_END)
            if (end >= 0) break
            if (read.size > MAX_HEAD) throw ProtocolException("Not an HTTP answer")
            val piece = exchange.read()
            if (piece.isEmpty()) throw exchange.droppedBeforeAnswer()
            read.write(piece)
        }
        val lines = read.readUtf8(end).split("\r\n")
        read.skip(HEAD_END.size.toLong())
        val code = lines.first().split(" ").getOrNull(1)?.toIntOrNull() ?: throw ProtocolException("Not an HTTP answer")
        val headers = Headers.Builder().apply {
            lines.drop(1).filter { ':' in it }.forEach { addUnsafeNonAscii(it.substringBefore(':').trim(), it.substringAfter(':').trim()) }
        }.build()
        // Never sent to an HTTP/1.0 request: its chunk sizes would be read as the body.
        if (headers["transfer-encoding"] != null) throw ProtocolException("A chunked answer over the Mac link")
        exchange.isAnswered = true
        val length = headers["content-length"]?.toLongOrNull() ?: -1
        return Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(code)
            .message(lines.first().split(" ", limit = 3).getOrElse(2) { "" }).headers(headers)
            .body(Answer(exchange, read, length).buffer().asResponseBody(headers["content-type"]?.toMediaTypeOrNull(), length))
            .build()
    }

    /** The answer's body as it comes; one that ends short of its length is a dropped connection. */
    private class Answer(private val exchange: MacLinkStream, private val rest: Buffer, private val length: Long) : Source {
        private var given = 0L
        private var isEnded = false

        override fun read(sink: Buffer, byteCount: Long): Long {
            if (rest.exhausted() && !isEnded) {
                val piece = exchange.read()
                if (piece.isEmpty()) isEnded = true else rest.write(piece)
            }
            if (rest.exhausted()) {
                exchange.close(isWhole = true)
                if (length > given) throw ProtocolException("The connection dropped: $given bytes of $length")
                return -1
            }
            return rest.read(sink, byteCount).also { given += it }
        }

        override fun timeout() = Timeout.NONE
        override fun close() = exchange.close()
    }

    private fun headOf(request: Request, length: Long): ByteArray {
        val url = request.url
        val path = url.encodedPath + url.encodedQuery?.let { "?$it" }.orEmpty()
        val port = if (url.port == okhttp3.HttpUrl.defaultPort(url.scheme)) "" else ":${url.port}"
        val host = if (':' in url.host) "[${url.host}]" else url.host
        val lines = mutableListOf("${request.method} $path HTTP/1.0", "Host: $host$port", "Connection: close")
        if (request.body != null) lines += "Content-Length: $length"
        val type = request.body?.contentType()
        if (type != null) lines += "Content-Type: $type"
        for ((name, value) in request.headers) {
            val isOurs = name.lowercase() in OURS || (type != null && name.equals("content-type", ignoreCase = true))
            if (!isOurs) lines += "$name: $value"
        }
        return (lines.joinToString("\r\n") + "\r\n\r\n").toByteArray()
    }

    private companion object {
        val HEAD_END = okio.ByteString.of(13, 10, 13, 10)
        val OURS = setOf("host", "connection", "content-length")
        const val MAX_HEAD = 64 * 1024
    }
}

/** One stream as OkHttp's blocking calls use it: every wait ends on the call's cancel, on the thread's interrupt, and
 * once the link moved nothing for its limit (0: no limit). */
internal class MacLinkStream(
    private val link: MacLink,
    private val address: MacLinkAddress,
    call: Call,
    private val readLimit: Long,
    private val writeLimit: Long,
    private val isHeld: Boolean = false,
) {
    /** A write the computer did not take. */
    class Unwritten(cause: Throwable) : IOException(cause)

    private val job = SupervisorJob()
    private val isClosed = AtomicBoolean()
    private var opened: MacLink.Opened? = null
    var isAnswered = false

    /** The body's bytes written so far. */
    var written = 0L
        private set

    init {
        call.addEventListener(object : EventListener() {
            override fun canceled(call: Call) = job.cancel()
        })
        if (call.isCanceled()) job.cancel()
        link.begin()
    }

    fun open() {
        opened = blocking(0) { link.open(address) }
    }

    fun write(bytes: ByteArray) = writing { stream().send().writeAll(bytes) }
    fun finish() = writing { stream().send().finish() }
    fun read(): ByteArray = blocking(readLimit) { stream().recv().read(CHUNK.toUInt()) }

    /** The request's body, in pieces, never held whole. */
    val sink = object : Sink {
        override fun write(source: Buffer, byteCount: Long) {
            var left = byteCount
            while (left > 0) {
                val piece = source.readByteArray(minOf(left, CHUNK))
                write(piece)
                left -= piece.size
                written += piece.size
            }
        }

        override fun flush() {}
        override fun timeout() = Timeout.NONE
        override fun close() {}
    }

    /** The exchange is over; before its answer was whole, the computer is told, so it drops its part now. */
    fun close(isWhole: Boolean = false) {
        if (!isClosed.compareAndSet(false, true)) return
        val stream = opened?.stream
        if (isAnswered) {
            val path = opened?.connection?.paths()?.firstOrNull { it.isSelected }
            link.log("answered over ${if (path?.isIp == true) "direct" else "relay"}")
        }
        if (!isWhole && stream != null) {
            link.scope.launch {
                runCatching { stream.send().reset(0u) }
                runCatching { stream.recv().stop(0u) }
            }
        }
        link.end()
    }

    fun droppedBeforeAnswer(): IOException {
        val connection = opened?.connection
        if (connection != null && MacLink.isNotPaired(connection, null)) {
            link.log("not paired")
            letGo()
            return MacLinkNotPaired()
        }
        if (connection?.closeReason() != null) letGo()
        return MacLinkDropped("The connection dropped before an answer")
    }

    private fun stream() = opened!!.stream

    private fun writing(work: suspend () -> Unit) = blocking(writeLimit) {
        try {
            work()
        } catch (e: IrohException) {
            throw Unwritten(e)
        }
    }

    private fun <T> blocking(limit: Long, work: suspend () -> T): T {
        try {
            return runBlocking(job) { if (limit == 0L) work() else withTimeout(limit) { work() } }
        } catch (e: TimeoutCancellationException) {
            // Stalled: the next request dials again instead of waiting on a dead connection.
            link.log("timed out")
            letGo()
            throw SocketTimeoutException("Your computer did not answer in time.").apply { initCause(e) }
        } catch (e: CancellationException) {
            if (!isAnswered && !isHeld) letGo()
            throw IOException("Canceled", e)
        } catch (e: InterruptedException) {
            if (!isAnswered && !isHeld) letGo()
            throw InterruptedIOException("Canceled").apply { initCause(e) }
        } catch (e: IrohException) {
            val connection = opened?.connection
            if (connection != null && MacLink.isNotPaired(connection, e)) {
                link.log("not paired")
                letGo()
                throw MacLinkNotPaired()
            }
            // One stream the computer reset says nothing of the connection; a closed one is dialed again.
            if (connection?.closeReason() != null) letGo()
            throw MacLinkDropped("The connection dropped.", e)
        }
    }

    private fun letGo() {
        opened?.let { link.letGo(address, it.dial) }
    }

    private companion object {
        const val CHUNK = 64L * 1024
    }
}
