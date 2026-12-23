package com.ericedouard.life

import java.io.DataInputStream
import java.io.EOFException
import java.io.File
import java.io.FileOutputStream
import java.nio.channels.FileChannel
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.nio.file.StandardOpenOption

/** Records waiting on the phone: for the computer paired now, for another one, for none yet. */
data class Waiting(val here: Long = 0, val elsewhere: Long = 0, val unclaimed: Long = 0)

/**
 * The records drained from the Omi and not yet with the server: one file per drain and computer,
 * `outbox/<started ms>-<computer>.bin`, of `[page u64][record]` entries in page order. The name says whose the records are
 * (`Pairing.computer`, `RingOwners`), and they go to no other. Those drained with no pairing, or before files were
 * stamped, have no computer (`<started ms>.bin`): they are kept and never sent until he says whose they are (`claim`).
 * A record is durable once `append` returns (fsync'd), and only then is it advanced on the Omi. A file goes once the server holds its last page; a crash before that sends it again, which the
 * server accepts. A torn tail (a crash mid-append) ends its file's reading; the next drain writes a new file.
 */
class Outbox(dir: File) {
    private val dir = File(dir, "outbox").apply { mkdirs() }

    /** What waits, in records: for the computer paired now, for another one, and for none yet. */
    fun waiting(computer: String?): Waiting {
        fun count(files: List<File>) = files.sumOf { it.length() / ENTRY }
        val (unclaimed, claimed) = all().partition { computerOf(it) == null }
        val (here, elsewhere) = claimed.partition { computerOf(it) == computer }
        return Waiting(count(here), count(elsewhere), count(unclaimed))
    }

    /** The files drained for `computer`, oldest first. */
    fun files(computer: String): List<File> = all().filter { computerOf(it) == computer }

    private fun all() = dir.listFiles { f -> f.extension == "bin" }.orEmpty().sortedBy { startedAt(it) }

    /** His word that the files of a computer `whose` holds for are `to`'s. A file never replaces another: one drain can
     * leave a file for each computer under the same time, so a taken name goes to the next free one. */
    fun claim(to: String, whose: (String?) -> Boolean) {
        for (file in all().filter { computerOf(it) != to && whose(computerOf(it)) }) {
            val free = generateSequence(startedAt(file)) { it + 1 }.map { File(dir, "$it-$to.bin") }.first { !it.exists() }
            Files.move(file.toPath(), free.toPath(), StandardCopyOption.ATOMIC_MOVE)
        }
    }

    /** Gives every record of `computer` the page `move` maps it to, rewriting only the files that change, each
     * atomically. Another computer's keep their numbers: it may hold some of them already. */
    fun renumber(computer: String, move: (Long) -> Long) {
        for (file in files(computer)) {
            val records = records(file).toList()
            if (records.none { (page, _) -> move(page) != page }) continue
            val next = File(dir, "${file.nameWithoutExtension}.next").apply { delete() }
            write(next, records.map { (page, record) -> move(page) to record })
            // Throws rather than leave the old numbers in place (a conflict found again would take band after band).
            Files.move(next.toPath(), file.toPath(), StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING)
        }
    }

    /** A new drain's file for `computer` (null: none), created with its first record. */
    fun drain(computer: String?) = Drain(computer)

    inner class Drain(private val computer: String?) {
        private var file: File? = null

        fun append(records: List<Pair<Long, ByteArray>>) {
            if (records.isEmpty()) return
            val target = file ?: File(dir, "${System.currentTimeMillis()}${computer?.let { "-$it" }.orEmpty()}.bin").also {
                it.createNewFile()
                // The new file's entry is durable too before anything in it is advanced on the Omi.
                FileChannel.open(dir.toPath(), StandardOpenOption.READ).use { d -> d.force(true) }
                file = it
            }
            write(target, records)
        }
    }

    private fun write(target: File, records: List<Pair<Long, ByteArray>>) =
        FileOutputStream(target, true).use { out ->
            val buffered = out.buffered()
            for ((page, record) in records) buffered.write(bigEndian(page) + record)
            buffered.flush()
            out.fd.sync()
        }

    companion object {
        private const val ENTRY = 8 + OmiRecord.SIZE

        private fun startedAt(file: File) = file.nameWithoutExtension.substringBefore('-').toLong()
        private fun computerOf(file: File) = file.nameWithoutExtension.substringAfter('-', "").ifEmpty { null }

        /** A drained file's records, in order. */
        fun records(file: File) = sequence {
            DataInputStream(file.inputStream().buffered()).use { input ->
                while (true) {
                    val page = try {
                        input.readLong()
                    } catch (_: EOFException) {
                        break
                    }
                    val record = ByteArray(OmiRecord.SIZE)
                    try {
                        input.readFully(record)
                    } catch (_: EOFException) {
                        break
                    }
                    yield(page to record)
                }
            }
        }
    }
}
