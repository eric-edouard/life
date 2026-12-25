package com.ericedouard.life.connector

import java.io.File
import kotlinx.serialization.Serializable
import okhttp3.MediaType
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.RequestBody
import okio.BufferedSink
import okio.buffer
import okio.sink
import okio.source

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

        /** The file a `pictures` ref names when it is a picture an agent made (`A086`); null for any other ref. */
        fun madePicture(ref: String): ThreadFile? {
            val id = MADE_PICTURE.matchEntire(ref)?.groupValues?.get(1) ?: return null
            return ThreadFile(id = id, name = "picture", type = "image/*")
        }

        /** The size Life wrote after a made picture's ref (`#1536x1024`), so its tile never moves while loading. */
        fun pictureSize(ref: String): Pair<Int, Int>? {
            val match = PICTURE_SIZE.find(ref) ?: return null
            val width = match.groupValues[1].toIntOrNull()?.takeIf { it > 0 } ?: return null
            val height = match.groupValues[2].toIntOrNull()?.takeIf { it > 0 } ?: return null
            return width to height
        }
    }
}

/** Sends the bytes of `file`, never held in memory; `sent` hears how many went. Life's id for them, which his ask
 * names. The same bytes sent twice are one file there. */
suspend fun LifeAPI.uploadFile(file: File, type: String, sent: (Long) -> Unit = {}): String =
    exchange("/files", { post(FileBody(file, type.toMediaType(), sent)) }) {
        LifeAPI.json.decodeFromString<Uploaded>(it.body.string()).id.also { id -> require(ThreadFile.ID.matches(id)) }
    }

/** Reads the file `id` of his thread into `to`, whole or not at all. */
suspend fun LifeAPI.readFile(id: String, to: File) {
    val part = File(to.path + ".part")
    try {
        exchange("/files/$id", { get() }) { answer -> part.sink().buffer().use { it.writeAll(answer.body.source()) } }
        if (!part.renameTo(to)) throw LifeError.Failed("This phone could not keep the file.")
    } finally {
        part.delete()
    }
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
