package com.ericedouard.life.files

import java.io.File
import java.net.URLEncoder
import kotlinx.serialization.Serializable
import okhttp3.MediaType
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.RequestBody
import okio.BufferedSink
import okio.buffer
import okio.sink
import okio.source
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.connector.sha256Hex

/** A photo or file of his thread: `id` is what Life's upload answered, the same bytes always the same one; each ask
 * keeps the name and type he gave. `size` null: Life no longer holds it, or this phone does not know. */
@Serializable
data class ThreadFile(val id: String, val name: String, val type: String, val size: Long? = null) {
    val isImage: Boolean get() = type.startsWith("image/")

    companion object {
        /** An id is a name on this phone's disk too: nothing else is ever taken for one. */
        val ID = Regex("^file_[0-9a-f]{64}$")
        private val MADE_PICTURE = Regex("^(?:life:)?file:(file_[0-9a-f]{64})(?:#.*)?$")
        private val PICTURE_SIZE = Regex("#(\\d{1,6})x(\\d{1,6})$")
        private val CARD_REF = Regex("^[A-Za-z0-9._-]+$")
        private val SHA256_HEX = Regex("^[0-9a-fA-F]{64}$")

        /** The kept picture a `life:file:file_<64 hex>` ref names (`ThreadFile.madePicture` in Swift); null otherwise. */
        fun madePicture(ref: String): ThreadFile? {
            val match = MADE_PICTURE.matchEntire(ref) ?: return null
            return ThreadFile(id = match.groupValues[1], name = "picture", type = "image/*")
        }

        /** Optional `#WxH` dimensions on a made-picture ref. */
        fun pictureSize(ref: String): Pair<Int, Int>? {
            val match = PICTURE_SIZE.find(ref) ?: return null
            val w = match.groupValues[1].toIntOrNull() ?: return null
            val h = match.groupValues[2].toIntOrNull() ?: return null
            return if (w > 0 && h > 0) w to h else null
        }

        fun isSafeCardRef(card: String): Boolean = card.isNotEmpty() && !card.contains("..") && CARD_REF.matches(card)
        fun isSha256Hex(sha: String): Boolean = SHA256_HEX.matches(sha)
    }
}

/** Sends the bytes of `file`, never held in memory; `sent` hears how many went. Life's id for them, which his ask
 * names. The same bytes sent twice are one file there. */
suspend fun LifeAPI.uploadFile(file: File, type: String, sent: (Long) -> Unit = {}): String =
    exchange("/files", { post(FileBody(file, type.toMediaType(), sent)) }) {
        LifeAPI.json.decodeFromString<Uploaded>(it.body.string()).id.also { id -> require(ThreadFile.ID.matches(id)) }
    }

/** Reads the file `id` of his thread into `to`, whole or not at all. */
suspend fun LifeAPI.readFile(id: String, to: File) = download("/files/$id", to)

/** Reads the notification sound `id` (`GET /notification-sounds/<id>`) into `to`, whole or not at all. */
suspend fun LifeAPI.readNotificationSound(id: String, to: File) = download("/notification-sounds/$id", to)

private suspend fun LifeAPI.download(path: String, to: File) {
    val part = File(to.path + ".part")
    try {
        exchange(path, { get() }) { answer -> part.sink().buffer().use { it.writeAll(answer.body.source()) } }
        if (!part.renameTo(to)) throw LifeError.Failed("This phone could not keep the file.")
    } finally {
        part.delete()
    }
}

/** Reads bytes of a kept file (`GET /files/<id>`), validating its id first. */
suspend fun LifeAPI.readFileBytes(id: String): ByteArray {
    if (!ThreadFile.ID.matches(id)) throw LifeError.Failed("Life couldn’t open this file.")
    return exchange("/files/$id", { get() }) { it.body.bytes() }
}

/** Reads bytes of a draft attachment (`GET /files/<card>/<index>`). */
suspend fun LifeAPI.readDraftFileBytes(card: String, index: Int, thumb: Boolean = false): ByteArray {
    if (!ThreadFile.isSafeCardRef(card) || index < 0) throw LifeError.Failed("Life couldn’t open this file.")
    val query = if (thumb) "?form=thumb" else ""
    return exchange("/files/$card/$index$query", { get() }) { it.body.bytes() }
}

/** Reads bytes of a bound review/proof file (`GET /files/<card>/review/<index>`) and verifies its SHA-256 digest. */
suspend fun LifeAPI.readReviewFileBytes(card: String, index: Int, expectedSha256: String, thumb: Boolean = false): ByteArray {
    if (!ThreadFile.isSafeCardRef(card) || index < 0 || !ThreadFile.isSha256Hex(expectedSha256)) {
        throw LifeError.Failed("Life couldn’t open this file.")
    }
    val query = if (thumb) "?form=thumb" else ""
    val bytes = exchange("/files/$card/review/$index$query", { get() }) { it.body.bytes() }
    if (!sha256Matches(bytes, expectedSha256)) {
        throw LifeError.Failed("This file doesn’t match the one bound to this request.")
    }
    return bytes
}

internal fun sha256Matches(bytes: ByteArray, expectedHex: String): Boolean {
    if (!ThreadFile.isSha256Hex(expectedHex)) return false
    return sha256Hex(bytes).equals(expectedHex, ignoreCase = true)
}

/** The form a chat message's file is served in (`GET /chat-files/<token>?form=`, `chat-files-routes.ts`). */
enum class ChatFileForm(val wire: String) {
    THUMB("thumb"), FULL("full"), PLAYABLE("playable"), LOTTIE("lottie"),
}

/** A sealed chat file token (`core/chat-file-token.ts`): validated before entering a URL or cache lookup. */
val CHAT_FILE_TOKEN = Regex("^cf_[A-Za-z0-9_-]+$")

/** Reads a chat file's bytes in `form`. Rejects any token that is not a plain `cf_` base64url token. */
suspend fun LifeAPI.readChatFileBytes(token: String, form: ChatFileForm): ByteArray {
    if (!CHAT_FILE_TOKEN.matches(token)) throw LifeError.Failed("Life couldn’t open this file.")
    return exchange("/chat-files/$token?form=${form.wire}", { get() }) { it.body.bytes() }
}

/** Reads a chat file in `form` into `to`, whole or not at all. Rejects any token that is not a plain `cf_` base64url token. */
suspend fun LifeAPI.readChatFile(token: String, form: ChatFileForm, to: File) {
    if (!CHAT_FILE_TOKEN.matches(token)) throw LifeError.Failed("Life couldn’t open this file.")
    val part = File(to.path + ".part")
    try {
        exchange("/chat-files/$token?form=${form.wire}", { get() }) { answer ->
            part.sink().buffer().use { it.writeAll(answer.body.source()) }
        }
        if (!part.renameTo(to)) throw LifeError.Failed("This phone could not keep the file.")
    } finally {
        part.delete()
    }
}

@Serializable private class Uploaded(val id: String)

private class FileBody(private val file: File, private val type: MediaType, private val sent: (Long) -> Unit) : RequestBody() {
    override fun contentType() = type
    override fun contentLength() = file.length()
    override fun writeTo(sink: BufferedSink) = file.source().use { source ->
        var total = 0L
        while (true) {
            val read = source.read(sink.buffer, PIECE)
            if (read < 0) break
            sink.flush()
            total += read
            sent(total)
        }
    }

    private companion object { const val PIECE = 64L * 1024 }
}

/** `GET /plugin-chat/files/:id`: downloads one file of the current side chat to `to`, whole or not at all. */
suspend fun LifeAPI.readPluginChatFile(id: String, to: File) {
    val safeId = id.trim()
    if (safeId.isEmpty() || safeId.contains('/') || safeId.contains('\\') || safeId.contains("..")) {
        throw LifeError.Failed("Life couldn’t open this file.")
    }
    val encoded = URLEncoder.encode(safeId, "UTF-8").replace("+", "%20")
    to.parentFile?.mkdirs()
    val part = File(to.path + ".part")
    try {
        exchange("/plugin-chat/files/$encoded", { get() }) { answer ->
            part.sink().buffer().use { it.writeAll(answer.body.source()) }
        }
        if (!part.renameTo(to)) throw LifeError.Failed("This phone could not keep the file.")
    } finally {
        part.delete()
    }
}
