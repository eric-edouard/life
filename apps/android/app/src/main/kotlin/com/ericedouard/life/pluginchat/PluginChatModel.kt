package com.ericedouard.life.pluginchat

import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.foundation.text.input.clearText
import androidx.compose.foundation.text.input.setTextAndPlaceCursorAtEnd
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.files.FileItem
import com.ericedouard.life.files.ThreadFile
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import java.io.File
import java.util.UUID

internal const val PLUGIN_CHAT_PLACEHOLDER = "Message or hold to talk"
internal const val PLUGIN_CHAT_DICTATION_TARGET = "plugin-chat"

/**
 * In-memory state for the single plugin chat. Nothing here is ever written to `files.waiting`, `files.sent`,
 * saved instance state, dictation recovery, notifications, search, or logs. Temporary file bytes live only in
 * [cacheRoot] until the send settles, the page closes, Delete runs, or the app restarts.
 */
class PluginChatModel(
    private val api: () -> LifeAPI?,
    private val scope: CoroutineScope,
    private val cacheRoot: File? = null,
    private val mainDispatcher: CoroutineDispatcher = Dispatchers.Main.immediate,
    private val newId: () -> String = { UUID.randomUUID().toString() },
    private val reconnectDelayMs: (Int) -> Long = { failures ->
        val shift = (failures - 1).coerceIn(0, 3)
        (1_000L shl shift).coerceAtMost(10_000L)
    },
) {
    /** One file waiting in the side chat's composer, sent with the message as multipart and deleted right after. */
    data class PendingFile(
        val id: String,
        val name: String,
        val type: String,
        val size: Long,
        val file: File,
    ) {
        val isImage: Boolean get() = type.startsWith("image/")
        fun asUploadFile(): PluginChatUploadFile = PluginChatUploadFile(name = name, type = type, file = file)
        fun asWireFile(): PluginChatFile = PluginChatFile(id = id, name = name, type = type, size = size)
    }

    data class PendingSend(
        val id: String,
        val text: String,
        val files: List<PluginChatFile> = emptyList(),
        val localFiles: Map<String, File> = emptyMap(),
        val again: String? = null,
    )

    private data class UnconfirmedSend(
        val id: String,
        val text: String,
        val fileIds: List<String>,
        val again: String?,
        val stoppedByOwner: Boolean = false,
    )

    private data class ActiveSend(
        val id: String,
        val text: String,
        val isFromDraft: Boolean,
        val files: List<PendingFile>,
    )

    var state by mutableStateOf<PluginChatState?>(null)
        private set
    var streamingReply by mutableStateOf("")
        private set
    var draftSwitches by mutableStateOf(PluginChatSwitches())
        private set
    var draftModel by mutableStateOf<PluginChatModelChoice?>(null)
        private set
    /** In-memory only composer draft (never persisted or put in saved instance state). */
    val draft = TextFieldState()
    var draftText: String
        get() = draft.text.toString()
        set(value) {
            if (value.isEmpty()) draft.clearText() else draft.setTextAndPlaceCursorAtEnd(value)
        }
    var pendingFiles by mutableStateOf<List<PendingFile>>(emptyList())
        private set
    var pendingSend by mutableStateOf<PendingSend?>(null)
        private set
    var isRequestingDelete by mutableStateOf(false)
        private set
    var isStopping by mutableStateOf(false)
        private set
    var error by mutableStateOf<String?>(null)
        private set
    var streamError by mutableStateOf<String?>(null)
        private set
    var isGone by mutableStateOf(false)
        private set

    /** A send Life may have taken though no answer came: the same payload again goes under the same id, so Life takes it once. */
    private var unconfirmed: UnconfirmedSend? = null
    private var inFlightFiles: List<PendingFile> = emptyList()
    private var sendJob: Job? = null
    private var activeSend: ActiveSend? = null
    private var isPageOpen = true
    private var switchesDirty = false
    private var modelDirty = false
    private val previewLock = Mutex()

    private val pendingDir: File? get() = cacheRoot?.let { File(it, PENDING_DIR) }
    private val previewDir: File? get() = cacheRoot?.let { File(it, PREVIEW_DIR) }

    init {
        wipeCacheDirs()
    }

    /** Row label for the Life pill, or null when no plugin chat is available (204). */
    val entryName: String?
        get() = state?.name?.takeIf { it.isNotBlank() }

    val hasMessages: Boolean
        get() = (state?.hasMessages == true) || pendingSend != null

    val isDeleting: Boolean
        get() = isRequestingDelete || state?.isDeleting == true

    val isRetryingDelete: Boolean
        get() = state?.isRetryingDelete == true

    val isEmptyChat: Boolean
        get() = !hasMessages && !isDeleting

    /** Three switches show only on an empty, available chat. */
    val showsSwitches: Boolean
        get() = isEmptyChat && state != null && state?.unavailable == null

    val canAskDeleteOnBack: Boolean
        get() = hasMessages && !isDeleting

    val effectiveModel: PluginChatModelChoice
        get() {
            val current = state?.model ?: PluginChatModelChoice()
            return if (isEmptyChat) draftModel ?: current else current
        }

    val effectiveSwitches: PluginChatSwitches
        get() = if (isEmptyChat) draftSwitches.normalized() else (state?.switches ?: draftSwitches).normalized()

    val canChangeModel: Boolean
        get() = !isDeleting && state?.unavailable == null && (state?.models?.size ?: 0) > 1

    /** Non-null when a picture is waiting while the selected model does not take pictures. */
    val pictureConflictReason: String?
        get() = if (pendingFiles.any { it.isImage } && !effectiveModel.takesPictures) {
            "${effectiveModel.displayName} doesn’t take pictures"
        } else null

    /** True when the Send button should be blocked (replying, deleting, unavailable, sending, or incompatible picture). */
    val isSendBlocked: Boolean
        get() = state == null || state?.isReplying == true || isDeleting || state?.unavailable != null ||
            pendingSend != null || pictureConflictReason != null

    /** True as soon as a send is under way or the model is replying. */
    val canStop: Boolean
        get() = (state?.isReplying == true || pendingSend != null) && !isDeleting

    fun onPageOpened() {
        isPageOpen = true
    }

    /** Takes ownership of files copied by [com.ericedouard.life.files.FileIntake] into the side chat's ephemeral cache. */
    fun addFiles(items: List<FileItem>): Boolean {
        if (items.isEmpty()) return true
        if (!isPageOpen) {
            for (item in items) item.folder.deleteRecursively()
            return true
        }
        val dir = pendingDir ?: return false
        dir.mkdirs()
        val added = mutableListOf<PendingFile>()
        for (item in items) {
            val about = item.read() ?: continue
            if (!item.bytes.exists()) continue
            val id = UUID.randomUUID().toString()
            val target = File(dir, id)
            val moved = item.bytes.renameTo(target) || runCatching {
                item.bytes.copyTo(target, overwrite = true)
                true
            }.getOrDefault(false)
            if (moved) {
                added += PendingFile(
                    id = id,
                    name = about.name,
                    type = about.type,
                    size = target.length(),
                    file = target,
                )
            }
        }
        if (added.isNotEmpty()) {
            pendingFiles = pendingFiles + added
            error = null
        }
        return added.size == items.size
    }

    /** Adds already-prepared ephemeral files directly (used in tests and direct attachment paths). */
    internal fun addPendingFiles(files: List<PendingFile>) {
        if (files.isEmpty()) return
        pendingFiles = pendingFiles + files
        error = null
    }

    fun dismissError() {
        error = null
    }

    fun removeFile(id: String) {
        val target = pendingFiles.firstOrNull { it.id == id } ?: return
        pendingFiles = pendingFiles.filterNot { it.id == id }
        target.file.delete()
        if (error != null && pendingFiles.isEmpty()) error = null
    }

    /** Checks `GET /plugin-chat` alongside the Life thread so the pill shows or hides its row. */
    suspend fun refreshAvailability() {
        val current = api() ?: return
        try {
            val loaded = current.readPluginChat()
            withContext(mainDispatcher) {
                if (loaded == null) {
                    clearForGone(markGone = false)
                } else {
                    applyState(loaded)
                }
            }
        } catch (_: LifeError) {
            // Pill availability stays quiet on transient network failures.
        }
    }

    /** Keeps `GET /plugin-chat/stream` open while the chat page is in front, reconnecting on drop. */
    suspend fun followStream() {
        var failures = 0
        while (true) {
            val current = api() ?: return
            try {
                var gone = false
                current.streamPluginChat(
                    onGone = { gone = true },
                    onEvent = { event ->
                        failures = 0
                        scope.launch(mainDispatcher) {
                            when (event) {
                                is PluginChatEvent.Chat -> applyState(event.state)
                                is PluginChatEvent.Reply -> streamingReply = event.text
                            }
                        }
                    },
                )
                if (gone) {
                    withContext(mainDispatcher) { clearForGone(markGone = true) }
                    return
                }
                // Stream closed cleanly (e.g. server restart): reconnect shortly.
                failures = (failures + 1).coerceAtMost(4)
                delay(reconnectDelayMs(failures))
            } catch (e: CancellationException) {
                throw e
            } catch (e: LifeError) {
                failures++
                withContext(mainDispatcher) {
                    if (failures >= 2 || e is LifeError.Failed) {
                        streamError = e.reason
                    }
                }
                delay(reconnectDelayMs(failures))
            }
        }
    }

    /** Downloads a sent file into the ephemeral preview cache so `SentFiles` can draw its thumbnail. */
    suspend fun loadSentFilePreview(file: ThreadFile): File? {
        val currentApi = api() ?: return null
        val dir = previewDir ?: return null
        val safeKey = file.id.replace(Regex("[^A-Za-z0-9._-]"), "_")
        if (safeKey.isEmpty()) return null
        return previewLock.withLock {
            dir.mkdirs()
            val target = File(dir, safeKey)
            if (target.exists() && target.length() > 0L) return@withLock target
            try {
                currentApi.readPluginChatFile(file.id, target)
                target
            } catch (_: LifeError) {
                target.delete()
                null
            }
        }
    }

    internal fun applyState(next: PluginChatState) {
        val wasDeleting = isDeleting
        // Saved ones only: a stopped first message goes from replying to empty, and that is no delete.
        val hadMessages = state?.messages?.isNotEmpty() == true
        state = next
        isGone = false
        streamError = null

        if (!next.isReplying) {
            streamingReply = ""
            isStopping = false
        }

        val pending = pendingSend
        if (
            pending != null &&
            // Only its own id proves it arrived: the computer says replying while it still reads the files.
            (next.isDeleting || next.messages.any { it.id == pending.id })
        ) {
            deleteInFlightFiles()
            activeSend = null
            pendingSend = null
        }
        unconfirmed?.takeIf { sent -> next.messages.any { it.id == sent.id } }?.let { sent ->
            unconfirmed = null
            // What was given back is in the chat now; what he wrote or picked since stays.
            if (draftText.trim() == sent.text) draftText = "" else if (sent.text.isNotEmpty()) draftText = draftText.removePrefix(sent.text + "\n")
            val (arrived, newer) = pendingFiles.partition { it.id in sent.fileIds }
            pendingFiles = newer
            deleteFiles(arrived)
            error = null
            if (sent.stoppedByOwner) {
                // Owner stopped this send while acceptance was unknown, and it turned out the computer had taken it:
                // stop any reply still running. Words changed since are new ones and stay.
                if (next.isReplying && !isStopping) {
                    val currentApi = api()
                    if (currentApi != null) {
                        isStopping = true
                        scope.launch {
                            try {
                                currentApi.stopPluginChat()
                            } catch (e: LifeError) {
                                withContext(mainDispatcher) {
                                    isStopping = false
                                    error = e.reason
                                }
                            }
                        }
                    }
                }
            }
        }

        if (next.isDeleting) {
            sendJob?.cancel()
            sendJob = null
            activeSend = null
            unconfirmed = null
            isRequestingDelete = false
            draftText = ""
            deleteInFlightFiles()
            clearPendingFiles()
            wipePreviewDir()
            pendingSend = null
            streamingReply = ""
            error = null
            return
        }

        if (!next.hasMessages) {
            if (wasDeleting || hadMessages) {
                unconfirmed = null
                switchesDirty = false
                modelDirty = false
                isRequestingDelete = false
                draftText = ""
                deleteInFlightFiles()
                clearPendingFiles()
                wipePreviewDir()
                error = null
            }
            if (!switchesDirty) draftSwitches = next.switches.normalized()
            if (!modelDirty) draftModel = next.model
        } else {
            isRequestingDelete = false
        }
    }

    private fun clearForGone(markGone: Boolean) {
        sendJob?.cancel()
        sendJob = null
        activeSend = null
        state = null
        streamingReply = ""
        pendingSend = null
        unconfirmed = null
        isRequestingDelete = false
        isStopping = false
        draftText = ""
        deleteInFlightFiles()
        clearPendingFiles()
        wipeCacheDirs()
        error = null
        streamError = null
        switchesDirty = false
        modelDirty = false
        if (markGone) isGone = true
    }

    fun toggleContinueConversation(on: Boolean) {
        if (!isEmptyChat || state?.unavailable != null) return
        switchesDirty = true
        draftSwitches = draftSwitches.withContinueConversation(on)
    }

    fun toggleKnowsSituation(on: Boolean) {
        if (!isEmptyChat || state?.unavailable != null) return
        if (draftSwitches.accessToLife) return
        switchesDirty = true
        draftSwitches = draftSwitches.withKnowsSituation(on)
    }

    fun toggleAccessToLife(on: Boolean) {
        if (!isEmptyChat || state?.unavailable != null) return
        switchesDirty = true
        draftSwitches = draftSwitches.withAccessToLife(on)
    }

    fun selectModel(choice: PluginChatModelChoice) {
        if (isDeleting || state?.unavailable != null) return
        if (choice.id.isBlank()) return
        error = null
        if (isEmptyChat) {
            draftModel = choice
            modelDirty = true
        }
        val current = api() ?: return
        scope.launch {
            try {
                current.selectPluginChatModel(choice.id)
            } catch (e: LifeError) {
                withContext(mainDispatcher) { error = e.reason }
            }
        }
    }

    fun send(
        textOverride: String? = null,
        againId: String? = null,
        previewFiles: List<PluginChatFile> = emptyList(),
    ): Boolean {
        val currentState = state ?: return false
        if (currentState.isReplying || isDeleting || currentState.unavailable != null || pendingSend != null) return false
        val isFromDraft = textOverride == null && againId == null
        val filesToSend = if (isFromDraft) pendingFiles else emptyList()
        if (isFromDraft && pictureConflictReason != null) return false
        val trimmed = (textOverride ?: draftText).trim()
        if (trimmed.isEmpty() && filesToSend.isEmpty() && againId == null) return false
        val currentApi = api() ?: return false

        val fileIds = filesToSend.map { it.id }
        val id = unconfirmed
            ?.takeIf { it.text == trimmed && it.fileIds == fileIds && it.again == againId }
            ?.id
            ?: newId()
        val modelId = effectiveModel.id
        val switches = effectiveSwitches
        val displayFiles = if (filesToSend.isNotEmpty()) filesToSend.map { it.asWireFile() } else previewFiles
        val localFiles = if (filesToSend.isNotEmpty()) filesToSend.associate { it.id to it.file } else emptyMap()
        pendingSend = PendingSend(id, trimmed, files = displayFiles, localFiles = localFiles, again = againId)
        unconfirmed = UnconfirmedSend(id, trimmed, fileIds, againId)
        inFlightFiles = filesToSend
        activeSend = ActiveSend(id, trimmed, isFromDraft, filesToSend)
        error = null
        streamingReply = ""
        if (isFromDraft) {
            draftText = ""
            pendingFiles = emptyList()
        }

        sendJob = scope.launch {
            try {
                currentApi.sendPluginChat(
                    id = id,
                    text = trimmed,
                    model = modelId,
                    switches = switches,
                    again = againId,
                    files = filesToSend.map { it.asUploadFile() },
                )
                val reread = runCatching { currentApi.readPluginChat() }
                if (reread.isSuccess) {
                    val confirmed = reread.getOrNull()
                    withContext(mainDispatcher) {
                        if (confirmed == null) {
                            clearForGone(markGone = true)
                        } else {
                            applyState(confirmed)
                            if (
                                pendingSend?.id == id &&
                                !confirmed.isReplying &&
                                !confirmed.isDeleting &&
                                confirmed.messages.none { it.id == id }
                            ) {
                                if (isFromDraft && isPageOpen) restoreDraft(trimmed, filesToSend) else deleteFiles(filesToSend)
                                activeSend = null
                                pendingSend = null
                                error = "Couldn't confirm the message. Try again."
                            } else {
                                deleteFiles(filesToSend)
                                clearPendingSend(id)
                            }
                        }
                    }
                } else {
                    withContext(mainDispatcher) {
                        deleteFiles(filesToSend)
                        clearPendingSend(id)
                    }
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: LifeError) {
                withContext(mainDispatcher) {
                    // A 4xx refusal means the server rejected this attempt without taking it.
                    if (e is LifeError.Failed && e.status in 400..499) {
                        if (unconfirmed?.id == id) unconfirmed = null
                    }
                    if (isFromDraft && isPageOpen) {
                        restoreDraft(trimmed, filesToSend)
                    } else {
                        deleteFiles(filesToSend)
                    }
                    clearPendingSend(id)
                    error = e.reason
                }
            } finally {
                if (sendJob === coroutineContext[Job]) sendJob = null
            }
        }
        return true
    }

    /** Retries the last owner message after a failed or stopped answer. Messages with files send `again` so files never leave twice. */
    fun tryAgain(): Boolean {
        val lastOwner = state?.messages?.lastOrNull { it.isOwner } ?: return false
        if (lastOwner.files.isNotEmpty()) {
            return send(textOverride = lastOwner.text, againId = lastOwner.id, previewFiles = lastOwner.files)
        }
        return send(textOverride = lastOwner.text)
    }

    fun stop() {
        if (isStopping || isDeleting) return
        val currentApi = api() ?: return
        val inFlight = activeSend
        if (inFlight != null) {
            isStopping = true
            error = null
            val jobToCancel = sendJob
            sendJob = null
            scope.launch {
                jobToCancel?.cancelAndJoin()
                // Ends what the computer may still be doing with it; a dead connection never holds his words back.
                val ending = scope.launch { runCatching { currentApi.stopPluginChat() } }
                withTimeoutOrNull(STOP_WAIT_MS) { ending.join() }
                val reread = runCatching { currentApi.readPluginChat() }
                withContext(mainDispatcher) {
                    // A delete or a newer send started while stopping: do not overwrite it.
                    if (isDeleting || activeSend?.id != inFlight.id) return@withContext
                    isStopping = false
                    val confirmed = reread.getOrNull()
                    when {
                        reread.isSuccess && confirmed == null -> clearForGone(markGone = true)
                        confirmed != null && confirmed.messages.any { it.id == inFlight.id } -> {
                            // Computer already accepted the send: apply its state and stop any reply. Nothing was given
                            // back yet, so what is in the composer was written since and stays.
                            unconfirmed = null
                            applyState(confirmed)
                            deleteFiles(inFlight.files)
                            clearPendingSend(inFlight.id)
                            if (confirmed.isReplying) {
                                isStopping = true
                                scope.launch {
                                    try {
                                        currentApi.stopPluginChat()
                                    } catch (e: LifeError) {
                                        withContext(mainDispatcher) {
                                            isStopping = false
                                            error = e.reason
                                        }
                                    }
                                }
                            }
                        }
                        else -> {
                            // Not accepted (or acceptance unknown on network failure): give words & files back;
                            // `unconfirmed` keeps the same id so a later state read or retry never duplicates, and
                            // one that still arrives is stopped.
                            if (unconfirmed?.id == inFlight.id) unconfirmed = unconfirmed?.copy(stoppedByOwner = true)
                            if (confirmed != null) applyState(confirmed)
                            if (inFlight.isFromDraft && isPageOpen) {
                                restoreDraft(inFlight.text, inFlight.files)
                            } else {
                                deleteFiles(inFlight.files)
                            }
                            clearPendingSend(inFlight.id)
                        }
                    }
                }
            }
            return
        }
        if (state?.isReplying != true) return
        isStopping = true
        error = null
        scope.launch {
            try {
                currentApi.stopPluginChat()
            } catch (e: LifeError) {
                withContext(mainDispatcher) {
                    isStopping = false
                    error = e.reason
                }
            }
        }
    }

    fun delete() {
        if (isDeleting) return
        val currentApi = api() ?: return
        sendJob?.cancel()
        sendJob = null
        activeSend = null
        isStopping = false
        isRequestingDelete = true
        draftText = ""
        deleteInFlightFiles()
        clearPendingFiles()
        wipePreviewDir()
        pendingSend = null
        streamingReply = ""
        error = null
        scope.launch {
            try {
                currentApi.deletePluginChat()
                val reread = runCatching { currentApi.readPluginChat() }
                if (reread.isSuccess) {
                    val refreshed = reread.getOrNull()
                    withContext(mainDispatcher) {
                        if (refreshed == null) {
                            clearForGone(markGone = true)
                        } else {
                            applyState(refreshed)
                        }
                    }
                }
            } catch (e: LifeError) {
                withContext(mainDispatcher) {
                    isRequestingDelete = false
                    error = e.reason
                }
            }
        }
    }

    /** Called once when the side chat page leaves the stack: removes waiting (not in-flight) and preview temp files. */
    fun onPageClosed() {
        isPageOpen = false
        clearPendingFiles()
        wipePreviewDir()
        error = null
    }

    /** Drops everything in memory and on disk (on unpair / pairing change / ViewModel clear). */
    fun forget() {
        isPageOpen = false
        clearForGone(markGone = false)
        draftSwitches = PluginChatSwitches()
        draftModel = null
        isGone = false
    }

    private fun clearPendingSend(id: String) {
        if (pendingSend?.id == id) pendingSend = null
        if (activeSend?.id == id) activeSend = null
    }

    private fun restoreDraft(text: String, files: List<PendingFile>) {
        if (text.isNotEmpty()) draftText = if (draftText.isEmpty()) text else "$text\n$draftText"
        if (files.isNotEmpty()) {
            val existingIds = pendingFiles.mapTo(HashSet()) { it.id }
            val toRestore = files.filter { it.id !in existingIds && it.file.exists() }
            if (toRestore.isNotEmpty()) pendingFiles = toRestore + pendingFiles
        }
        if (inFlightFiles === files) inFlightFiles = emptyList()
    }

    /** Deletes waiting files that are not currently being uploaded; in-flight files are deleted when their send settles. */
    private fun clearPendingFiles() {
        val inFlightIds = inFlightFiles.mapTo(HashSet()) { it.id }
        val current = pendingFiles
        pendingFiles = emptyList()
        for (item in current) {
            if (item.id !in inFlightIds) item.file.delete()
        }
        if (inFlightIds.isEmpty()) pendingDir?.deleteRecursively()
    }

    private fun deleteInFlightFiles() {
        val files = inFlightFiles
        inFlightFiles = emptyList()
        deleteFiles(files)
    }

    private fun deleteFiles(files: List<PendingFile>) {
        val activeIds = pendingFiles.mapTo(HashSet()) { it.id }
        for (item in files) {
            if (item.id !in activeIds) item.file.delete()
        }
        if (inFlightFiles === files) inFlightFiles = emptyList()
        if (pendingFiles.isEmpty() && inFlightFiles.isEmpty()) pendingDir?.deleteRecursively()
    }

    private fun wipePreviewDir() {
        previewDir?.deleteRecursively()
    }

    private fun wipeCacheDirs() {
        pendingDir?.deleteRecursively()
        previewDir?.deleteRecursively()
    }

    companion object {
        private const val STOP_WAIT_MS = 1_000L
        internal const val PENDING_DIR = "plugin-chat-pending"
        internal const val PREVIEW_DIR = "plugin-chat-preview"
    }
}
