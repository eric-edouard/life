package com.ericedouard.life.messaging

import android.graphics.Bitmap
import android.graphics.ImageDecoder
import android.media.MediaMetadataRetriever
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import com.ericedouard.life.files.CHAT_FILE_TOKEN
import com.ericedouard.life.files.ChatFileForm
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.files.readChatFile
import com.ericedouard.life.files.readChatFileBytes
import com.ericedouard.life.files.FileIntake
import com.ericedouard.life.files.ThreadFile
import java.io.File
import java.io.IOException
import java.nio.ByteBuffer
import java.security.MessageDigest
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.withContext

/** Folder under `cacheDir` holding temporary chat media files (looping GIFs, video stickers), deleted on close/unpair/start. */
internal const val CHAT_FILES_DIR = "chat-files"

/** Stable disk key for a chat target's temporary media folder. */
internal fun chatTempKey(target: ChatTarget): String = target.chat?.let { "chat:$it" } ?: "person:${target.person.orEmpty()}"

private fun sha256Hex(value: String): String =
    MessageDigest.getInstance("SHA-256").digest(value.toByteArray(Charsets.UTF_8)).joinToString("") { "%02x".format(it) }

/**
 * In-memory thumbnails and page-scoped temporary files for Messaging (`ChatPageStore.swift` + `PageTempFiles`). Everything
 * belongs to one pairing: pairing again or unpairing drops every cached bitmap and deletes every temp file. At most
 * `THUMBS_AT_ONCE` reads run together.
 */
class ChatMedia(
    private val api: () -> LifeAPI?,
    private val cacheDir: File? = null,
    private val decodeThumb: (ByteArray) -> ImageBitmap? = ::decodeChatThumb,
    private val readBytesCall: suspend (LifeAPI, String, ChatFileForm) -> ByteArray = { a, t, f -> a.readChatFileBytes(t, f) },
    private val readFileCall: suspend (LifeAPI, String, ChatFileForm, File) -> Unit = { a, t, f, to -> a.readChatFile(t, f, to) },
) {
    private var pairing: String? = null
    private val limit = Semaphore(THUMBS_AT_ONCE)
    /** Access-ordered LRU of decoded thumbs for the current pairing. */
    private val thumbs = LinkedHashMap<String, ImageBitmap>(16, 0.75f, true)
    private val failedThumbs = mutableSetOf<String>()
    private val unreadLoops = mutableSetOf<String>()

    /** Follows the current pairing; drops everything the instant it changes or disappears. */
    private fun current(): LifeAPI? {
        val now = api()
        if (now?.pairingId != pairing) {
            forget()
            pairing = now?.pairingId
        }
        return now
    }

    fun cachedThumb(token: String?): ImageBitmap? {
        if (token == null || current() == null) return null
        return thumbs[token]
    }

    /**
     * Keeps the picture of a photo or video in his field under its upload's id, so its bubble has it from his tap: read
     * while it uploads, there as soon as it is `sent`.
     */
    suspend fun keepPicture(type: String, bytes: File, sent: suspend () -> ThreadFile) {
        val api = current() ?: return
        val picture = withContext(Dispatchers.IO) { decodeSentPicture(type, bytes) } ?: return
        val file = sent()
        if (current()?.pairingId == api.pairingId) keep(file.id, picture)
    }

    /** His message `token` took the place of its bubble: it has the same picture at once. */
    fun handOver(token: String, upload: String) {
        if (token !in thumbs) cachedThumb(upload)?.let { keep(token, it) }
    }

    private fun keep(key: String, picture: ImageBitmap) {
        thumbs[key] = picture
        while (thumbs.size > MAX_THUMBS) thumbs.remove(thumbs.keys.first())
    }

    fun isThumbFailed(token: String?): Boolean {
        if (token == null || current() == null) return false
        return token in failedThumbs
    }

    /** Reads and decodes a photo or video's thumb once; null on failure, missing pairing, or pairing change mid-read. */
    suspend fun thumb(token: String): ImageBitmap? {
        if (!CHAT_FILE_TOKEN.matches(token)) return null
        val api = current() ?: return null
        thumbs[token]?.let { return it }
        if (token in failedThumbs) return null
        return limit.withPermit {
            if (current()?.pairingId != api.pairingId) return@withPermit null
            thumbs[token]?.let { return@withPermit it }
            if (token in failedThumbs) return@withPermit null
            val bytes = try {
                readBytesCall(api, token, ChatFileForm.THUMB)
            } catch (_: LifeError) {
                if (current()?.pairingId == api.pairingId) failedThumbs += token
                return@withPermit null
            }
            val bitmap = withContext(Dispatchers.Default) { decodeThumb(bytes) }
            if (current()?.pairingId != api.pairingId) return@withPermit null
            if (bitmap == null) {
                failedThumbs += token
                return@withPermit null
            }
            keep(token, bitmap)
            bitmap
        }
    }

    /** Reads a file's bytes in `form` (e.g. an image sticker's `full`), never keeping another pairing's result. */
    suspend fun readBytes(token: String, form: ChatFileForm): ByteArray? {
        if (!CHAT_FILE_TOKEN.matches(token)) return null
        val api = current() ?: return null
        return limit.withPermit {
            if (current()?.pairingId != api.pairingId) return@withPermit null
            val bytes = try {
                readBytesCall(api, token, form)
            } catch (_: LifeError) {
                return@withPermit null
            }
            bytes.takeIf { current()?.pairingId == api.pairingId }
        }
    }

    fun isLoopUnread(chatKey: String, token: String, form: ChatFileForm): Boolean {
        if (current() == null) return false
        return loopKey(chatKey, token, form) in unreadLoops
    }

    /** Keeps a looping GIF or video sticker in `chatKey`'s temp folder until the chat closes or pairing changes. */
    suspend fun loopFile(chatKey: String, token: String, form: ChatFileForm, ext: String): File? {
        if (!CHAT_FILE_TOKEN.matches(token)) return null
        val dir = cacheDir ?: return null
        val api = current() ?: return null
        val key = loopKey(chatKey, token, form)
        if (key in unreadLoops) return null
        val target = File(File(dir, sha256Hex(chatKey)), "${sha256Hex(token)}-${form.wire}.$ext")
        if (target.exists() && target.length() > 0L) return target
        return limit.withPermit {
            if (current()?.pairingId != api.pairingId) return@withPermit null
            if (key in unreadLoops) return@withPermit null
            if (target.exists() && target.length() > 0L) return@withPermit target
            target.parentFile?.mkdirs()
            try {
                readFileCall(api, token, form, target)
            } catch (_: LifeError) {
                if (current()?.pairingId == api.pairingId) unreadLoops += key
                target.delete()
                return@withPermit null
            }
            if (current()?.pairingId != api.pairingId) {
                target.delete()
                return@withPermit null
            }
            target
        }
    }

    /** Deletes temporary files owned by one closed chat page and lets failed thumbnails retry on reopen. */
    fun dropChat(chatKey: String) {
        val prefix = "$chatKey|"
        unreadLoops.removeAll { it.startsWith(prefix) }
        failedThumbs.clear()
        cacheDir?.let { File(it, sha256Hex(chatKey)).deleteRecursively() }
    }

    /** Another Life, or none: drops every cached thumbnail, failure mark, and temp file. */
    fun forget() {
        thumbs.clear()
        failedThumbs.clear()
        unreadLoops.clear()
        cacheDir?.deleteRecursively()
        pairing = null
    }

    private fun loopKey(chatKey: String, token: String, form: ChatFileForm) = "$chatKey|$token|${form.wire}"

    companion object {
        const val THUMBS_AT_ONCE = 4
        const val MAX_THUMBS = 120
        private const val THUMB_MAX_PX = 780
    }
}

/** A photo as his chat will show it, or a video's first frame; null for any other file. */
private fun decodeSentPicture(type: String, bytes: File): ImageBitmap? = when {
    type.startsWith("image/") -> decodeThumb(ImageDecoder.createSource(bytes))
    type.startsWith("video/") -> try {
        MediaMetadataRetriever().use { video ->
            video.setDataSource(bytes.path)
            video.getFrameAtTime(0)?.let { frame ->
                val (width, height) = FileIntake.within(frame.width, frame.height, 780)
                Bitmap.createScaledBitmap(frame, width, height, true).asImageBitmap()
            }
        }
    } catch (_: RuntimeException) {
        // A video this phone cannot read: Android says so only as a RuntimeException.
        null
    }
    else -> null
}

private fun decodeChatThumb(bytes: ByteArray): ImageBitmap? = decodeThumb(ImageDecoder.createSource(ByteBuffer.wrap(bytes)))

private fun decodeThumb(source: ImageDecoder.Source): ImageBitmap? = try {
    ImageDecoder.decodeBitmap(source) { decoder, info, _ ->
        val (width, height) = FileIntake.within(info.size.width, info.size.height, 780)
        decoder.setTargetSize(width, height)
    }.asImageBitmap()
} catch (_: IOException) {
    null
}
