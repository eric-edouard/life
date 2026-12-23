package com.ericedouard.life.pairing

import android.content.SharedPreferences
import androidx.core.content.edit
import com.ericedouard.life.MacLinkAddress
import com.ericedouard.life.Pairing
import com.ericedouard.life.addressWords
import com.ericedouard.life.answers.AnswerStore
import com.ericedouard.life.connector.LifeCredentials
import com.ericedouard.life.connector.TokenStore
import com.ericedouard.life.thread.ToldStore
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.serialization.json.Json

/** Both pairings, on disk: the voice server's token and Life's connector's. `status` is what the screens show;
 * `left` runs as a pairing with Life ends, for what it shows outside the app. */
class PairingStore(private val prefs: SharedPreferences, private val left: () -> Unit) : TokenStore {
    var pairing: Pairing?
        // One snapshot: read one by one around a new pairing, the old address could take the new token.
        get() = prefs.all.let { all -> (all["server"] as? String)?.let { Pairing(it, all["token"] as String, MacLinkAddress.of(all["mac"] as? String, all["relay"] as? String)) } }
        set(value) = prefs.edit(commit = true) {
            putString("server", value?.server)
            putString("token", value?.token)
            putString("mac", value?.macLink?.mac)
            putString("relay", value?.macLink?.relay)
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
        left()
        status.update { it.copy(life = credentials?.endpoint?.origin?.let(::addressWords)) }
    }

    init {
        // The tap keys of the app before `AnswerTaps`, which nothing reads.
        val left = prefs.all.keys.filter { it.startsWith("answerKey/") }
        if (left.isNotEmpty()) prefs.edit { left.forEach(::remove) }
    }

    val status = MutableStateFlow(PairingStatus(server = pairing?.host, life = load()?.endpoint?.origin?.let(::addressWords)))

    private companion object {
        /** What belongs to one pairing with Life, by the start of its name: gone in the same write as the pairing. */
        val OF_PAIRING = listOf(AnswerStore.PREFIX, ToldStore.NAME)
    }
}

/** Each pairing's host, or none. */
data class PairingStatus(val server: String? = null, val life: String? = null)
