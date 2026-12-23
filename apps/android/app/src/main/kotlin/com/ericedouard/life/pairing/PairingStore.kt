package com.ericedouard.life.pairing

import android.content.SharedPreferences
import androidx.core.content.edit
import com.ericedouard.life.MacLinkAddress
import com.ericedouard.life.PairLink
import com.ericedouard.life.Pairing
import com.ericedouard.life.addressWords
import com.ericedouard.life.answers.AnswerStore
import com.ericedouard.life.connector.LifeCredentials
import com.ericedouard.life.connector.TokenStore
import com.ericedouard.life.maclink.Seal
import com.ericedouard.life.thread.ToldStore
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.serialization.json.Json

/** Both pairings, on disk and sealed, each whole in one value: the voice server's and Life's connector's. Keeping one
 * throws `Kept.NotKept` when the phone cannot. `status` is what the screens show;
 * `left` runs as a pairing with Life ends, for what it shows outside the app. */
class PairingStore(private val prefs: SharedPreferences, private val seal: Seal, private val left: () -> Unit) : TokenStore {
    private val kept = Kept(prefs, seal)

    init {
        sealPlain()
    }

    var pairing: Pairing?
        get() = kept[VOICE]?.let { Json.decodeFromString<Pairing>(it) }
        set(value) {
            kept.put(VOICE, value?.let { Json.encodeToString(it) })
            status.update { it.copy(server = value?.host) }
        }

    /** Life's connector: its endpoint, tokens and pairing id; null once Life no longer knows the phone. */
    override fun load(): LifeCredentials? = kept[LIFE]?.let { Json.decodeFromString<LifeCredentials>(it) }

    /** A new pairing: what belonged to the last one goes with it (`OF_PAIRING`). */
    override fun save(credentials: LifeCredentials) = synchronized(prefs) { write(credentials) }

    override fun swap(pairingId: String, credentials: LifeCredentials?): Boolean = synchronized(prefs) {
        if (load()?.pairingId != pairingId) return false
        val value = credentials?.let { Json.encodeToString(it) }
        try {
            if (credentials == null) write(null) else kept.put(LIFE, value)
        } catch (_: Kept.NotKept) {
            // Life already spent the last refresh token: tokens the phone cannot store still serve until the app ends.
            // A pairing it cannot clear stays, and Life refuses it again at the next call.
            if (value != null) kept.hold(LIFE, value)
        }
        true
    }

    /** Whether `link` leads to another place than the pairing it replaces: another address, or another computer's key. */
    fun isElsewhere(link: PairLink): Boolean {
        val life = load()?.endpoint
        val voice = pairing
        return (life != null && link.life != null && (life.origin != link.life.origin.trimEnd('/') || life.macLink?.mac != link.life.macLink?.mac)) ||
            (voice != null && link.server != null && (voice.server != link.server.server || voice.macLink?.mac != link.server.macLink?.mac))
    }

    /** Before a pairing he asked for is kept: a key that fails for good is replaced. */
    fun renewIfBroken() = seal.renewIfBroken()

    /** His word that this phone leaves a half: gone from the phone, nothing is asked of the computer. */
    fun forget(half: Half) = if (half == Half.Life) synchronized(prefs) { write(null) } else pairing = null

    private fun write(credentials: LifeCredentials?) {
        kept.put(LIFE, credentials?.let { Json.encodeToString(it) }) {
            prefs.all.keys.filter { name -> OF_PAIRING.any(name::startsWith) }.forEach(::remove)
        }
        left()
        status.update { it.copy(life = credentials?.endpoint?.origin?.let(::addressWords)) }
    }

    init {
        // The tap keys of the app before `AnswerTaps`, which nothing reads.
        val left = prefs.all.keys.filter { it.startsWith("answerKey/") }
        if (left.isNotEmpty()) prefs.edit { left.forEach(::remove) }
    }

    /** The pairings a phone kept unsealed before this version, sealed once; not possible now, the next start tries again. */
    private fun sealPlain() = try {
        prefs.getString("server", null)?.let { server ->
            val link = MacLinkAddress.of(prefs.getString("mac", null), prefs.getString("relay", null))
            kept.put(VOICE, Json.encodeToString(Pairing(server, prefs.getString("token", null)!!, link))) {
                listOf("server", "token", "mac", "relay").forEach(::remove)
            }
        }
        prefs.getString("lifeCredentials", null)?.let { plain -> kept.put(LIFE, plain) { remove("lifeCredentials") } }
    } catch (_: Kept.NotKept) {
    }

    val status = MutableStateFlow(PairingStatus(server = pairing?.host, life = load()?.endpoint?.origin?.let(::addressWords)))

    private companion object {
        const val VOICE = "sealedVoicePairing"
        const val LIFE = "sealedLifePairing"

        /** What belongs to one pairing with Life, by the start of its name: gone in the same write as the pairing. */
        val OF_PAIRING = listOf(AnswerStore.PREFIX, ToldStore.NAME)
    }
}

/** Each pairing's host, or none. */
data class PairingStatus(val server: String? = null, val life: String? = null) {
    fun of(half: Half) = if (half == Half.Life) life else server
}
