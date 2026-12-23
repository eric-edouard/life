package com.ericedouard.life.files

import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.connector.ThreadFile
import com.ericedouard.life.connector.readFile
import com.ericedouard.life.connector.uploadFile
import java.io.File
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

/** One photo or file he put in a field for his next ask, on its way to Life from that moment. */
@Stable
class Attachment internal constructor(internal val item: FileItem, about: FileAbout) {
    internal var about = about
        private set
    val id: String get() = item.folder.name
    val name: String get() = about.name
    val type: String get() = about.type
    val bytes: File get() = item.bytes
    val size: Long = item.bytes.length()

    /** The file once Life has it: what his ask carries. */
    var sent by mutableStateOf(fileOf(about))
        private set
    /** Why it could not go; a tap tries again. */
    var failure by mutableStateOf<String?>(null)
        internal set
    /** How much of it went, from 0 to 1. */
    var share by mutableFloatStateOf(0f)
        internal set

    val isUploading: Boolean get() = sent == null && failure == null

    internal var job: Job? = null
    /** He left the app while it went: a lost connection is then no failure. */
    internal var isCutByLeaving = false
    /** Connections lost under it since he last asked. */
    internal var drops = 0

    /** Life has it as `id` since `at`; null: it has it no more. */
    internal fun has(id: String?, at: Long) {
        about = about.copy(sent = id, sentAt = at)
        sent = fileOf(about)
        // Not kept on a full phone, it only goes once more after a restart: the same file for Life.
        runCatching { item.write(about) }
    }

    private fun fileOf(about: FileAbout) = about.sent?.let { ThreadFile(it, about.name, about.type, item.bytes.length()) }
}

/**
 * The files waiting in his Ask Life fields and their way to Life (the iPhone's `Uploads` and its tray): on disk until an
 * ask of his carries them, so the app's end loses none, and sent whole from the phone's own copy. Three go at once, the
 * rest in their order. The same bytes sent twice are one file for Life, so one cut goes again without harm: by itself
 * while Life is out of reach, after leaving the app, and once after a drop; then he is told. Nothing here asks Life
 * anything. Everything belongs to one pairing (`open`). Runs on `scope`'s one thread.
 */
class FileTray(
    private val files: PhoneFiles, private val api: () -> LifeAPI?, private val scope: CoroutineScope,
    private val now: () -> Long = System::currentTimeMillis,
) {
    var all by mutableStateOf(emptyList<Attachment>())
        private set
    /** Life is out of reach: what is left waits until it answers (`goAgain`). */
    var isWaitingForLife by mutableStateOf(false)
        private set
    private val line = mutableListOf<Attachment>()
    private var pairingId: String? = null
    private var isAway = false
    private val reading = Mutex()

    /** Those of the field that speaks to `subject`, in the order he put them. */
    fun of(subject: String): List<Attachment> = all.filter { it.about.subject == subject }

    /** Takes up what waits under the pairing held now; another one's is dropped. */
    fun open() {
        val held = api()?.pairingId
        if (held == pairingId) return
        all.forEach { it.job?.cancel() }
        line.clear()
        pairingId = held
        isWaitingForLife = false
        all = held?.let { FileItem.all(files.waiting(it)) }.orEmpty().mapNotNull { item ->
            // Cut as it came or as it left: nothing whole is there.
            val about = item.read()?.takeIf { item.bytes.exists() }
            if (about == null) item.folder.deleteRecursively()
            about?.let { Attachment(item, it) }
        }
        line += all.filter { it.sent == null }
        goAgain()
    }

    /** Takes `items` over into the field of `subject`; false when one could not be, which stays where it was. */
    fun put(items: List<FileItem>, subject: String): Boolean {
        val home = files.waiting(pairingId ?: return false)
        home.mkdirs()
        val at = maxOf(now(), all.maxOfOrNull { it.id.substringBefore('-').toLongOrNull() ?: 0 }?.plus(1) ?: 0)
        val whole = items.mapNotNull { item -> item.read()?.let { item to it.copy(subject = subject) } }
        val taken = whole.mapIndexedNotNull { index, (item, about) ->
            val to = FileItem(File(home, FileItem.name(at, index)))
            val isKept = runCatching { if (subject.isNotEmpty()) item.write(about) }.isSuccess && item.folder.renameTo(to.folder)
            if (isKept) Attachment(to, about) else null
        }
        all = all + taken
        line += taken
        goOn()
        return taken.size == whole.size
    }

    fun remove(attachment: Attachment) {
        all = all - attachment
        line -= attachment
        attachment.job?.cancel()
        attachment.job = null
        attachment.item.folder.deleteRecursively()
        goOn()
    }

    /** Sends a failed one again, from the beginning. */
    fun retry(attachment: Attachment) {
        if (attachment.failure == null) return
        attachment.failure = null
        attachment.drops = 0
        line += attachment
        isWaitingForLife = false
        goOn()
    }

    /** An ask on disk carries those of `subject`: they leave the field, and this phone keeps a copy for the thread. */
    fun asked(subject: String) {
        val pairingId = pairingId ?: return
        for (attachment in of(subject)) {
            attachment.sent?.let { files.sent(pairingId, it) }?.let(attachment.bytes::renameTo)
            remove(attachment)
        }
    }

    /** He left the app: what goes on may be cut. */
    fun left() {
        isAway = true
        all.forEach { if (it.job != null) it.isCutByLeaving = true }
    }

    /** Life answered with the app in front: what waited goes, and what Life may have let go of since (`KEPT_MILLIS`). */
    fun goAgain() {
        isAway = false
        isWaitingForLife = false
        for (attachment in all) if (attachment.sent != null && now() - attachment.about.sentAt > KEPT_MILLIS) {
            attachment.has(null, 0)
            line += attachment
        }
        goOn()
    }

    private fun goOn() {
        while (!isWaitingForLife && line.isNotEmpty() && all.count { it.job != null } < AT_ONCE) {
            val api = api()?.takeIf { it.pairingId == pairingId } ?: return
            go(line.removeAt(0), api)
        }
    }

    private fun go(attachment: Attachment, api: LifeAPI) {
        attachment.share = 0f
        attachment.isCutByLeaving = isAway
        val total = maxOf(attachment.size, 1)
        // Its job is held before it runs: it may end at once.
        val job = scope.launch(start = CoroutineStart.LAZY) {
            val outcome = try {
                Result.success(api.uploadFile(attachment.bytes, attachment.type) { sent ->
                    val share = sent.toFloat() / total
                    // A hundred steps are enough to see it move.
                    if (share - attachment.share >= 0.01f || sent >= total) attachment.share = share
                })
            } catch (e: LifeError) {
                Result.failure(e)
            }
            attachment.job = null
            if (attachment in all) end(attachment, outcome)
        }
        attachment.job = job
        job.start()
    }

    private fun end(attachment: Attachment, outcome: Result<String>) {
        outcome.onSuccess { attachment.has(it, now()) }.onFailure { error ->
            val isCut = error == LifeError.StreamDropped && (attachment.isCutByLeaving || attachment.drops++ == 0)
            if (error == LifeError.Unreachable || isCut) {
                attachment.share = 0f
                line.add(0, attachment)
                isWaitingForLife = true
            } else {
                attachment.failure = (error as LifeError).reason
            }
        }
        goOn()
    }

    // The files of asks sent

    /** The copy of `file`, a file of his thread, read from Life when this phone has none; null when Life gives none. */
    suspend fun onPhone(file: ThreadFile): File? {
        val api = api() ?: return null
        val copy = files.sent(api.pairingId, file) ?: return null
        // One at a time: two tiles of one file never write it at once.
        return reading.withLock {
            if (!copy.exists()) try { api.readFile(file.id, copy) } catch (_: LifeError) { return null }
            copy
        }
    }

    /** What his thread shows now: every other copy goes. */
    fun keepSent(shown: Set<String>) { pairingId?.let { files.keepSent(it, shown) } }

    companion object {
        private const val AT_ONCE = 3
        /** Life keeps a file no ask holds for a day (`UNCLAIMED_FOR`): before that, it goes again. */
        private const val KEPT_MILLIS = 20 * 3_600_000L
    }
}
