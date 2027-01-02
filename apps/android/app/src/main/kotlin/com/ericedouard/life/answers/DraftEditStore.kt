package com.ericedouard.life.answers

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue

/** The same field owns typing and delayed dictation, even while another option is open. */
data class CardAnswer(
    val ref: String, val cardVersion: String?, val option: String?, val label: String, val title: String,
    val matter: String?, val naming: Boolean = false,
) {
    val target = answerPrefix(ref, cardVersion) + "${option?.length}:$option"
}

private fun answerPrefix(ref: String, version: String?) = "answer:$ref:${version?.length}:$version:"

/** Metadata for a draft hand edit (`DraftEdit`, `DraftEdit.swift`). */
data class DraftEdit(
    val ref: String,
    val matter: String?,
    val original: List<String>,
    val cardVersion: String? = null,
    val bubble: Int = 0,
) {
    val bubbleCount: Int get() = original.size.coerceAtLeast(1)
}

/** Snapshot of an in-progress or submitted hand edit across all bubbles (`DraftEditSubmission`). */
data class DraftEditSubmission(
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
    private val onDropAnswerTargets: ((String) -> Boolean) -> Unit = {},
    /** Every answer target starting with the first is now the same one starting with the second. */
    private val onMoveAnswerTargets: (from: String, to: String) -> Unit = { _, _ -> },
) {
    var answer by mutableStateOf<CardAnswer?>(null)
        private set
    private val answerWords = mutableStateMapOf<String, String>()
    fun answerWords(target: String): String = answerWords[target].orEmpty()
    fun setAnswerWords(target: String, words: String) {
        if (words.isEmpty()) answerWords.remove(target) else answerWords[target] = words
    }
    fun openAnswer(next: CardAnswer) {
        cancel()
        closeChange()
        answer = next
    }
    fun closeAnswer(sent: Boolean = false) {
        if (sent) answer?.let {
            answerWords.remove(it.target)
            onDropAnswerTargets { key -> key == it.target }
        }
        answer = null
    }
    /** `hasCalendar`: its event has one now. Any other change while he was choosing keeps his words with the old version. */
    fun cardVersionChanged(ref: String, version: String?, hasCalendar: Boolean = false) {
        answer?.let { if (it.ref == ref && (version == null || it.cardVersion != version)) closeAnswer() }
        if (version == null) return
        if (calendarMoves[ref]?.second != answerPrefix(ref, version)) calendarMoves.remove(ref)
        val left = calendarSteps[ref] ?: return
        if (version == left) return
        calendarSteps.remove(ref)
        if (!hasCalendar) return
        val (old, new) = answerPrefix(ref, left) to answerPrefix(ref, version)
        answerWords.keys.filter { it.startsWith(old) }.forEach { key ->
            answerWords.remove(key)?.let { answerWords[new + key.removePrefix(old)] = it }
        }
        onMoveAnswerTargets(old, new)
        calendarMoves[ref] = old to new
    }

    /** Where words said for `target` go now: a dictation may be written after the calendar's choice changed the card. */
    fun currentAnswerTarget(target: String): String =
        calendarMoves.values.firstOrNull { target.startsWith(it.first) }?.let { it.second + target.removePrefix(it.first) } ?: target

    /** The target `target` had before its calendar's choice: a recording that failed then waits under it. */
    fun earlierAnswerTarget(target: String): String? =
        calendarMoves.values.firstOrNull { target.startsWith(it.second) }?.let { it.first + target.removePrefix(it.second) }

    /** Once Life took his answer, words still being written never wait there for his Undo, which opens the same version. */
    fun answerEnded(request: AnswerRequest, state: ActionState) {
        if (!request.leavesOpen && state.isConfirmed(isSend = false)) calendarMoves.remove(request.ref)
    }

    /** What a calendar's choice moved, by card, until the card is answered or changes again. */
    private val calendarMoves = mutableMapOf<String, Pair<String, String>>()

    /** The version of each card he left to choose its calendar: his words for it follow to the next one. */
    private val calendarSteps = mutableMapOf<String, String>()
    fun choosesCalendar(ref: String, version: String?) {
        if (version != null) calendarSteps[ref] = version
    }

    private class Active(
        var edit: DraftEdit,
        val words: MutableList<String>,
        val userEdited: MutableSet<Int> = mutableSetOf(),
        var leaseTake: MatterHoldLease.Take? = null,
        var saving: Boolean = false,
        var savedTaken: Boolean = false,
        var savedReplaced: Boolean = false,
        var savedMadeVersion: String? = null,
        var isSetAside: Boolean = false,
    )

    /** The draft he is asking Life to change ("What should Life change?"); never open beside a hand edit. */
    var changingRef by mutableStateOf<String?>(null)
        private set
    /** What he wrote there, by draft: kept until it is asked or the draft goes. */
    private val changeWords = mutableStateMapOf<String, String>()
    fun changeWords(ref: String): String = changeWords[ref].orEmpty()
    fun setChangeWords(ref: String, words: String) {
        if (words.isEmpty()) changeWords.remove(ref) else changeWords[ref] = words
    }
    fun beginChange(ref: String, words: String? = null) {
        cancel()
        closeAnswer()
        words?.let { setChangeWords(ref, it) }
        changingRef = ref
    }
    fun closeChange(asked: Boolean = false) {
        if (asked) changingRef?.let(changeWords::remove)
        changingRef = null
    }

    /**
     * The draft `ref` went (sent, removed, replaced by another card): its edit closes for good. Returns what he had written
     * in it, for him to copy; null when he had changed nothing, or a save of it is on its way.
     */
    fun takeGone(ref: String): String? {
        val asked = changeWords.remove(ref)
        if (changingRef == ref) changingRef = null
        val session = sessions[ref]?.takeUnless { it.saving }
        if (session != null) finishSession(ref, remove = true)
        val edited = session?.let { DraftEditSubmission(it.edit, it.words.toList()) }?.run { changed.map { words[it] } }.orEmpty()
        return (edited + listOfNotNull(asked)).filter { it.isNotBlank() }.joinToString("\n") { it.trim() }.ifEmpty { null }
    }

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
        closeAnswer()
        closeChange()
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
            existing.edit = existing.edit.copy(bubble = clampedBubble)
            existing.isSetAside = false
            existing.saving = false
            existing
        } else {
            val initial = if (edit.original.isEmpty()) mutableListOf("") else edit.original.toMutableList()
            Active(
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
        return DraftEditSubmission(session.edit, session.words.toList())
    }

    /**
     * Done: validates all bubbles are non-blank, marks saving, keeps the matter lease held so `holdMatter(false)`
     * never races `editDraft`, and returns the submission (or null if blank or unchanged; unchanged releases lease).
     */
    fun commit(): DraftEditSubmission? {
        val session = activeSession() ?: return null
        val submission = DraftEditSubmission(session.edit, session.words.toList())
        if (!submission.isComplete) return null
        if (submission.changed.isEmpty()) {
            finishSession(session.edit.ref, remove = true)
            return null
        }
        session.saving = true
        session.savedTaken = false
        session.savedReplaced = false
        session.savedMadeVersion = null
        activeRef = null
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

    /** App went to background (`ON_STOP`): releases every non-saving matter lease without discarding typed words. */
    fun onBackground() {
        val ref = activeRef
        if (ref != null) {
            sessions[ref]?.let { session ->
                restoreEmptied(session)
                session.isSetAside = true
                if (!session.saving) releaseLease(session)
            }
            activeRef = null
            bump()
        } else {
            sessions.values.filter { it.leaseTake != null && !it.saving }.forEach(::releaseLease)
        }
    }

    /** Trash tapped: closes editor while preserving words for Undo. */
    fun setAside(ref: String) {
        if (changingRef == ref) closeChange()
        val session = sessions[ref] ?: return
        restoreEmptied(session)
        session.isSetAside = true
        if (activeRef == ref) activeRef = null
        releaseLease(session)
        bump()
    }

    /** Discard finished (or card closed permanently): drops saved/in-progress edit words and releases lease. */
    fun forget(ref: String) {
        if (answer?.ref == ref) closeAnswer()
        if (changingRef == ref) closeChange()
        changeWords.remove(ref)
        calendarMoves.remove(ref)
        val prefix = "answer:$ref:"
        answerWords.keys.removeAll { it.startsWith(prefix) }
        onDropAnswerTargets { it.startsWith(prefix) }
        finishSession(ref, remove = true)
    }

    /** Server confirmed or refused the save for `ref`. */
    fun saveSettled(ref: String, isTaken: Boolean, madeVersion: String? = null) {
        val session = sessions[ref] ?: return
        if (isTaken) {
            session.savedTaken = true
            session.savedMadeVersion = madeVersion
            val matter = session.edit.matter
            val take = session.leaseTake
            session.leaseTake = null
            if (matter != null && take != null) lease?.keep(matter, take.token)
            if (session.savedReplaced) sessions.remove(ref)
            bump()
        } else {
            session.saving = false
            session.savedTaken = false
            session.savedReplaced = false
            session.savedMadeVersion = null
            // Reopen and reacquire lease if no other draft is open in the field.
            if (activeRef == null) {
                activeRef = ref
                session.isSetAside = false
                acquireLease(session)
            } else {
                session.isSetAside = true
                releaseLease(session)
            }
            bump()
        }
    }

    /** Waits for any in-flight hand-back of `matter` before sending a committed edit. */
    suspend fun waitForHandBack(matter: String?) {
        lease?.waitForHandBack(matter)
    }

    /**
     * New server read of `ref` arrived:
     * - While `saving`, mark `savedReplaced` on a newer `cardVersion`; only drop the session once `saveSettled` also confirmed `savedTaken`.
     * - If actively editing (or set aside / refused), NEVER overwrite words the owner changed!
     *   Update `cardVersion` and unchanged bubble bases so Done targets the latest version.
     */
    fun draftShown(ref: String, words: List<String>, cardVersion: String?) {
        val session = sessions[ref] ?: return
        if (session.saving && cardVersion != null && (cardVersion == session.savedMadeVersion || cardVersion != session.edit.cardVersion)) {
            session.savedReplaced = true
            if (session.savedTaken) {
                finishSession(ref, remove = true)
            }
            return
        }
        if (applyServerUpdate(session, words, cardVersion)) {
            bump()
        }
    }

    /** New pairing or unpair: drop all edits and cancel every lease take/release. */
    fun startOver() {
        closeAnswer()
        closeChange()
        changeWords.clear()
        answerWords.clear()
        calendarSteps.clear()
        calendarMoves.clear()
        onDropAnswerTargets { true }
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
                val last = nextOriginal.lastIndex
                val overflow = (nextOriginal.size until session.words.size)
                    .filter { it in session.userEdited && session.words[it].isNotBlank() }
                    .map { session.words[it] }
                if (overflow.isNotEmpty() && last >= 0) {
                    val base = session.words[last].trimEnd()
                    session.words[last] = (listOfNotNull(base.takeIf { it.isNotEmpty() }) + overflow).joinToString("\n")
                    session.userEdited += last
                }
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
            sessions.values.any { !it.isSetAside && !it.saving && it.edit.matter == matter && it.leaseTake?.token == take.token }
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
