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
