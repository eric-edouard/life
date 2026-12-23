package com.ericedouard.life.dictation

import java.io.File
import java.io.IOException
import java.util.UUID
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

/**
 * What he dictated and no field holds yet (the iPhone's `DictationRecoveryStore`): each recording's sound (16 kHz mono
 * 16-bit PCM), written as he speaks, beside what it was for. One goes only once its words are in the field, he discards it,
 * or it waited `KEPT_FOR` and he was told a day before (`goingSoon`, `told`). `dir` is in the app's own files, which are never backed up.
 */
class DictationRecordings(private val dir: File, private val now: () -> Long = System::currentTimeMillis) {
    /** `target`: the field it was for. `pairing`: the computer it may go to (`DictationPairing`), null when none was paired. */
    @Serializable data class Waiting(
        val id: String, val mode: DictationMode, val target: String, val pairing: DictationPairing?, val createdAt: Long,
        /** When he was told that it goes soon. */
        val toldAt: Long? = null,
    ) {
        /** When it goes: never before he had a day to act. Null until he was told. */
        val goesAt get() = toldAt?.let { maxOf(createdAt + KEPT_FOR, it + NOTICE) }

        /** Whether it may be tried under the pairing held now: the phone's own needs none. */
        fun isFor(pairing: DictationPairing?) = mode == DictationMode.Phone || this.pairing == pairing

        /** What he can still do about it. It never moves to another choice or another computer. */
        fun stillPossible(now: DictationMode, pairing: DictationPairing?): String = when {
            !isFor(pairing) -> "It was for a computer this phone isn’t paired with any more, so it can’t be tried again."
            mode == now -> "To try it again, open the field you spoke it in."
            else -> "To try it again, set Dictation back to ${mode.place} in Settings, then open the field you spoke it in."
        }
    }

    /** A new recording, its record on disk first: a sound that says nothing of where it may go would be of no use. */
    fun begin(mode: DictationMode, target: String, pairing: DictationPairing?): Waiting {
        if (!dir.isDirectory && !dir.mkdirs()) throw IOException("No place for the recording")
        val waiting = Waiting(UUID.randomUUID().toString(), mode, target, pairing, now())
        keep(waiting)
        return waiting
    }

    /** Those that go within a day and he was not told of, whatever choice, computer or field they were for. */
    fun goingSoon(): List<Waiting> = waiting().filter { it.toldAt == null && now() >= it.createdAt + KEPT_FOR - NOTICE }

    /** He was told that this one goes. */
    fun told(waiting: Waiting) = keep(waiting.copy(toldAt = now()))

    private fun keep(waiting: Waiting) {
        val draft = File(dir, "${waiting.id}.draft")
        draft.writeText(Json.encodeToString(waiting))
        if (!draft.renameTo(record(waiting.id))) throw IOException("The recording could not be kept")
    }

    /** Where its sound is written. */
    fun sound(id: String) = File(dir, "$id.pcm")

    /** Its sound; null when there is none to read. */
    fun read(id: String): ByteArray? = try {
        sound(id).readBytes().takeIf { it.isNotEmpty() }
    } catch (_: IOException) {
        null
    }

    /** The newest one of `target` that may be offered now: made under the same choice and, but for the phone's own, the
     * same computer. */
    fun latest(target: String, mode: DictationMode, pairing: DictationPairing?): Waiting? = waiting().firstOrNull {
        it.target == target && it.mode == mode && it.isFor(pairing)
    }

    /** All that wait and hold a sound, newest first. Those whose time is over go. */
    fun waiting(): List<Waiting> {
        val files = dir.listFiles().orEmpty()
        val kept = files.filter { it.extension == "json" }.mapNotNull(::recordIn).filter {
            (now() < (it.goesAt ?: Long.MAX_VALUE)).also { isKept -> if (!isKept) delete(it.id) }
        }
        // A sound whose record can't be read says nothing he could be told: only its age clears it.
        val known = kept.map { it.id }.toSet()
        files.filter { it.nameWithoutExtension !in known && it.lastModified() < now() - KEPT_FOR }.forEach { it.delete() }
        return kept.filter { sound(it.id).length() > 0 }.sortedByDescending { it.createdAt }
    }

    /** Only once its words are in the field, or he discarded it. The sound first: a record without one is offered to no one. */
    fun delete(id: String) {
        sound(id).delete()
        record(id).delete()
    }

    private fun record(id: String) = File(dir, "$id.json")

    private fun recordIn(file: File): Waiting? = try {
        Json.decodeFromString<Waiting>(file.readText())
    } catch (_: IOException) {
        null
    } catch (_: IllegalArgumentException) {
        null
    }

    companion object {
        private const val NOTICE = 86_400_000L
        /** For one left behind by a choice, a computer or a chat he left: each holds up to 19 MB of his voice. */
        const val KEPT_FOR = 7 * NOTICE
    }
}
