package com.ericedouard.life.pairing

import android.content.SharedPreferences
import androidx.core.content.edit
import com.ericedouard.life.maclink.MacLinkAddress
import com.ericedouard.life.maclink.PairLink
import com.ericedouard.life.maclink.Pairing
import com.ericedouard.life.maclink.addressWords
import com.ericedouard.life.answers.AnswerStore
import com.ericedouard.life.cards.CardsTold
import com.ericedouard.life.connection.HostMoveState
import com.ericedouard.life.connection.ReachStore
import com.ericedouard.life.connection.WebAddressProver
import com.ericedouard.life.connector.LifeCredentials
import com.ericedouard.life.connector.TokenStore
import com.ericedouard.life.health.HealthCursorStore
import com.ericedouard.life.livevoice.LiveVoicePresenceStore
import com.ericedouard.life.maclink.Seal
import com.ericedouard.life.onboarding.SetupWalkCursor
import com.ericedouard.life.settings.SettingsStore
import com.ericedouard.life.push.NotificationSounds
import com.ericedouard.life.push.NotificationWordingStore
import com.ericedouard.life.thread.ReplyStore
import com.ericedouard.life.thread.ReminderRingerStore
import com.ericedouard.life.thread.ToldStore
import com.ericedouard.life.signin.VaultKeyRetention
import com.ericedouard.life.unlock.UnlockStore
import com.ericedouard.life.update.HostUpdates
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.serialization.json.Json

/** Both pairings, on disk and sealed, each whole in one value: the voice server's and Life's connector's. Keeping one
 * throws `Kept.NotKept` when the phone cannot. `status` is what the screens show;
 * `left` runs as a pairing with Life ends, for what it leaves outside these preferences; `paired`, once one with the voice server is kept, and `moved`, as that one ends or leads to another computer. */
class PairingStore(
    private val prefs: SharedPreferences, seal: Seal, private val paired: () -> Unit = {}, private val moved: () -> Unit = {},
    private val rekey: (Pairing, Pairing) -> Unit = { _, _ -> },
    private val left: () -> Unit,
) : TokenStore {
    private val kept = Kept(prefs, seal)

    init {
        val server = prefs.getString("server", null)
        val link = MacLinkAddress.of(prefs.getString("mac", null), prefs.getString("relay", null))
        sealPlain(VOICE, server?.let { Json.encodeToString(OldVoice(it, prefs.getString("token", null)!!, link)) })
        sealPlain(LIFE, prefs.getString("lifeCredentials", null))
        // The tap keys of the app before `AnswerTaps`, which nothing reads.
        val unused = prefs.all.keys.filter { it.startsWith("answerKey/") }
        if (unused.isNotEmpty()) prefs.edit { unused.forEach(::remove) }
    }

    val status = MutableStateFlow(now())

    private fun now(): PairingStatus {
        val voice = pairing
        val life = load()
        return PairingStatus(
            pairingId = life?.pairingId,
            server = voice?.host, life = life?.endpoint?.let { addressWords(it.origin, it.macLink) },
            unread = setOfNotNull(Half.Life.takeIf { life == null && LIFE in kept }, Half.Voice.takeIf { voice == null && VOICE in kept }),
            unknown = setOfNotNull(Half.Life.takeIf { life == null && kept[LIFE] != null }, Half.Voice.takeIf { voice == null && kept[VOICE] != null }),
        )
    }

    /** What is kept under `name`, or null: none, or `unread`, as is a value another version of the app wrote in a shape this one
     * does not know, or whose address (`address`) names no host. That one stays stored too. */
    private inline fun <reified T> read(name: String, address: (T) -> String): T? = kept[name]?.let {
        try {
            Json.decodeFromString<T>(it).also { value -> addressWords(address(value), macLink = null) }
        } catch (_: IllegalArgumentException) {
            null
        }
    }

    /** Tries again what could not be read, and says where both halves stand. */
    fun look() = status.update { now() }

    @kotlinx.serialization.Serializable
    private data class OldVoice(val server: String, val token: String, val macLink: MacLinkAddress? = null)

    // Commit the new address last. Every intermediate queue rewrite is safe to repeat.
    @Synchronized private fun address(): Pairing? {
        read<Pairing>(VOICE) { it.server }?.let { return it }
        val old = read<OldVoice>(VOICE) { it.server } ?: return null
        val next = Pairing(old.server, "phone", old.macLink)
        return try {
            rekey(Pairing(old.server, old.token, old.macLink), next)
            put(VOICE, Json.encodeToString(next))
            next
        } catch (_: java.io.IOException) { null } catch (_: Kept.NotKept) { null }
    }

    var pairing: Pairing?
        get() = address()
        set(value) {
            val old = pairing
            val isElsewhere = value == null || old?.isSameComputer(value) != true
            put(VOICE, value?.let { Json.encodeToString(it) })
            // A failed commit leaves the current session and its caches alone.
            if (isElsewhere) moved()
            look()
            if (value != null) paired()
        }

    /** Life's connector: its endpoint, tokens and pairing id; null only before pairing or after Forget. */
    override fun load(): LifeCredentials? = read<LifeCredentials>(LIFE) { it.endpoint.origin }

    /** A new pairing: what belonged to the last one goes with it (`OF_PAIRING`). */
    override fun save(credentials: LifeCredentials) = synchronized(prefs) { write(credentials) }

    override fun swap(pairingId: String, credentials: LifeCredentials): Boolean = synchronized(prefs) {
        val durable = load()?.takeIf { it.pairingId == pairingId } ?: return false
        val value = Json.encodeToString(credentials)
        try {
            put(LIFE, value)
        } catch (_: Kept.NotKept) {
            // Spending an unsaved successor would strand the only refresh token a restart can read.
            // Keep the new access and expiry, but recover that same successor on the next renewal.
            val usable = credentials.tokens.copy(refresh = durable.tokens.refresh)
            kept.hold(LIFE, Json.encodeToString(credentials.copy(tokens = usable)))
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
            (voice != null && link.server != null && !voice.isSameComputer(link.server))
    }

    /** Before a pairing he asked for is kept: a key that fails for good is replaced. */
    fun renewIfBroken() = kept.renewIfBroken()

    /** His word that this phone leaves a half: gone from the phone, nothing is asked of the computer. */
    fun forget(half: Half) = if (half == Half.Life) synchronized(prefs) { write(null) } else pairing = null

    private fun write(credentials: LifeCredentials?) {
        put(LIFE, credentials?.let { Json.encodeToString(it) }) {
            // Life can change before the voice half is replaced. Never expose a hold to another thread.
            val endpoint = credentials?.endpoint
            val mac = endpoint?.macLink?.mac
            val same = endpoint == null || (!mac.isNullOrBlank() &&
                prefs.getString("pendantPressPairing", null)?.substringBeforeLast('|') == "${endpoint.origin.trimEnd('/')}/voice|$mac")
            prefs.all.keys.filter { name ->
                OF_PAIRING.any(name::startsWith) || (!same && OF_COMPUTER.any(name::startsWith))
            }.forEach(::remove)
        }
        // First: `left` asks where the pairing stands.
        look()
        left()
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

    internal companion object {
        private const val VOICE = "sealedVoicePairing"
        private const val LIFE = "sealedLifePairing"

        /** Where each half was kept before it was sealed. */
        private val PLAIN = mapOf(VOICE to listOf("server", "token", "mac", "relay"), LIFE to listOf("lifeCredentials"))

        /** What belongs to one pairing with Life, by the start of its name: gone in the same write as the pairing. */
        val OF_COMPUTER = listOf("pendantPresses", "pendantWakePresses", "pendantLastPress.", "pendantPressPairing")
        val OF_PAIRING = listOf(
            AnswerStore.PREFIX, ToldStore.NAME, CardsTold.NAME, ReachStore.NAME, HostMoveState.NAME, SettingsStore.REMINDERS, HostUpdates.NAME,
            NotificationWordingStore.KEY, NotificationSounds.KEY, ReplyStore.KEY, SetupWalkCursor.KEY,
            ReminderRingerStore.PLAN_KEY, ReminderRingerStore.PAST_KEY, ReminderRingerStore.ALARMS_KEY,
            ReminderRingerStore.WARNED_INEXACT_KEY, UnlockStore.PREFIX, HealthCursorStore.PREFIX, WebAddressProver.PREFIX,
            LiveVoicePresenceStore.PREFIX, VaultKeyRetention.PREFIX,
        )
    }
}

/** Each pairing's host, or none; `pairingId`: which pairing with Life, as two encrypted links read the same; `unread`: the halves that are paired, though this phone cannot read them now; `unknown`: those of
 * them it opens, in a shape this version of the app does not know. */
data class PairingStatus(
    val server: String? = null, val life: String? = null, val unread: Set<Half> = emptySet(), val unknown: Set<Half> = emptySet(),
    val pairingId: String? = null,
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
