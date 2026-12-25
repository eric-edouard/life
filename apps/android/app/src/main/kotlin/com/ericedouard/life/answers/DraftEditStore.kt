package com.ericedouard.life.answers

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import java.util.UUID

/** Metadata for a draft hand edit (`DraftEdit`, `DraftEdit.swift`). */
data class DraftEdit(
    val ref: String,
    val title: String,
    val matter: String?,
    val original: List<String>,
    val cardVersion: String? = null,
    val bubble: Int = 0,
) {
    val bubbleCount: Int get() = original.size.coerceAtLeast(1)
}

/** Snapshot of an in-progress or submitted hand edit across all bubbles (`DraftEditSubmission`). */
data class DraftEditSubmission(
    val sessionId: String,
    val edit: DraftEdit,
    val words: List<String>,
) {
    /** Trimmed words for every bubble; null while any bubble is blank/whitespace. */
    val going: List<String>?
        get() {
            if (words.isEmpty()) return null
            val trimmed = words.map { it.trim() }
            return if (trimmed.any { it.isEmpty() }) null else trimmed
        }

    val isComplete: Boolean get() = going != null

    /** Indices of bubbles whose trimmed text changed relative to `edit.original`. */
    val changed: List<Int>
        get() = words.indices.filter { i ->
            i !in edit.original.indices || words[i].trim() != edit.original[i].trim()
        }

    /** Changed bubbles only, ready for `AnswerRequest.editing(...)`; null if incomplete or nothing changed. */
    fun toAnswerRequest(): AnswerRequest? {
        val trimmed = going ?: return null
        val changedBubbles = changed.map { i -> AnswerRequest.Edit.Bubble(i = i, text = trimmed[i]) }
        if (changedBubbles.isEmpty()) return null
        return AnswerRequest.editing(edit.ref, changedBubbles, edit.cardVersion)
    }
}

/**
 * Shared state machine for hand-editing draft bubbles across card, matter, and chat (`ThreadRequests` + `MatterHoldLease`,
 * Order T5: A154, A155, A161, A162, A263).
 *
 * Guarantees:
 * - One active draft edit at a time; switching to another draft sets the first one's words aside.
 * - Moving between bubbles keeps edits and restores any emptied bubble to its original text.
 * - Done saves only changed bubbles without sending; ✕ undoes only the active bubble.
 * - A new server `cardVersion` arriving while editing NEVER replaces words the owner typed.
 * - Every exit path (Done, ✕, back/leave view, background/ON_STOP, new pairing) releases the matter hold lease.
 */
class DraftEditStore(
    private val lease: MatterHoldLease? = null,
    private val pairing: () -> String? = { null },
) {
    private class Active(
        val sessionId: String,
        var edit: DraftEdit,
        val words: MutableList<String>,
        val userEdited: MutableSet<Int> = mutableSetOf(),
        var leaseTake: MatterHoldLease.Take? = null,
        var saving: Boolean = false,
        var savedMadeVersion: String? = null,
        var isSetAside: Boolean = false,
    )

    private var activeRef by mutableStateOf<String?>(null)
    private var revision by mutableStateOf(0)
    private val sessions = mutableMapOf<String, Active>()

    /** Current active edit (read in Compose to trigger recomposition on any edit state change). */
    fun activeEdit(): DraftEdit? {
        revision // subscribe
        val ref = activeRef ?: return null
        return sessions[ref]?.takeUnless { it.isSetAside || it.saving }?.edit
    }

    fun activeWords(): String {
        revision
        val session = activeSession() ?: return ""
        return session.words.getOrElse(session.edit.bubble) { "" }
    }

    fun isEditing(ref: String): Boolean {
        revision
        return activeRef == ref && sessions[ref]?.let { !it.isSetAside && !it.saving } == true
    }

    fun isSavingEdit(ref: String, cardVersion: String?): Boolean {
        revision
        val session = sessions[ref] ?: return false
        return session.saving && session.edit.cardVersion == cardVersion
    }

    /** Overlay words to show on a draft while editing or while its save is settling before the new version lands. */
    fun editedWords(ref: String, cardVersion: String?): List<String>? {
        revision
        val session = sessions[ref] ?: return null
        if (session.saving) {
            return if (session.edit.cardVersion == cardVersion) session.words.toList() else null
        }
        return if (activeRef == ref && !session.isSetAside) session.words.toList() else null
    }

    /** Opens (or resumes) editing `edit`, setting any other active draft's words aside. */
    fun begin(edit: DraftEdit) {
        val currentRef = activeRef
        if (currentRef != null && currentRef != edit.ref) {
            val previous = sessions[currentRef]
            if (previous != null) {
                restoreEmptied(previous)
                previous.isSetAside = true
                if (!previous.saving) releaseLease(previous)
            }
        }
        val existing = sessions[edit.ref]
        val clampedBubble = edit.bubble.coerceIn(0, (edit.bubbleCount - 1).coerceAtLeast(0))
        val session = if (existing != null) {
            applyServerUpdate(existing, edit.original, edit.cardVersion)
            existing.edit = existing.edit.copy(bubble = clampedBubble, title = edit.title)
            existing.isSetAside = false
            existing.saving = false
            existing
        } else {
            val initial = if (edit.original.isEmpty()) mutableListOf("") else edit.original.toMutableList()
            Active(
                sessionId = UUID.randomUUID().toString(),
                edit = edit.copy(bubble = clampedBubble),
                words = initial,
            ).also { sessions[edit.ref] = it }
        }
        activeRef = edit.ref
        acquireLease(session)
        bump()
    }

    /** Updates text for the active bubble. */
    fun setWords(text: String) {
        val session = activeSession() ?: return
        val i = session.edit.bubble
        if (i !in session.words.indices) return
        session.words[i] = text
        session.userEdited += i
        bump()
    }

    /** Moves focus to `index`, restoring any emptied bubble left behind. */
    fun selectBubble(index: Int) {
        val session = activeSession() ?: return
        if (index !in session.words.indices || index == session.edit.bubble) return
        restoreEmptied(session)
        session.edit = session.edit.copy(bubble = index)
        bump()
    }

    /** Snapshot of the current active edit without committing or closing. */
    fun captureSubmission(): DraftEditSubmission? {
        val session = activeSession() ?: return null
        return DraftEditSubmission(session.sessionId, session.edit, session.words.toList())
    }

    /**
     * Done: validates all bubbles are non-blank, marks saving, hands back the matter lease, and returns the
     * `AnswerRequest.editing(...)` (or null if blank or unchanged; unchanged cleanly closes editing and releases lease).
     */
    fun commit(): DraftEditSubmission? {
        val session = activeSession() ?: return null
        val submission = DraftEditSubmission(session.sessionId, session.edit, session.words.toList())
        if (!submission.isComplete) return null
        if (submission.changed.isEmpty()) {
            finishSession(session.edit.ref, remove = true)
            return null
        }
        session.saving = true
        session.savedMadeVersion = null
        activeRef = null
        releaseLease(session)
        bump()
        return submission
    }

    /** ✕: restores only the active bubble. Closes editing and releases lease only when no other bubbles remain changed. */
    fun undoBubble() {
        val session = activeSession() ?: return
        val i = session.edit.bubble
        if (i in session.edit.original.indices) {
            session.words[i] = session.edit.original[i]
            session.userEdited -= i
        }
        val stillChanged = session.words.indices.any { idx ->
            idx !in session.edit.original.indices || session.words[idx].trim() != session.edit.original[idx].trim()
        }
        if (!stillChanged) {
            finishSession(session.edit.ref, remove = true)
        } else {
            bump()
        }
    }

    /** Leaves the editor (back / close button / leaving screen): restores emptied bubbles, keeps edits aside, releases lease. */
    fun cancel() {
        val ref = activeRef ?: return
        val session = sessions[ref] ?: return
        restoreEmptied(session)
        session.isSetAside = true
        activeRef = null
        releaseLease(session)
        bump()
    }

    /** App went to background (`ON_STOP`): releases every active matter lease without discarding typed words. */
    fun onBackground() {
        val ref = activeRef
        if (ref != null) {
            sessions[ref]?.let { session ->
                restoreEmptied(session)
                session.isSetAside = true
                releaseLease(session)
            }
            activeRef = null
            bump()
        } else {
            sessions.values.filter { it.leaseTake != null }.forEach(::releaseLease)
        }
    }

    /** Trash tapped: closes editor while preserving words for Undo. */
    fun setAside(ref: String) {
        val session = sessions[ref] ?: return
        restoreEmptied(session)
        session.isSetAside = true
        if (activeRef == ref) activeRef = null
        releaseLease(session)
        bump()
    }

    /** Discard finished (or card closed permanently): drops saved/in-progress edit words and releases lease. */
    fun forget(ref: String) {
        finishSession(ref, remove = true)
    }

    /** Server confirmed or refused the save for `ref`. */
    fun saveSettled(ref: String, isTaken: Boolean, madeVersion: String? = null) {
        val session = sessions[ref] ?: return
        if (isTaken) {
            session.savedMadeVersion = madeVersion
            bump()
        } else {
            session.saving = false
            session.savedMadeVersion = null
            session.isSetAside = false
            // If another draft isn't already open in the field, reopen this edit with the owner's words.
            if (activeRef == null) activeRef = ref
            bump()
        }
    }

    /**
     * New server read of `ref` arrived:
     * - If a save already produced `cardVersion`, forget the edit cleanly.
     * - If actively editing (or set aside / refused), NEVER overwrite words the owner changed!
     *   Update `cardVersion` and unchanged bubble bases so Done targets the latest version.
     */
    fun draftShown(ref: String, words: List<String>, cardVersion: String?) {
        val session = sessions[ref] ?: return
        if (session.saving && cardVersion != null && (cardVersion == session.savedMadeVersion || cardVersion != session.edit.cardVersion)) {
            finishSession(ref, remove = true)
            return
        }
        if (applyServerUpdate(session, words, cardVersion)) {
            bump()
        }
    }

    /** New pairing or unpair: drop all edits and cancel every lease take/release. */
    fun startOver() {
        activeRef = null
        sessions.clear()
        lease?.startOver()
        bump()
    }

    private fun activeSession(): Active? {
        val ref = activeRef ?: return null
        return sessions[ref]?.takeUnless { it.isSetAside || it.saving }
    }

    private fun restoreEmptied(session: Active) {
        for (i in session.words.indices) {
            if (session.words[i].isBlank() && i in session.edit.original.indices) {
                session.words[i] = session.edit.original[i]
                session.userEdited -= i
            }
        }
    }

    private fun applyServerUpdate(session: Active, serverWords: List<String>, cardVersion: String?): Boolean {
        if (serverWords.isEmpty()) return false
        var changed = false
        if (cardVersion != null && cardVersion != session.edit.cardVersion) {
            session.edit = session.edit.copy(cardVersion = cardVersion)
            changed = true
        }
        val nextOriginal = serverWords.toList()
        if (nextOriginal != session.edit.original) {
            session.edit = session.edit.copy(original = nextOriginal)
            while (session.words.size < nextOriginal.size) {
                session.words.add(nextOriginal[session.words.size])
            }
            for (i in nextOriginal.indices) {
                if (i !in session.userEdited) {
                    session.words[i] = nextOriginal[i]
                }
            }
            if (session.words.size > nextOriginal.size) {
                val kept = session.words.take(nextOriginal.size).toMutableList()
                session.words.clear()
                session.words.addAll(kept)
                session.userEdited.removeAll { it >= nextOriginal.size }
            }
            if (session.edit.bubble >= session.words.size) {
                session.edit = session.edit.copy(bubble = (session.words.size - 1).coerceAtLeast(0))
            }
            changed = true
        }
        return changed
    }

    private fun acquireLease(session: Active) {
        val matter = session.edit.matter ?: return
        val holder = lease ?: return
        val activePairing = pairing()
        val reused = holder.reuse(matter, activePairing)
        if (reused != null) {
            session.leaseTake = reused
            return
        }
        session.leaseTake = holder.take(matter, activePairing) { token ->
            val current = sessions[session.edit.ref]
            current != null && !current.isSetAside && !current.saving && current.leaseTake?.token == token
        }
    }

    private fun releaseLease(session: Active) {
        val matter = session.edit.matter ?: return
        val holder = lease ?: return
        val take = session.leaseTake ?: return
        session.leaseTake = null
        holder.release(take, matter) {
            sessions.values.any { it !== session && it.edit.matter == matter && it.leaseTake?.token == take.token }
        }
    }

    private fun finishSession(ref: String, remove: Boolean) {
        val session = if (remove) sessions.remove(ref) else sessions[ref]
        if (session != null) releaseLease(session)
        if (activeRef == ref) activeRef = null
        bump()
    }

    private fun bump() {
        revision += 1
    }
}
