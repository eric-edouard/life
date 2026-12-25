package com.ericedouard.life.share

import androidx.compose.foundation.text.input.TextFieldState
import com.ericedouard.life.files.FileItem
import com.ericedouard.life.pairing.PairOffer
import com.ericedouard.life.pairing.PairingStatus
import com.ericedouard.life.thread.add
import java.io.File
import java.io.IOException
import java.util.UUID

/** What he shared to Life from another app, waiting for the thread's field (the iPhone's `SharedInbox`): one folder a
 * share, kept whether or not the phone is paired. Written under a hidden name and renamed once whole, it is never seen
 * half; it goes once the field holds it. Nothing here sends. */
class SharedInbox(private val folder: File) {
    class Share internal constructor(internal val folder: File, val words: String?, val files: List<FileItem>)

    init {
        // Cut as they came, by the app's end: their app's leave to read them ended too.
        folder.listFiles()?.filter { it.name.startsWith(".") }?.forEach { it.deleteRecursively() }
    }

    /** Kept, or false: this phone could not. `copy` puts its files in the folder it is given; with none there
     * and no words, nothing is kept. */
    suspend fun add(words: String?, now: Long = System.currentTimeMillis(), copy: suspend (File) -> Unit = {}): Boolean {
        // By time first, so the oldest share is taken first.
        val id = "$now-${UUID.randomUUID()}"
        val hidden = File(folder, ".$id")
        return try {
            if (!hidden.mkdirs()) return false
            words?.trim()?.let { File(hidden, WORDS).writeText(it) }
            val files = File(hidden, FILES)
            copy(files)
            if (words == null && files.list().isNullOrEmpty()) true else hidden.renameTo(File(folder, id))
        } catch (_: IOException) {
            false
        } finally {
            hidden.deleteRecursively()
        }
    }

    /** The whole shares, oldest first. */
    fun waiting(): List<Share> = folder.listFiles().orEmpty().filter { !it.name.startsWith(".") }.sortedBy { it.name }
        .map { Share(it, runCatching { File(it, WORDS).readText() }.getOrNull(), FileItem.all(File(it, FILES))) }

    /** Every share goes to `field`, and from here once `keep` put the field's words on disk and `put` moved its files: a
     * crash in between loses nothing, and `add` never doubles it. */
    fun moveTo(field: TextFieldState, keep: () -> Boolean, put: (List<FileItem>) -> Boolean) {
        for (share in waiting()) {
            share.words?.let(field::add)
            if (!keep() || !put(share.files)) return
            share.folder.deleteRecursively()
        }
    }

    private companion object {
        const val WORDS = "words.txt"
        const val FILES = "files"
    }
}

/** Whether the thread's field can take what he shared. Not over setup, while a pairing link is on its page (even one
 * that ended: "Try again" there reads his thread anew, which empties every field), or while wording edits are half typed. */
fun canTakeShares(status: PairingStatus, isSettingUp: Boolean, offer: PairOffer?, hasUnsavedEdit: Boolean = false) =
    status.life != null && !isSettingUp && offer == null && !hasUnsavedEdit
