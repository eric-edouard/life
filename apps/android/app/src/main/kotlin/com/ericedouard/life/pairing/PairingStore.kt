package com.ericedouard.life.pairing

import android.content.SharedPreferences
import androidx.core.content.edit
import com.ericedouard.life.Pairing
import com.ericedouard.life.connector.LifeCredentials
import com.ericedouard.life.connector.TokenStore
import com.ericedouard.life.thread.AnswerKeyStore
import java.net.URI
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.serialization.json.Json

/** Both pairings, on disk: the voice server's token and Life's connector's. `status` is what the screens show. */
class PairingStore(private val prefs: SharedPreferences) : TokenStore {
    var pairing: Pairing?
        // One snapshot: read one by one around a new pairing, one computer's address could take another's token.
        get() = prefs.all.let { all -> (all["server"] as? String)?.let { Pairing(it, all["token"] as String) } }
        set(value) = prefs.edit(commit = true) {
            putString("server", value?.server)
            putString("token", value?.token)
        }.also { status.update { it.copy(server = value?.host) } }

    /** Life's connector: its endpoint, tokens and pairing id; null once Life no longer knows the phone. */
    override fun load(): LifeCredentials? = prefs.getString("lifeCredentials", null)
        ?.let { runCatching { Json.decodeFromString<LifeCredentials>(it) }.getOrNull() }

    /** A new pairing: what belonged to the last one goes with it (`OF_PAIRING`). */
    override fun save(credentials: LifeCredentials) = synchronized(prefs) { write(credentials) }

    override fun swap(pairingId: String, credentials: LifeCredentials?): Boolean = synchronized(prefs) {
        if (load()?.pairingId != pairingId) return false
        if (credentials == null) write(null) else prefs.edit(commit = true) { putString("lifeCredentials", Json.encodeToString(credentials)) }
        true
    }

    private fun write(credentials: LifeCredentials?) {
        prefs.edit(commit = true) {
            putString("lifeCredentials", credentials?.let { Json.encodeToString(it) })
            prefs.all.keys.filter { name -> OF_PAIRING.any(name::startsWith) }.forEach(::remove)
        }
        status.update { it.copy(life = credentials?.endpoint?.origin?.let { o -> URI(o).host }) }
    }

    val status = MutableStateFlow(PairingStatus(server = pairing?.host, life = load()?.endpoint?.origin?.let { URI(it).host }))

    private companion object {
        /** What belongs to one pairing with Life, by the start of its name: gone in the same write as the pairing. */
        val OF_PAIRING = listOf(AnswerKeyStore.PREFIX)
    }
}

/** Each pairing's host, or none. */
data class PairingStatus(val server: String? = null, val life: String? = null)
