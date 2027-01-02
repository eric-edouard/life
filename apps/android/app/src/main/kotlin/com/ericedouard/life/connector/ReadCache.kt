package com.ericedouard.life.connector

import java.io.File

/**
 * The last answer of each read worth showing before Life answers again, or while it can't: as Life wrote it, in the
 * app's private files, per pairing. `current` is the pairing held now: another's is never read, written or kept.
 * `isUnread`: there is one, and the phone cannot read which now.
 */
class ReadCache(private val dir: File, private val isUnread: () -> Boolean = { false }, private val current: () -> String?) {
    @Synchronized fun read(pairingId: String, name: String): String? =
        if (pairingId != current()) null else runCatching { File(File(dir, pairingId), name).readText() }.getOrNull()

    /** Replaced whole or not at all. A full disk keeps the last one: this is a copy, never the only one. */
    @Synchronized fun write(pairingId: String, name: String, text: String) {
        if (pairingId != current()) return
        val folder = File(dir, pairingId)
        val next = File(folder, "$name.next")
        runCatching {
            folder.mkdirs()
            next.writeText(text)
            next.renameTo(File(folder, name))
        }.onFailure { next.delete() }
    }

    /** Clears the current pairing's cached files (used when ending temporary reveal or hiding content). */
    @Synchronized fun clear() {
        val kept = current() ?: return
        runCatching { File(dir, kept).deleteRecursively() }
    }

    /** Clears only the current pairing's cached files matching [prefix]. */
    @Synchronized fun clearPrefix(prefix: String) {
        val kept = current() ?: return
        runCatching {
            File(dir, kept).listFiles()?.filter { it.name.startsWith(prefix) }?.forEach { it.delete() }
        }
    }

    /** Deletes what other pairings left; not paired, everything. A pairing unread is not none: nothing goes. */
    @Synchronized fun dropOthers() {
        val kept = current()
        if (kept == null && isUnread()) return
        dir.listFiles()?.filter { it.name != kept }?.forEach { it.deleteRecursively() }
    }
}
