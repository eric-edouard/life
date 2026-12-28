package com.ericedouard.life.pendant

import com.ericedouard.life.press.markWake
import com.ericedouard.life.press.Presses
import com.ericedouard.life.press.Press

import com.ericedouard.life.Pairing
import com.ericedouard.life.api.apis.DefaultApi
import com.ericedouard.life.api.infrastructure.ClientError
import com.ericedouard.life.api.infrastructure.Success
import com.ericedouard.life.api.models.ButtonPressInput
import com.ericedouard.life.api.models.PageBatch
import com.ericedouard.life.api.models.PageBatchPagesInner
import com.ericedouard.life.api.models.PageConflict as ServerConflict
import com.ericedouard.life.voice.FileQuietRangeOutbox
import com.ericedouard.life.voice.QuietRangeOutbox
import com.ericedouard.life.voice.QuietRangeWriter
import com.ericedouard.life.voice.QuietRangesAPI
import java.io.File
import java.io.IOException
import java.security.MessageDigest
import java.time.Instant
import java.time.OffsetDateTime
import java.time.ZoneOffset
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.runInterruptible
import kotlinx.serialization.json.Json
import okhttp3.OkHttpClient

/**
 * Sends the outbox's records to the server as raw pages (`PUT /sources/{id}/pages/{firstPage}`), oldest first,
 * through the client generated from `apps/voice-server/openapi.json`. The server decides what is speech and what gets
 * transcribed; a file goes only once a 200 says the server holds its last batch.
 */
class Uploader(
    pairing: Pairing,
    private val outbox: Outbox,
    private val scratch: File,
    /** The client of this pairing's Mac link, or the direct one (`MacLink.client`). */
    http: OkHttpClient,
    /** What a Limitless page's upload needs of the phone (`LimitlessClock`). */
    private val clock: LimitlessClock,
    private val presses: Presses,
    /** Persisted quiet ranges flushed BEFORE any pendant audio page uploads (zero unmuted gap on crash). */
    private val quietOutbox: QuietRangeOutbox? = null,
    private val quietWriter: QuietRangeWriter? = null,
    private val quietPairingId: String? = null,
    private val sessionId: String = FileQuietRangeOutbox.PROCESS_SESSION_ID,
    /** Flushes persisted Hey Life wake cancellations BEFORE each pendant audio file uploads; false defers upload. */
    private val flushWakeCancels: suspend () -> Boolean = { true },
    private val refreshWakeHistory: suspend (com.ericedouard.life.press.AcceptedPress) -> Unit = {},
    /** A fresh band for the pages from a 409 at the given page on, and its base (`PendantStore.rebandFrom`). Kept last for trailing lambdas. */
    private val rebandFrom: (Long) -> Long,
) {
    private val quietHttp = http
    private val quietPairing = pairing
    private val api = DefaultApi(
        pairing.server.trimEnd('/'),
        // As long as its bytes keep going, an upload may last.
        http.newBuilder().callTimeout(0, TimeUnit.SECONDS)
            .readTimeout(SILENCE_SECONDS, TimeUnit.SECONDS).writeTimeout(SILENCE_SECONDS, TimeUnit.SECONDS).build(),
    )

    /** Sends his presses first, then every file that is ready, those a drain closes meanwhile too. True when the server confirmed a batch. */
    suspend fun upload(): Boolean {
        var uploaded = false
        var rebands = 0
        if (quietPairingId != null) {
            for (item in presses.unmarked(quietPairingId)) {
                attempt {
                    if (item.markWake(quietPairing, quietHttp)) presses.marked(quietPairingId, item)
                    else refreshWakeHistory(item)
                }
            }
        }
        while (true) {
            // Before ANY audio page uploads (including each file in a backlog): flush persisted wake cancellations first.
            if (!flushWakeCancels()) {
                throw IOException("Pending wake cancellations still waiting; audio upload deferred")
            }
            // Before each file: one he made while a backlog goes doesn't wait for its end.
            for (press in presses.waitingFor(quietPairingId)) {
                if (attempt { runInterruptible { if (send(press)) presses.remove(press) } }.isFailure) break
            }
            val file = outbox.files().firstOrNull { !clock.holdsBack(it) } ?: return uploaded
            // Before ANY audio page uploads: flush finalized or crashed/abandoned quiet ranges and defer while live playback holds a reservation.
            if (quietOutbox != null && quietPairingId != null) {
                val writer = quietWriter ?: QuietRangeWriter { id, span, _, source ->
                    QuietRangesAPI(quietPairing, quietHttp).put(id, span, source)
                }
                if (!quietOutbox.flushDue(quietPairingId, sessionId, writer)) {
                    throw IOException("Recordings are waiting because your computer couldn’t save which audio to skip.")
                }
                if (quietOutbox.hasAnyReservation()) {
                    throw IOException("Quiet range still pending; audio upload deferred")
                }
            }
            try {
                for (batch in batches(Outbox.records(file))) {
                    currentCoroutineContext().ensureActive()
                    runInterruptible { send(Outbox.sourceOf(file), batch) }
                    uploaded = true
                }
                outbox.remove(file)
            } catch (e: PageConflict) {
                // A conflict found again in each new band would mean a server answering wrongly: give up after a few.
                if (rebands++ == MAX_REBANDS) throw e
                // The ring was cleared and the drain didn't see it (only on a ring without an id), or a reinstall
                // forgot its band. The drain freed these records once fsync'd, so on any firmware the outbox is their
                // only copy: re-band them, never read again (`docs/voice/research/omi.md`, "Flash lives"). Nothing of the
                // batch was kept; the pages before the conflict go again as they are, accepted once, so nothing is
                // stored or paid for twice. Under the outbox's lock: a drain stores in the old band or the new one,
                // never in the old one after this.
                synchronized(outbox) {
                    val band = rebandFrom(e.page)
                    outbox.renumber { rebanded(it, e.page, band) }
                }
            }
        }
    }

    /** Whether it is over: the server has it, or refused it for good. Any other failure leaves it for the next try, and never
     * holds a recording back. */
    private fun send(press: Press): Boolean {
        val at = OffsetDateTime.ofInstant(Instant.ofEpochMilli(press.at), ZoneOffset.UTC)
        val status = api.sourcesSourceIdPressesPostWithHttpInfo(press.source, ButtonPressInput(id = press.id, pressedAt = at)).statusCode
        return status == 200 || status in 400..499 && status !in LATER
    }

    private fun send(source: String, batch: List<Pair<Long, ByteArray>>) {
        val bytes = concat(batch)
        val isLimitless = source == LIMITLESS_SOURCE
        val metadata = PageBatch(
            codec = if (isLimitless) PageBatch.Codec.limitless else PageBatch.Codec.omi,
            sha256 = MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) },
            pages = batch.map { (page, record) ->
                PageBatchPagesInner(
                    index = page, length = record.size.toLong(), startMs = if (isLimitless) clock.openedAt(page, LimitlessPage(record)) else null,
                )
            },
        )
        val file = File(scratch, "pages").apply { writeBytes(bytes) }
        val response = api.sourcesSourceIdPagesFirstPagePutWithHttpInfo(
            source, batch.first().first, Json.encodeToString(metadata), file,
        )
        if (response.statusCode == 409 && response is ClientError) {
            val conflict = json.decodeFromString<ServerConflict>(response.body as String)
            if (conflict.error == ServerConflict.Error.page_conflict && batch.any { it.first == conflict.page }) throw PageConflict(conflict.page)
        }
        check(response.statusCode != 401) { "Your computer does not know this phone any more. Pair again." }
        check(response.statusCode == 200 && response is Success &&
            (response.data?.highestPage ?: -1L) >= batch.last().first) { "Pages unconfirmed (HTTP ${response.statusCode})" }
    }

    /** The server holds other bytes at `page`; nothing of its batch was kept. */
    private class PageConflict(val page: Long) : Exception("Page conflict at $page")

    companion object {
        /** Every Omi copied by Android had this one source until each had its own. */
        const val SHARED_SOURCE = "android-omi"

        /** Android's own Limitless Pendant, never the iPhone's `limitless-pendant`. */
        const val LIMITLESS_SOURCE = "android-limitless"

        /**
         * The source of the Omi at `address`, never the iPhone's `omi-pendant`. The server hears a source as one recorder,
         * its pages in the order they were recorded, and keeps each Omi's speech apart (`isOwnRecorder` in `@voice/db`). An Omi keeps
         * its source whichever phone holds it.
         */
        fun sourceOf(address: String) = "$SHARED_SOURCE-${address.replace(":", "").lowercase()}"

        /** Not paired here, too slow, too many: the press itself is fine. */
        private val LATER = setOf(401, 403, 408, 429)
        private const val SILENCE_SECONDS = 60L
        const val MAX_PAGES = 500
        private const val MAX_REBANDS = 8

        private val json = Json { ignoreUnknownKeys = true }

        /** Where `page` goes once the ring was found cleared at `conflict`: it and every later page of its band move to
         * the band at `base`, keeping their ring numbers. */
        fun rebanded(page: Long, conflict: Long, base: Long): Long =
            if (page >= conflict && Band.of(page) == Band.of(conflict)) base + Band.seq(page) else page

        /** Joins one batch's records into a single pre-allocated buffer in O(n). */
        internal fun concat(batch: List<Pair<Long, ByteArray>>): ByteArray {
            val out = ByteArray(batch.sumOf { it.second.size })
            var offset = 0
            for ((_, record) in batch) {
                record.copyInto(out, offset)
                offset += record.size
            }
            return out
        }

        /** Runs of consecutive pages, at most `MAX_PAGES` each: a gap inside one batch is refused, between two it is a hole. */
        fun batches(records: Sequence<Pair<Long, ByteArray>>) = sequence {
            var open = mutableListOf<Pair<Long, ByteArray>>()
            for (record in records) {
                if (open.isNotEmpty() && (open.size == MAX_PAGES || open.last().first + 1 != record.first)) {
                    yield(open)
                    open = mutableListOf()
                }
                open += record
            }
            if (open.isNotEmpty()) yield(open)
        }
    }
}
