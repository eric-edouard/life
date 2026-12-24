package com.ericedouard.life.messaging

import com.ericedouard.life.connector.PageChat
import com.ericedouard.life.connector.ThreadFile

/**
 * Pure rules for attaching files in a chat composer (A244) and prefetching the newest chats (A237).
 * Zero Android imports so every rule is verified by pure JVM unit tests.
 */
object ChatFiles {
    /** Distinct `FileTray` subject key per chat target (never collides with Ask Life `""` or card refs). */
    fun subjectFor(target: ChatPageTarget): String = when (target) {
        is ChatPageTarget.Chat -> "chat:${target.ref.description}"
        is ChatPageTarget.Person -> "chat:${target.person}"
    }

    /**
     * Shows `+` before the page loads (`chat == null`) so late arrival never shifts words;
     * once loaded, matches the target chat's `takes.file` capability.
     */
    fun canAttach(chat: PageChat?, into: ChatRef?): Boolean {
        if (chat == null) return true
        if (into == null) return false
        return chat.takesFor(into.description)?.file == true
    }

    /**
     * Returns all ready `ThreadFile`s to attach on Send, or `null` while ANY tray upload is still running or failed.
     * Send MUST wait for every upload and never drop a failed attachment silently.
     */
    fun readyFiles(traySent: List<ThreadFile?>, returnedFiles: List<ThreadFile>): List<ThreadFile>? {
        if (traySent.any { it == null }) return null
        return returnedFiles + traySent.filterNotNull()
    }

    /** Removes a single returned `ThreadFile` chip from `slot` without losing typed words or other files. */
    fun removeReturnedFile(
        slot: ComposerStore.Slot<ThreadFile>,
        file: ThreadFile,
    ): ComposerStore.Slot<ThreadFile> = slot.copy(attachments = slot.attachments.filterNot { it == file })
}

/** Number of newest chats read ahead on list refresh without marking them read (`MessagingStore.swift:127`). */
const val CHAT_PREFETCH_COUNT = 6

/** Picks up to `limit` newest chat rows that still need a background prefetch read. */
fun <T> selectPrefetchRows(
    rows: List<T>,
    limit: Int = CHAT_PREFETCH_COUNT,
    needsPrefetch: (T) -> Boolean,
): List<T> = rows.take(limit).filter(needsPrefetch)
