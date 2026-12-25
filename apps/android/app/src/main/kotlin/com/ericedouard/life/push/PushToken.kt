package com.ericedouard.life.push

import android.content.SharedPreferences
import androidx.core.content.edit
import com.ericedouard.life.Pairing
import com.ericedouard.life.pairing.PairingStore
import com.google.firebase.installations.FirebaseInstallations
import com.google.firebase.messaging.FirebaseMessaging
import java.io.IOException
import java.security.MessageDigest
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runInterruptible
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.tasks.await
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody

/** This phone's address at Google. */
interface GoogleToken {
    /** Asks Google for it: only from here does Google know this phone runs Life. */
    suspend fun make(): String

    /** Google drops it, and what it kept under this phone's id. A push to it is then refused. */
    suspend fun delete()
}

/** Life's one use of Firebase (SECURITY.md, "To Google's push service"): off until he is paired and lets Life notify (the
 * manifest turns its own start off), deleted when either ends. */
object FirebaseToken : GoogleToken {
    override suspend fun make(): String = FirebaseMessaging.getInstance().token.await()

    override suspend fun delete() {
        FirebaseMessaging.getInstance().deleteToken().await()
        FirebaseInstallations.getInstance().delete().await()
    }
}

/** Who may push to this phone: the computer it is paired with, while he lets Life notify; no one else. One computer's
 * token is deleted before the next one gets its own. What is kept says a token may exist, so it outlives the pairing. */
class PushToken(
    private val prefs: SharedPreferences,
    private val pairing: PairingStore,
    private val isAllowed: () -> Boolean,
    private val google: GoogleToken,
    private val send: suspend (Pairing, String) -> Unit,
    private val now: () -> Long = System::currentTimeMillis,
    private val onResult: (isOk: Boolean) -> Unit = {},
) {
    /** `at`: which pairing holds the token, as a digest. `sentAt`: when its computer last took it; 0 while it has not. */
    @Serializable private data class Kept(val at: String, val sentAt: Long = 0)

    private val settling = Mutex()

    private var kept: Kept?
        get() = prefs.getString(NAME, null)?.let { runCatching { Json.decodeFromString<Kept>(it) }.getOrNull() ?: Kept("") }
        set(value) = prefs.edit(commit = true) { if (value == null) remove(NAME) else putString(NAME, Json.encodeToString(value)) }

    private fun computer(): Pairing? = pairing.pairing?.takeIf { isAllowed() && pairing.load() != null }

    /** Whether Google knows this phone as Life's, for the privacy page: paired, he lets Life notify and it has Play services, or a
     * token it was asked for isn't deleted yet (offline, or the pairing can't be read right now). */
    fun isKnownToGoogle() = computer() != null || kept != null

    /** Whether there is something to send or delete. Sent again once a day: his computer may have lost it. */
    fun isDue(): Boolean {
        // A pairing the phone cannot read now is not one that ended.
        if (pairing.status.value.unread.isNotEmpty()) return false
        val kept = kept
        val computer = computer() ?: return kept != null
        return kept == null || kept.at != digest(computer) || now() - kept.sentAt !in 0..<DAY_MILLIS
    }

    /** Whether the token Google may hold is this pairing's: a push that comes otherwise is from a pairing that ended. */
    fun isOfPairing(): Boolean {
        // One that cannot be read now may well be the token's: the push is heard, and read later.
        if (pairing.status.value.unread.isNotEmpty()) return kept != null
        return computer()?.let { kept?.at == digest(it) } == true
    }

    /** Whether this pairing's push token has already been delivered to the paired computer. */
    fun isSentToCurrent(): Boolean {
        if (pairing.status.value.unread.isNotEmpty()) return false
        val target = computer() ?: return false
        val held = kept ?: return false
        return held.at == digest(target) && held.sentAt > 0
    }

    /** Google gave this phone another token. */
    fun changed() {
        kept?.let { kept = it.copy(sentAt = 0) }
    }

    /** Makes it so. What fails throws, and is still due. */
    suspend fun settle() = settling.withLock {
        while (isDue()) {
            val computer = computer()
            val at = computer?.let(::digest)
            if (kept != null && kept?.at != at) {
                google.delete()
                kept = null
            }
            if (computer == null || at == null) continue
            // Before Google is asked: a stop in between leaves a token this phone still knows to delete.
            kept = Kept(at)
            try {
                send(computer, google.make())
                kept = Kept(at, now())
                onResult(true)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                onResult(false)
                throw e
            }
        }
    }

    private fun digest(computer: Pairing) =
        MessageDigest.getInstance("SHA-256").digest("${computer.server}\n${computer.token}".toByteArray()).joinToString("") { "%02x".format(it) }

    companion object {
        private const val NAME = "pushToken"
        private const val DAY_MILLIS = 24 * 60 * 60_000L

        /** Gives `token` to the voice server of `computer`, over the pairing's own way. */
        suspend fun put(computer: Pairing, token: String, http: OkHttpClient) {
            val url = computer.server.toHttpUrl().newBuilder().addPathSegments("notifications/push-token").build()
            val body = buildJsonObject { put("token", token) }.toString().toRequestBody("application/json".toMediaType())
            val request = Request.Builder().url(url).header("authorization", "Bearer ${computer.token}").put(body).build()
            runInterruptible(Dispatchers.IO) {
                http.newCall(request).execute().use { if (!it.isSuccessful) throw IOException("The computer answered ${it.code}") }
            }
        }
    }
}
