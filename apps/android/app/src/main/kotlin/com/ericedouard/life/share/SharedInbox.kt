package com.ericedouard.life.share

import java.io.File
import java.io.IOException
import java.util.UUID

/** What he shared to Life from another app, waiting for the thread's field (the iPhone's `SharedInbox`): one folder a
 * share, kept whether or not the phone is paired. Written under a hidden name and renamed once whole, it is never seen
 * half; it goes once the field holds it. Nothing here sends. */
class SharedInbox(private val folder: File) {
    class Share internal constructor(internal val folder: File, val words: String)

    /** Kept, or false: this phone has no room for it. */
    fun add(words: String, now: Long = System.currentTimeMillis()): Boolean {
        // By time first, so the oldest share is taken first.
        val id = "$now-${UUID.randomUUID()}"
        val hidden = File(folder, ".$id")
        return try {
            if (!hidden.mkdirs()) return false
            File(hidden, WORDS).writeText(words.trim())
            hidden.renameTo(File(folder, id))
        } catch (_: IOException) {
            false
        } finally {
            hidden.deleteRecursively()
        }
    }

    /** The whole shares, oldest first. */
    fun waiting(): List<Share> = folder.listFiles().orEmpty().filter { !it.name.startsWith(".") }.sortedBy { it.name }
        .mapNotNull { share -> runCatching { Share(share, File(share, WORDS).readText()) }.getOrNull() }

    fun remove(share: Share) {
        share.folder.deleteRecursively()
    }

    private companion object { const val WORDS = "words.txt" }
}
