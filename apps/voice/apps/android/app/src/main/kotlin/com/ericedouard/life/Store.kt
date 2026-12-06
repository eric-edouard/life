package com.ericedouard.life

import android.content.Context
import androidx.core.content.edit
import com.ericedouard.life.connector.LifeCredentials
import com.ericedouard.life.connector.TokenStore
import kotlinx.serialization.json.Json
import java.net.URI
import java.util.UUID
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.update

/**
 * What the phone keeps besides the outbox, in app-private preferences (the app opts out of backup): both pairings (the
 * voice server's and Life's connector's tokens), the paired Omi, the flash life, the last record stored and whether
 * sync is on. `status` is what the screens show, kept current by the service.
 */
class Store(context: Context) : TokenStore, AnswerKeys {
    private val prefs = context.getSharedPreferences("life", Context.MODE_PRIVATE)

    var pairing: Pairing?
        get() = prefs.getString("server", null)?.let { Pairing(it, prefs.getString("token", null)!!) }
        set(value) = prefs.edit(commit = true) {
            putString("server", value?.server)
            putString("token", value?.token)
        }.also { status.update { it.copy(server = value?.host) } }

    /** Life's connector: its endpoint, tokens and pairing id; null once Life no longer knows the phone. */
    override fun load(): LifeCredentials? = prefs.getString("lifeCredentials", null)
        ?.let { runCatching { Json.decodeFromString<LifeCredentials>(it) }.getOrNull() }

    /** A new pairing: the last one's answer keys go with it. */
    override fun save(credentials: LifeCredentials) = synchronized(this) { write(credentials) }

    override fun swap(pairingId: String, credentials: LifeCredentials?): Boolean = synchronized(this) {
        if (load()?.pairingId != pairingId) return false
        if (credentials == null) write(null) else prefs.edit(commit = true) { putString("lifeCredentials", Json.encodeToString(credentials)) }
        true
    }

    private fun write(credentials: LifeCredentials?) {
        prefs.edit(commit = true) {
            putString("lifeCredentials", credentials?.let { Json.encodeToString(it) })
            prefs.all.keys.filter { it.startsWith(ANSWER_KEY) }.forEach(::remove)
        }
        status.update { it.copy(life = credentials?.endpoint?.origin?.let { o -> URI(o).host }) }
    }

    /** The key of his tap on `option` of card `ref`, made once and kept on disk until Life answers it: a retry, even
     * after the app was closed or rotated, is the same tap. */
    override fun keyOf(pairingId: String, ref: String, option: String): String = synchronized(this) {
        val name = "$ANSWER_KEY$pairingId/$ref/$option"
        prefs.getString(name, null) ?: UUID.randomUUID().toString().also { prefs.edit(commit = true) { putString(name, it) } }
    }

    override fun forget(pairingId: String, ref: String, option: String) = synchronized(this) {
        prefs.edit(commit = true) { remove("$ANSWER_KEY$pairingId/$ref/$option") }
    }

    /** Whether the owner turned sync on: a reboot starts it again only then (`BootReceiver`). */
    var isSyncOn: Boolean
        get() = prefs.getBoolean("syncOn", false)
        set(value) = prefs.edit(commit = true) { putBoolean("syncOn", value) }

    /** The Omi's Bluetooth address, set by the first drain: later drains connect to it only. */
    var recorder: String?
        get() = prefs.getString("recorder", null)
        set(value) = prefs.edit(commit = true) { putString("recorder", value) }

    /** The ring number of the newest record stored in this flash life; -1 before the first. */
    var lastSeq: Long
        get() = prefs.getLong("lastSeq", -1)
        set(value) = prefs.edit(commit = true) { putLong("lastSeq", value) }

    val lifeBase: Long get() = Band.base(prefs.getLong("life", 0))

    /** The ring id the flash life holds records of, on custody firmware (3.0.24); null before. */
    val ringId: Long? get() = if (prefs.contains("ringId")) prefs.getLong("ringId", 0) else null

    /** A cleared ring restarts its numbers at 0 (and, on custody firmware, takes a new `ringId`): its records go into
     * the next band, so no index is reused. */
    fun newLife(ringId: Long?) = prefs.edit(commit = true) {
        putLong("life", prefs.getLong("life", 0) + 1)
        putLong("lastSeq", -1)
        if (ringId != null) putLong("ringId", ringId) else remove("ringId")
    }

    /** Moves to the next band and returns its base. The ring's numbering goes on: a cleared ring found only by a page
     * conflict (`Uploader`) keeps its records' numbers in the new band. */
    fun nextBand(): Long {
        prefs.edit(commit = true) { putLong("life", prefs.getLong("life", 0) + 1) }
        return lifeBase
    }

    var lastUpload: Long
        get() = prefs.getLong("lastUpload", 0)
        set(value) = prefs.edit(commit = true) { putLong("lastUpload", value) }

    val status = MutableStateFlow(
        Status(
            server = pairing?.host,
            life = load()?.endpoint?.origin?.let { URI(it).host },
            lastUpload = lastUpload.takeIf { it > 0 },
        ),
    )

    companion object {
        private const val ANSWER_KEY = "answerKey/"

        @Volatile private var shared: Store? = null

        fun of(context: Context) = shared ?: synchronized(this) {
            shared ?: Store(context.applicationContext).also { shared = it }
        }
    }
}

/** What the screens show: each pairing's host or none, the recorder, the last upload, the queue. */
data class Status(
    val server: String? = null,
    val life: String? = null,
    val syncing: Boolean = false,
    val recorder: String = "Not seen yet",
    val recorderConnected: Boolean = false,
    val lastUpload: Long? = null,
    val uploadError: String? = null,
    val queued: Long = 0,
)

/** Page indices are a band, the flash life, times 2^40 plus the ring number, as on the iPhone (`SourceStore`). */
object Band {
    private const val BITS = 40

    fun base(life: Long) = life shl BITS

    fun of(page: Long) = page shr BITS

    fun seq(page: Long) = page and (1L shl BITS) - 1
}
