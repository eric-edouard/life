package com.ericedouard.life.maclink

import computer.iroh.BiStream
import computer.iroh.Connection
import computer.iroh.Endpoint
import computer.iroh.EndpointAddr
import computer.iroh.EndpointBuilder
import computer.iroh.EndpointId
import computer.iroh.IrohException
import computer.iroh.RelayMode
import computer.iroh.SecretKey
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.runInterruptible
import kotlinx.coroutines.withTimeoutOrNull
import com.ericedouard.life.MacLinkAddress
import com.ericedouard.life.PairLink
import okhttp3.OkHttpClient
import java.io.IOException
import java.security.MessageDigest
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit

/** The computer closed this phone's connection as one it never paired, before it read anything: nothing ran. Its own
 * error, never a 401, which would spend a refresh and could end the pairing. */
class MacLinkNotPaired : IOException("Your computer does not know this phone any more. Pair again.")

/** The computer did not answer the dial: nothing left this phone. */
class MacLinkUnreachable(cause: Throwable? = null) : IOException("Your computer cannot be reached.", cause)

/** The Mac link dropped before an answer arrived: an idempotent read may redial once. */
class MacLinkDropped(message: String = "The connection dropped.", cause: Throwable? = null) : IOException(message, cause)

/** The phone's Keystore does not open its key: no dial, never one as another phone. */
class MacLinkKeyUnusable : IOException("This phone cannot use its key for your computer. Try again, or pair again.")

/**
 * The Mac link, the phone's side (`apps/server/src/host/http/mac-link.ts`; the iPhone's `MacLinkDialer`): one iroh
 * endpoint for the app, and one connection to each computer, shared by every request to it. The computer is dialed by its
 * key through its relay, with no discovery, and iroh moves to a direct path when one opens. `client` gives the HTTP
 * client of one pairing, whose every request goes over the link.
 */
class MacLink(
    /** The app's one secret (`MacLinkSecret`); null while it cannot be read: no dial then, never one as another phone. */
    private val secret: () -> ByteArray?,
    /** Before a pairing he asked for: a key that fails for good is replaced (`MacLinkSecret.renewIfBroken`). */
    private val renew: () -> Unit = {},
    /** Runs before the first endpoint (`IrohAndroid.installAndroidContext`). */
    private val prepare: () -> Unit = {},
    /** Milliseconds that go on while the phone sleeps. */
    private val now: () -> Long,
    /** States and times only: never an address or a word of his. */
    internal val log: (String) -> Unit = {},
    private val relay: (String) -> RelayMode = { RelayMode.customFromUrls(listOf(it)) },
    /** Where a computer is without its relay: tests only. */
    private val direct: (mac: String) -> List<String> = { emptyList() },
    /** How long one bind waits before it is given up: tests only. */
    private val bindMillis: Long = DIAL_MILLIS,
    /** Runs the native bind: tests only. */
    private val bindEndpoint: suspend (EndpointBuilder) -> Endpoint = { it.bind() },
) {
    internal val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val clients = ConcurrentHashMap<MacLinkAddress, OkHttpClient>()

    // Guarded by `this`.
    private var endpoint: Deferred<Endpoint>? = null
    private var boundRelay: String? = null
    private val dials = HashMap<String, Deferred<Connection>>()
    private var active = 0
    private var lastUsed = 0L

    /** The HTTP client of a pairing: over the link to `address` and nowhere else, or directly when it has none. */
    fun client(address: MacLinkAddress?): OkHttpClient =
        if (address == null) defaultHttp
        else clients.getOrPut(address) { defaultHttp.newBuilder().addInterceptor(MacLinkInterceptor(this, address)).build() }

    /** Proves the QR's code and its secret to the computer (`life/pair/1`), naming this phone's id: it takes this
     * phone's requests from then on. False when it refused the code. A pairing on another relay is proved from an endpoint of its own, so a
     * proof that fails leaves the pairing held working. */
    suspend fun prove(code: String, phoneProof: String, address: MacLinkAddress): Boolean {
        begin()
        var own: Endpoint? = null
        try {
            runInterruptible(Dispatchers.IO) { renew() }
            val shared = synchronized(this) { if (boundRelay == null || boundRelay == address.relay) bound(address.relay) else null }
            val from = shared?.await() ?: bind(address.relay).also { own = it }
            val connection = dial(from, address, PAIR_ALPN)
            try {
                return withTimeoutOrNull(DIAL_MILLIS) {
                    val stream = connection.openBi()
                    stream.send().writeAll(listOf(code, phoneProof, from.id().toString()).joinToString("\n").toByteArray())
                    stream.send().finish()
                    stream.recv().readToEnd(16u).decodeToString().startsWith("ok")
                } ?: throw MacLinkUnreachable()
            } finally {
                runCatching { connection.close(0, byteArrayOf()) }
            }
        } catch (e: IrohException) {
            throw MacLinkUnreachable(e)
        } finally {
            own?.let { scope.launch { runCatching { it.shutdown() } } }
            end()
        }
    }

    /** Whether the computer of `link` takes this phone's requests: proved now when it is reached over its Mac link. A
     * link with no code or no secret of the QR's proves nothing. */
    suspend fun takesThisPhone(link: PairLink): Boolean {
        val address = link.life?.macLink ?: link.server?.macLink ?: return true
        val life = link.life ?: return true
        return prove(life.code, life.phoneProof ?: return false, address)
    }

    /** The phone moved to another network. iroh cannot see that on Android, so its paths and its relay connection would
     * stay dead until they time out: the next request starts from a new endpoint. What was under way ends at once. */
    fun networkChanged() = synchronized(this) {
        log("new network")
        drop()
    }

    /** A stream for one exchange, and the dial it came from. */
    internal class Opened(val dial: Deferred<Connection>, val connection: Connection, val stream: BiStream)

    /** A new stream to `address`: on the connection held, or on a new one when that is gone. No request byte is written
     * here, so dialing again repeats nothing. */
    internal suspend fun open(address: MacLinkAddress): Opened {
        while (true) {
            val (dial, isNew) = dialOf(address)
            val connection = try {
                dial.await()
            } catch (e: Exception) {
                currentCoroutineContext().ensureActive()
                letGo(address, dial)
                throw e as? IOException ?: MacLinkUnreachable(e)
            }
            val failure = try {
                withTimeoutOrNull(DIAL_MILLIS) { connection.openBi() }?.let { return Opened(dial, connection, it) }
            } catch (e: IrohException) {
                e
            }
            letGo(address, dial)
            if (isNew) throw if (isNotPaired(connection, failure)) MacLinkNotPaired() else MacLinkUnreachable(failure)
        }
    }

    /** No later request goes over `dial`: only that one, as another may already wait on a newer one. The connection is
     * not closed: other exchanges may still be answered on it. */
    internal fun letGo(address: MacLinkAddress, dial: Deferred<Connection>): Unit = synchronized(this) {
        if (dials[address.mac] === dial) dials.remove(address.mac)
    }

    /** An exchange starts: an endpoint unused for a while, perhaps through a sleep, is not trusted. */
    internal fun begin() = synchronized(this) {
        if (active == 0 && now() - lastUsed >= IDLE_MILLIS) drop()
        active++
    }

    /** An exchange ended; with none left the endpoint closes after a while, and the phone's radio rests. */
    internal fun end() {
        synchronized(this) {
            active--
            lastUsed = now()
            if (active > 0) return
        }
        scope.launch {
            delay(IDLE_MILLIS)
            synchronized(this@MacLink) { if (active == 0 && now() - lastUsed >= IDLE_MILLIS) drop() }
        }
    }

    private fun drop() {
        dials.clear()
        boundRelay = null
        val old = endpoint ?: return
        endpoint = null
        scope.launch { runCatching { old.await().shutdown() } }
    }

    private fun dialOf(address: MacLinkAddress): Pair<Deferred<Connection>, Boolean> = synchronized(this) {
        dials[address.mac]?.let { return it to false }
        val from = bound(address.relay)
        val dial = scope.async { dial(from.await(), address, ALPN) }
        dials[address.mac] = dial
        dial to true
    }

    /** The one endpoint, bound to `relay`; one bound to another relay is closed. A bind that failed is not kept. */
    private fun bound(relay: String): Deferred<Endpoint> {
        endpoint?.let { held -> if (boundRelay == relay && !held.isCancelled) return held }
        drop()
        boundRelay = relay
        return scope.async { bind(relay) }.also { endpoint = it }
    }

    private suspend fun bind(url: String): Endpoint {
        log("binding")
        val key = keyOf(secret() ?: throw MacLinkKeyUnusable())
        prepare()
        val builder = EndpointBuilder()
        builder.applyMinimal()
        builder.relayMode(relay(url))
        builder.secretKey(key)
        // One that never ends would be held, and every later request would wait on it.
        val started = now()
        return scope.inTime(bindMillis, late = { bound: Endpoint -> bound.shutdown() }) { bindEndpoint(builder) }?.also { log("bound in ${now() - started} ms") }
            ?: throw MacLinkUnreachable().also { log("not bound in ${now() - started} ms") }
    }

    private suspend fun dial(from: Endpoint, address: MacLinkAddress, alpn: ByteArray): Connection {
        val to = EndpointAddr(EndpointId.fromString(address.mac), address.relay, direct(address.mac))
        var last: IrohException? = null
        val started = now()
        return withTimeoutOrNull(DIAL_MILLIS) {
            while (true) {
                try {
                    return@withTimeoutOrNull from.connect(to, alpn).also { log("connected in ${now() - started} ms") }
                } catch (e: IrohException) {
                    last = e
                    delay(1_000)
                }
            }
            @Suppress("UNREACHABLE_CODE") null
        } ?: run {
            log("not reached in ${now() - started} ms")
            throw MacLinkUnreachable(last)
        }
    }

    companion object {
        private val ALPN = "life/1".toByteArray()
        private val PAIR_ALPN = "life/pair/1".toByteArray()

        /** Redirects never followed: the approval's `code` is read from its location, not opened. */
        val defaultHttp: OkHttpClient = OkHttpClient.Builder()
            .followRedirects(false).followSslRedirects(false)
            // A request whose bytes went out may have run: OkHttp never sends it again by itself.
            .retryOnConnectionFailure(false)
            .callTimeout(10L, TimeUnit.SECONDS)
            .build()

        /** The computer starts its link up to 5 s after the first pairing makes its key (`KEY_EVERY`, mac-link.ts). */
        private const val DIAL_MILLIS = 10_000L

        /** Longer than the thread's own refresh, so an app on screen keeps its connection. */
        internal const val IDLE_MILLIS = 60_000L

        /** The app's key: its secret and its role hashed together, as the iPhone's, so a second process of the app
         * could one day have its own. */
        private fun keyOf(secret: ByteArray): ByteArray =
            MessageDigest.getInstance("SHA-256").digest(secret + "app".toByteArray())

        internal fun idOf(secret: ByteArray) = SecretKey.fromBytes(keyOf(secret)).public().toString()

        /** Whether the computer closed the connection as "not paired" (its reason, mac-link.ts). */
        internal fun isNotPaired(connection: Connection, error: Throwable?) =
            "not paired" in "${connection.closeReason()} ${error?.message}"
    }
}

/** What `make` gives within `millis`, else null. What it gives once nobody waits any more goes to `late`, so it is never left open. */
internal suspend fun <T : Any> CoroutineScope.inTime(millis: Long, late: suspend (T) -> Unit, make: suspend () -> T): T? {
    val made = async { make() }
    var isTaken = false
    try {
        return withTimeoutOrNull(millis) { made.await() }.also { isTaken = it != null }
    } finally {
        if (!isTaken) this@inTime.launch { runCatching { late(made.await()) } }
    }
}
