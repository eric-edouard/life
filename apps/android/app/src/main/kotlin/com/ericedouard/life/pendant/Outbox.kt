package com.ericedouard.life.pendant

import java.io.DataInputStream
import java.io.DataOutputStream
import java.io.EOFException
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.io.RandomAccessFile
import java.nio.channels.FileChannel
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.nio.file.StandardOpenOption

/**
 * The records drained from the pendant and not yet with the server: files of at most `SEGMENT` records,
 * `outbox/<started ms>-<source>.bin`, of `[page u64][record]` entries, a Limitless page's with its `[length u32]` before it. A record is durable once `append` returns (fsync'd), and
 * only then is it freed on the pendant. A file goes once the server holds its last page; a crash before that sends it
 * again, which the server accepts. A torn tail (a crash mid-append) ends its file's reading, so nothing is ever written
 * after one: a write that fails is cut back to its last whole record.
 *
 * One per process (`Store.outbox`): the drain appends while the upload sends, each under this object's lock.
 */
class Outbox(dir: File, private val sync: (File, FileChannel) -> Unit = { _, channel -> channel.force(true) }) {
    private val dir = File(dir, "outbox").apply { mkdirs() }

    init {
        // Files from before each Omi had its source stay in the one they began in: part of one may be there already.
        for (file in this.dir.listFiles { f -> f.extension == "bin" && '-' !in f.name }.orEmpty())
            Files.move(file.toPath(), File(this.dir, "${file.nameWithoutExtension}-${Uploader.SHARED_SOURCE}.bin").toPath(), StandardCopyOption.ATOMIC_MOVE)
    }

    /** `size` consecutive pages from `first`, from the byte `at` of `file` on. */
    private class Run(val file: File, private val at: Long, val first: Long) {
        /** Where each entry starts, unless all are one size. */
        private val starts = if (isPaged(sourceOf(file))) mutableListOf<Long>() else null
        var size = 0L

        operator fun contains(page: Long) = page >= first && page - first < size

        fun add(start: Long) {
            starts?.add(start)
            size++
        }

        fun startOf(page: Long) = starts?.get((page - first).toInt()) ?: (at + (page - first) * (PAGE_BYTES + OmiRecord.SIZE))
    }

    /** Where every stored record is, read from the files once and kept since. */
    private var runs: MutableList<Run>? = null

    /** Every file `runs` was read from is on the disk itself: one written before the app was killed may not be, though it reads whole. */
    private var isForced = false

    /** The file a drain still writes to: never sent before it is closed. */
    private var open: File? = null

    /** How many records `open` holds. */
    private var openCount = 0

    /** The records waiting, each page once: a file written before records were checked may hold one twice. */
    val count: Long
        @Synchronized get() {
            var end = Long.MIN_VALUE
            return runs().sortedBy { it.first }.sumOf { run ->
                val from = maxOf(end, run.first)
                end = maxOf(end, run.first + run.size)
                end - from
            }
        }

    /** The files ready to send, oldest first. */
    @Synchronized fun files(): List<File> = all().filter { it != open }

    /** The server holds all of `file`. */
    @Synchronized fun remove(file: File) {
        Files.deleteIfExists(file.toPath())
        runs().removeAll { it.file == file }
    }

    /** Whether a read's records are sure to fit. Older firmware frees what it sends: never ask for what can't be stored. */
    fun hasRoom() = dir.usableSpace > MIN_FREE_BYTES

    /** Gives every stored record the page `move` maps it to, rewriting only the files that change, each atomically. */
    @Synchronized fun renumber(move: (Long) -> Long) {
        for (file in all()) {
            val records = records(file).toList()
            if (records.none { (page, _) -> move(page) != page }) continue
            val next = File(dir, "${file.nameWithoutExtension}.next").apply { delete() }
            write(next, records.map { (page, record) -> move(page) to record })
            // Throws rather than leave the old numbers in place (a conflict found again would take band after band).
            Files.move(next.toPath(), file.toPath(), StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING)
            runs = null
            isForced = false
        }
    }

    /**
     * Stores `records` of `source` in order and returns how many of them, from the first, are durable: all, or those before the
     * first whose page already holds other bytes, a ring cleared and numbered again. One stored already is not
     * written again: a drain that broke off, or a disk that filled, sends the same records twice.
     */
    @Synchronized fun append(source: String, records: List<Pair<Long, ByteArray>>): Int {
        force()
        if (open?.let(::sourceOf) != source) open = null
        val fresh = mutableListOf<Pair<Long, ByteArray>>()
        var durable = 0
        for (entry in records) {
            val stored = stored(entry.first)
            if (stored != null && !stored.contentEquals(entry.second)) break
            if (stored == null) fresh += entry
            durable++
        }
        var next = 0
        while (next < fresh.size) {
            val room = SEGMENT - if (open == null) 0 else openCount
            val part = fresh.subList(next, minOf(next + room, fresh.size))
            store(source, part)
            next += part.size
        }
        return durable
    }

    /** Ends the open file: it may be sent. */
    @Synchronized fun close() {
        open = null
    }

    /** Before a record found in a file counts as durable. */
    private fun force() {
        if (isForced) return
        for (file in all()) FileChannel.open(file.toPath(), StandardOpenOption.READ).use { sync(file, it) }
        forceDirectory()
        isForced = true
    }

    /** The files' entries, as durable as what is in them. */
    private fun forceDirectory() = FileChannel.open(dir.toPath(), StandardOpenOption.READ).use { it.force(true) }

    private fun store(source: String, records: List<Pair<Long, ByteArray>>) {
        val target = open ?: newFile(source).also {
            // Before anything in it is freed on the pendant.
            forceDirectory()
            open = it
            openCount = 0
        }
        val before = target.length()
        try {
            write(target, records)
        } catch (e: Throwable) {
            // Whole records that landed stay, they may be the only copy, and are not written again. The torn one would
            // garble every record after it. Not cut off: the next append is a new file's.
            open = null
            runCatching {
                val whole = records(target).map { it.second }.toList()
                FileChannel.open(target.toPath(), StandardOpenOption.WRITE).use {
                    it.truncate(whole.sumOf { record -> sizeOf(target, record) }).force(true)
                }
                index(target, before, records.take(whole.size - openCount))
                openCount = whole.size
                open = target
            }
            throw e
        }
        index(target, before, records)
        openCount += records.size
        if (openCount >= SEGMENT) open = null
    }

    private fun all(): List<File> =
        dir.listFiles { f -> f.extension == "bin" }.orEmpty().sortedBy { it.name.substringBefore('-').toLong() }

    private fun runs(): MutableList<Run> = runs ?: mutableListOf<Run>().also {
        runs = it
        for (file in all()) index(file, 0, records(file).asIterable())
    }

    private fun index(file: File, from: Long, records: Iterable<Pair<Long, ByteArray>>) {
        val runs = runs()
        var at = from
        for ((page, record) in records) {
            val last = runs.lastOrNull()
            val run = if (last?.file == file && last.first + last.size == page) last else Run(file, at, page).also(runs::add)
            run.add(at)
            at += sizeOf(file, record)
        }
    }

    /** The record stored at `page`, or null. */
    private fun stored(page: Long): ByteArray? {
        val run = runs().firstOrNull { page in it } ?: return null
        return RandomAccessFile(run.file, "r").use {
            it.seek(run.startOf(page))
            if (it.readLong() != page) throw IOException("The outbox moved under its index")
            ByteArray(if (isPaged(sourceOf(run.file))) it.readInt() else OmiRecord.SIZE).also(it::readFully)
        }
    }

    /** Named by the time, and never a file that is there already. */
    private fun newFile(source: String) =
        generateSequence(System.currentTimeMillis()) { it + 1 }.map { File(dir, "$it-$source.bin") }.first { it.createNewFile() }

    private fun write(target: File, records: List<Pair<Long, ByteArray>>) =
        FileOutputStream(target, true).use { out ->
            val buffered = DataOutputStream(out.buffered())
            for ((page, record) in records) {
                buffered.writeLong(page)
                if (isPaged(sourceOf(target))) buffered.writeInt(record.size)
                buffered.write(record)
            }
            buffered.flush()
            sync(target, out.channel)
        }

    companion object {
        private const val PAGE_BYTES = 8L
        private const val LENGTH_BYTES = 4L

        /** Longer than any page: what a torn tail may read as. */
        private const val MAX_PAGE_BYTES = 1 shl 20

        /** Whether its records are pages of their own length: a Limitless Pendant's. An Omi's are all `OmiRecord.SIZE`. */
        private fun isPaged(source: String) = source == Uploader.LIMITLESS_SOURCE

        private fun sizeOf(file: File, record: ByteArray) = PAGE_BYTES + (if (isPaged(sourceOf(file))) LENGTH_BYTES else 0L) + record.size

        /** One upload's worth, so what the server confirmed leaves the count at once. */
        const val SEGMENT = Uploader.MAX_PAGES

        internal const val MIN_FREE_BYTES = 16L shl 20

        /** The source `file`'s records go to. */
        fun sourceOf(file: File) = file.nameWithoutExtension.substringAfter('-')

        /** A file's records, in order. */
        fun records(file: File) = sequence {
            val isPaged = isPaged(sourceOf(file))
            DataInputStream(file.inputStream().buffered()).use { input ->
                while (true) {
                    val entry = try {
                        val page = input.readLong()
                        val length = if (isPaged) input.readInt() else OmiRecord.SIZE
                        if (length !in 1..MAX_PAGE_BYTES) break
                        page to ByteArray(length).also(input::readFully)
                    } catch (_: EOFException) {
                        break
                    }
                    yield(entry)
                }
            }
        }
    }
}
