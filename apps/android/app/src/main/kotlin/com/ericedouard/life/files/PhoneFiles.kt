package com.ericedouard.life.files

import com.ericedouard.life.answers.wireJson
import com.ericedouard.life.connector.ThreadFile
import java.io.File
import kotlinx.serialization.Serializable

/** What a file kept on this phone is, beside its bytes. `subject`: the field it waits in (a card's ref; empty: the
 * thread). `sent`: what Life calls it once it has it, since `sentAt` (epoch milliseconds). */
@Serializable
data class FileAbout(val name: String, val type: String, val subject: String = "", val sent: String? = null, val sentAt: Long = 0)

/** One file on this phone's disk: a folder of its own, its bytes under a fixed name. The name another app gave it is
 * only words here, never a path. */
class FileItem(val folder: File) {
    val bytes = File(folder, "bytes")
    private val about = File(folder, "about.json")

    fun read(): FileAbout? = runCatching { wireJson.decodeFromString<FileAbout>(about.readText()) }.getOrNull()

    fun write(says: FileAbout) {
        // Replaced whole or not at all.
        val next = File(folder, "about.next")
        next.writeText(wireJson.encodeToString(says))
        check(next.renameTo(about)) { "not kept" }
    }

    companion object {
        /** The whole items of `home`, in the order they came. */
        fun all(home: File): List<FileItem> = home.listFiles().orEmpty().sortedBy { it.name }.map(::FileItem)

        /** A folder's name that sorts by when it came. */
        fun name(at: Long, index: Int) = "%013d-%04d".format(java.util.Locale.ROOT, at, index)
    }
}

/**
 * The files of his asks on this phone, a folder per pairing: `waiting` in a field's tray until he sends them, and the
 * copies of those `sent`, which the system may clear and Life gives again. Those of another pairing are never read, and
 * go as it does; `isUnread`: there is a pairing, and the phone cannot read which now.
 */
class PhoneFiles(
    private val waiting: File, private val sent: File, private val isUnread: () -> Boolean = { false }, private val current: () -> String?,
) {
    fun waiting(pairingId: String): File = File(waiting, pairingId)

    /** Where the copy of `file` is, or would be. Null: Life gave no id a file can have. */
    fun sent(pairingId: String, file: ThreadFile): File? =
        if (ThreadFile.ID.matches(file.id)) File(File(sent, pairingId).apply { mkdirs() }, file.id) else null

    /** Deletes the copies his thread shows no more: what he deletes goes here too. */
    fun keepSent(pairingId: String, ids: Set<String>) {
        File(sent, pairingId).listFiles()?.filter { it.name.removeSuffix(".part") !in ids }?.forEach { it.delete() }
    }

    fun dropOthers() {
        val kept = current()
        if (kept == null && isUnread()) return
        for (home in listOf(waiting, sent)) home.listFiles()?.filter { it.name != kept }?.forEach { it.deleteRecursively() }
    }
}
