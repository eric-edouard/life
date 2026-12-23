package com.ericedouard.life.share

import androidx.compose.foundation.text.input.TextFieldState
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
    class Share internal constructor(internal val folder: File, val words: String)

    init {
        // Half-written as the app ended.
        folder.listFiles()?.filter { it.name.startsWith(".") }?.forEach { it.deleteRecursively() }
    }

    /** Kept, or false: this phone could not. */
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

    /** Every share goes to `field`, and from here once `keep` put the field's words on disk: a crash in between loses
     * nothing, and `add` never doubles it. */
    fun moveTo(field: TextFieldState, keep: () -> Boolean) {
        for (share in waiting()) {
            field.add(share.words)
            if (!keep()) return
            share.folder.deleteRecursively()
        }
    }

    private companion object { const val WORDS = "words.txt" }
}

/** Whether the thread's field can take what he shared. Not over setup, and not while a pairing link is on its page, even
 * one that ended: "Try again" there reads his thread anew, which empties every field. */
fun canTakeShares(status: PairingStatus, isSettingUp: Boolean, offer: PairOffer?) = status.life != null && !isSettingUp && offer == null
