package com.ericedouard.life.dictation

import com.ericedouard.life.maclink.Pairing
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import java.io.IOException
import java.net.ConnectException
import java.net.SocketTimeoutException
import java.net.UnknownHostException
import java.security.MessageDigest
import java.util.UUID
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.runInterruptible
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody

/** A dictation's words as the paired computer heard them (`POST /dictation/composer`). */
data class ComposerWords(val text: String, val isUnsure: Boolean = false)

/** Wire answer returned by `POST /dictation/composer`. */
@Serializable
data class ComposerAnswer(val text: String, val held: Int? = null, val unsure: Boolean? = null) {
    val words: ComposerWords get() = ComposerWords(text = text, isUnsure = unsure == true)
}

/** Server refusal carrying HTTP status, machine error code, and user-facing message. */
class DictationServerError(val status: Int, val code: String?, override val message: String) : IOException(message)

/**
 * Why a field's dictation brought no words (port of Swift `DictationFailure`):
 * `NotReached` means nothing reached the paid step or the reply was lost in transit (safe to retry the same audio);
 * `NotWritten` means the words were incomplete or unknown (owner should speak again).
 */
enum class DictationFailure {
    NotReached,
    NotWritten;

    companion object {
        fun of(error: Throwable): DictationFailure = when {
            error is LifeError.NotPaired || error is LifeError.UnknownPhone -> NotReached
            error is DictationServerError && error.status == 503 && error.code == "identity_busy" -> NotReached
            error is SocketTimeoutException || error is UnknownHostException || error is ConnectException -> NotReached
            error is IOException && error !is DictationServerError -> NotReached
            else -> NotWritten
        }
    }
}

/** Low-level seam for `POST /dictation/composer` (implemented by `DictationAPI`, faked in JVM tests). */
interface DictationTransport {
    suspend fun sendComposer(
        ogg: ByteArray,
        isPreview: Boolean,
        recordingId: String? = null,
        sha256: String? = null,
        kept: Int = 0,
    ): ComposerAnswer
}

/**
 * Incremental uploader for `POST /dictation/composer` (port of Swift `ComposerUpload.swift`).
 * Sends only bytes past the server-confirmed `held` offset; retries once with `kept = 0` on `409 send_whole`.
 * Resets on final send and pairing changes so stale recordings never leak across sessions or pairings.
 */
class ComposerUpload(private val transport: DictationTransport) {
    private val lock = Mutex()
    private var sessionId: String? = null
    private var heldBytes: ByteArray = ByteArray(0)

    /** Starts a fresh incremental recording session. */
    suspend fun begin(id: String = UUID.randomUUID().toString()) = lock.withLock {
        sessionId = id
        heldBytes = ByteArray(0)
    }

    /** Clears any in-flight recording session (e.g. cancel, unpair, or pairing change). */
    suspend fun reset() = lock.withLock {
        sessionId = null
        heldBytes = ByteArray(0)
    }

    suspend fun words(ogg: ByteArray, isPreview: Boolean): ComposerWords {
        val (activeId, prevHeld) = lock.withLock {
            val id = sessionId
            val held = heldBytes
            if (!isPreview) {
                sessionId = null
                heldBytes = ByteArray(0)
            }
            id to held
        }
        if (activeId == null) {
            return transport.sendComposer(ogg, isPreview = isPreview).words
        }
        val digest = sha256Hex(ogg)
        val kept = commonPrefixLength(prevHeld, ogg)
        val answer = try {
            transport.sendComposer(ogg, isPreview = isPreview, recordingId = activeId, sha256 = digest, kept = kept)
        } catch (e: DictationServerError) {
            if (e.status == 409 && e.code == "send_whole") {
                transport.sendComposer(ogg, isPreview = isPreview, recordingId = activeId, sha256 = digest, kept = 0)
            } else {
                throw e
            }
        }
        // Only the computer's confirmed byte count advances `heldBytes`, never a request merely sent.
        if (isPreview && answer.held == ogg.size) {
            lock.withLock {
                if (sessionId == activeId) heldBytes = ogg.copyOf()
            }
        }
        return answer.words
    }

    private fun commonPrefixLength(a: ByteArray, b: ByteArray): Int {
        val limit = minOf(a.size, b.size)
        var i = 0
        while (i < limit && a[i] == b[i]) i++
        return i
    }

    internal companion object {
        fun sha256Hex(bytes: ByteArray): String =
            MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }
    }
}

/**
 * Handwritten OkHttp client for the voice server's `POST /dictation/composer` route (matches `OwnerVoiceAPI.kt`).
 * Audio leaves ONLY for the paired computer (`SECURITY.md` update required before enabling live audio in V1b).
 * Timeout is 300 s to exceed the server's 60 s slot wait + transcription time.
 */
class DictationAPI(private val pairing: Pairing, http: OkHttpClient) : DictationTransport {
    private val http = http.newBuilder()
        .callTimeout(TIMEOUT_SECONDS, TimeUnit.SECONDS)
        .writeTimeout(TIMEOUT_SECONDS, TimeUnit.SECONDS)
        .readTimeout(TIMEOUT_SECONDS, TimeUnit.SECONDS)
        .build()

    /** A preview is worth nothing late, and one sent to a sleeping computer would hold back every next one. */
    private val previews = this.http.newBuilder().callTimeout(PREVIEW_TIMEOUT_SECONDS, TimeUnit.SECONDS).build()

    override suspend fun sendComposer(
        ogg: ByteArray,
        isPreview: Boolean,
        recordingId: String?,
        sha256: String?,
        kept: Int,
    ): ComposerAnswer = withContext(Dispatchers.IO) {
        val url = pairing.server.toHttpUrl().newBuilder()
            .addPathSegment("dictation")
            .addPathSegment("composer")
            .build()
        val offset = kept.coerceIn(0, ogg.size)
        val slice = ogg.copyOfRange(offset, ogg.size)
        val req = Request.Builder()
            .url(url)
            .apply {
                if (isPreview) header("X-Preview", "1")
                if (recordingId != null) {
                    header("X-Recording", recordingId)
                    sha256?.let { header("X-Sha256", it) }
                    header("X-Kept", offset.toString())
                }
            }
            .post(slice.toRequestBody(OGG_MEDIA_TYPE))
            .build()
        try {
            runInterruptible {
                (if (isPreview) previews else http).newCall(req).execute().use { response ->
                    val text = response.body.string()
                    if (response.code == 401) throw LifeError.UnknownPhone
                    if (!response.isSuccessful) {
                        val err = runCatching { LifeAPI.json.decodeFromString<ServerApiError>(text) }.getOrNull()
                        throw DictationServerError(
                            status = response.code,
                            code = err?.error,
                            message = err?.message?.takeIf { it.isNotBlank() } ?: "Your computer answered ${response.code}.",
                        )
                    }
                    try {
                        LifeAPI.json.decodeFromString<ComposerAnswer>(text)
                    } catch (_: IllegalArgumentException) {
                        throw DictationServerError(response.code, null, UNREADABLE)
                    }
                }
            }
        } catch (e: IOException) {
            currentCoroutineContext().ensureActive()
            throw e
        }
    }

    @Serializable private data class ServerApiError(val error: String? = null, val message: String? = null)

    private companion object {
        const val TIMEOUT_SECONDS = 300L
        const val PREVIEW_TIMEOUT_SECONDS = 15L
        const val UNREADABLE = "This phone can’t read your computer’s answer."
        val OGG_MEDIA_TYPE = "audio/ogg".toMediaType()
    }
}
