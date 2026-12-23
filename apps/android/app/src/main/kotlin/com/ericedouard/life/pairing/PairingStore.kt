package com.ericedouard.life.pairing

import android.content.SharedPreferences
import androidx.core.content.edit
import com.ericedouard.life.MacLinkAddress
import com.ericedouard.life.PairLink
import com.ericedouard.life.Pairing
import com.ericedouard.life.addressWords
import com.ericedouard.life.answers.AnswerStore
import com.ericedouard.life.connection.ReachStore
import com.ericedouard.life.connector.LifeCredentials
import com.ericedouard.life.connector.TokenStore
import com.ericedouard.life.dictation.DictationConsent
import com.ericedouard.life.dictation.DictationPairing
import com.ericedouard.life.maclink.Seal
import com.ericedouard.life.thread.ToldStore
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.serialization.json.Json

/** Both pairings, on disk and sealed, each whole in one value: the voice server's and Life's connector's. Keeping one
 * throws `Kept.NotKept` when the phone cannot. `status` is what the screens show;
 * `left` runs as a pairing with Life ends, for what it leaves outside these preferences; `paired`, once one with the voice server is kept. */
class PairingStore(
    private val prefs: SharedPreferences, seal: Seal, private val paired: () -> Unit = {}, private val left: () -> Unit,
) : TokenStore {
    private val kept = Kept(prefs, seal)

    init {
        val server = prefs.getString("server", null)
        val link = MacLinkAddress.of(prefs.getString("mac", null), prefs.getString("relay", null))
        sealPlain(VOICE, server?.let { Json.encodeToString(Pairing(it, prefs.getString("token", null)!!, link)) })
        sealPlain(LIFE, prefs.getString("lifeCredentials", null))
        // The tap keys of the app before `AnswerTaps`, which nothing reads.
        val unused = prefs.all.keys.filter { it.startsWith("answerKey/") }
        if (unused.isNotEmpty()) prefs.edit { unused.forEach(::remove) }
    }

    val status = MutableStateFlow(now())

    /** His yes to sending what he dictates off the phone: it ends as either half changes, here and nowhere else. */
    val dictation = DictationConsent(prefs)
    /** The one computer such a yes can be for; null with a half missing or unread. */
    val dictationPairing get() = DictationPairing.of(load(), pairing)

    private fun now(): PairingStatus {
        val voice = pairing
        val life = load()
        return PairingStatus(
            server = voice?.host, life = life?.endpoint?.origin?.let(::addressWords),
            unread = setOfNotNull(Half.Life.takeIf { life == null && LIFE in kept }, Half.Voice.takeIf { voice == null && VOICE in kept }),
            unknown = setOfNotNull(Half.Life.takeIf { life == null && kept[LIFE] != null }, Half.Voice.takeIf { voice == null && kept[VOICE] != null }),
        )
    }

    /** What is kept under `name`, or null: none, or `unread`, as is a value another version of the app wrote in a shape this one
     * does not know, or whose address (`address`) names no host. That one stays stored too. */
    private inline fun <reified T> read(name: String, address: (T) -> String): T? = kept[name]?.let {
        try {
            Json.decodeFromString<T>(it).also { value -> addressWords(address(value)) }
        } catch (_: IllegalArgumentException) {
            null
        }
    }

    /** Tries again what could not be read, and says where both halves stand. */
    fun look() = status.update { now() }

    var pairing: Pairing?
        get() = read<Pairing>(VOICE) { it.server }
        set(value) {
            val before = pairing?.let(DictationPairing::voiceOf)
            put(VOICE, value?.let { Json.encodeToString(it) })
            if (value?.let(DictationPairing::voiceOf) != before) dictation.voiceChanged()
            forgetConsentOfNone()
            look()
            if (value != null) paired()
        }

    /** Life's connector: its endpoint, tokens and pairing id; null once Life no longer knows the phone. */
    override fun load(): LifeCredentials? = read<LifeCredentials>(LIFE) { it.endpoint.origin }

    /** A new pairing: what belonged to the last one goes with it (`OF_PAIRING`). */
    override fun save(credentials: LifeCredentials) = synchronized(prefs) { write(credentials) }

    override fun swap(pairingId: String, credentials: LifeCredentials?): Boolean = synchronized(prefs) {
        if (load()?.pairingId != pairingId) return false
        val value = credentials?.let { Json.encodeToString(it) }
        try {
            if (credentials == null) write(null) else put(LIFE, value)
        } catch (_: Kept.NotKept) {
            // Life already spent the last refresh token: tokens the phone cannot store still serve until the app ends.
            // A pairing it cannot clear stays, and Life refuses it again at the next call.
            if (value != null) kept.hold(LIFE, value)
        }
        true
    }

    /** Whether `link` leads to another place than the pairing it replaces: another address, or another computer's key.
     * One that cannot be read now may be anywhere, so he is warned. */
    fun isElsewhere(link: PairLink): Boolean {
        val life = load()?.endpoint
        val voice = pairing
        val unread = now().unread
        return (link.life != null && Half.Life in unread) || (link.server != null && Half.Voice in unread) ||
            (life != null && link.life != null && (life.origin != link.life.origin.trimEnd('/') || life.macLink?.mac != link.life.macLink?.mac)) ||
            (voice != null && link.server != null && (voice.server != link.server.server || voice.macLink?.mac != link.server.macLink?.mac))
    }

    /** Before a pairing he asked for is kept: a key that fails for good is replaced. */
    fun renewIfBroken() = kept.renewIfBroken()

    /** His word that this phone leaves a half: gone from the phone, nothing is asked of the computer. */
    fun forget(half: Half) = if (half == Half.Life) synchronized(prefs) { write(null) } else pairing = null

    private fun write(credentials: LifeCredentials?) {
        put(LIFE, credentials?.let { Json.encodeToString(it) }) {
            prefs.all.keys.filter { name -> OF_PAIRING.any(name::startsWith) }.forEach(::remove)
        }
        pairing?.let { voice -> credentials?.let { dictation.lifePaired(it.pairingId, DictationPairing.voiceOf(voice)) } }
        forgetConsentOfNone()
        // First: `left` asks where the pairing stands.
        look()
        left()
    }

    /** With neither half left there is no yes to hold or wait for: an unpaired phone keeps nothing of it. */
    private fun forgetConsentOfNone() {
        if (VOICE !in kept && LIFE !in kept) dictation.unpaired()
    }

    /** One half's write takes its unsealed values with it: left behind, the next start would seal them over this one. */
    private fun put(name: String, value: String?, with: SharedPreferences.Editor.() -> Unit = {}) = kept.put(name, value) {
        PLAIN.getValue(name).forEach(::remove)
        with()
    }

    /** What a phone kept unsealed before this version, sealed once. Not possible now, it serves as it is and the next
     * start tries again. */
    private fun sealPlain(name: String, plain: String?) {
        if (plain == null) return
        try {
            put(name, plain)
        } catch (_: Kept.NotKept) {
            kept.hold(name, plain)
        }
    }

    private companion object {
        const val VOICE = "sealedVoicePairing"
        const val LIFE = "sealedLifePairing"

        /** Where each half was kept before it was sealed. */
        val PLAIN = mapOf(VOICE to listOf("server", "token", "mac", "relay"), LIFE to listOf("lifeCredentials"))

        /** What belongs to one pairing with Life, by the start of its name: gone in the same write as the pairing. */
        val OF_PAIRING = listOf(AnswerStore.PREFIX, ToldStore.NAME, ReachStore.NAME)
    }
}

/** Each pairing's host, or none; `unread`: the halves that are paired, though this phone cannot read them now; `unknown`: those of
 * them it opens, in a shape this version of the app does not know. */
data class PairingStatus(
    val server: String? = null, val life: String? = null, val unread: Set<Half> = emptySet(), val unknown: Set<Half> = emptySet(),
) {
    fun of(half: Half) = if (half == Half.Life) life else server

    /** Whether this phone is paired with Life, read or not: a pairing it cannot read now is not none. */
    val isPairedWithLife get() = life != null || Half.Life in unread

    /** Where `half` stands, in words. */
    fun words(half: Half) = of(half) ?: when (half) {
        in unknown -> "Can’t be read"
        in unread -> "Can’t be read right now"
        else -> "Not paired"
    }

    /** What he can do about `half`, unread. */
    fun unreadWords(half: Half) =
        if (half in unknown) "This version of Life can’t read this phone’s pairing. Update Life, or pair again."
        else "This phone can’t read its pairing right now. It keeps trying. If this stays, restart your phone, or pair again."
}
