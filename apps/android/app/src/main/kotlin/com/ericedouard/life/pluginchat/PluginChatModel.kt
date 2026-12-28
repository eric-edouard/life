package com.ericedouard.life.pluginchat

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.util.UUID

/**
 * In-memory state for the single plugin chat. Nothing here is ever written to disk, saved instance state,
 * notifications, search, or logs.
 */
class PluginChatModel(
    private val api: () -> LifeAPI?,
    private val scope: CoroutineScope,
    private val mainDispatcher: CoroutineDispatcher = Dispatchers.Main.immediate,
    private val newId: () -> String = { UUID.randomUUID().toString() },
    private val reconnectDelayMs: (Int) -> Long = { failures ->
        val shift = (failures - 1).coerceIn(0, 3)
        (1_000L shl shift).coerceAtMost(10_000L)
    },
) {
    data class PendingSend(val id: String, val text: String)

    var state by mutableStateOf<PluginChatState?>(null)
        private set
    var streamingReply by mutableStateOf("")
        private set
    var draftSwitches by mutableStateOf(PluginChatSwitches())
        private set
    var draftModel by mutableStateOf<PluginChatModelChoice?>(null)
        private set
    /** In-memory only composer draft (never persisted or put in saved instance state). */
    var draftText by mutableStateOf("")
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

    /** A send Life may have taken though no answer came: the same words again go under the same id, so Life takes them once. */
    private var unconfirmed: PendingSend? = null
    private var switchesDirty = false
    private var modelDirty = false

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

    internal fun applyState(next: PluginChatState) {
        val wasDeleting = isDeleting
        val hadMessages = state?.hasMessages == true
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
            (next.isReplying || next.isDeleting || next.messages.any { it.id == pending.id })
        ) {
            pendingSend = null
        }
        unconfirmed?.takeIf { sent -> next.messages.any { it.id == sent.id } }?.let { sent ->
            unconfirmed = null
            if (draftText.trim() == sent.text) {
                draftText = ""
                error = null
            }
        }

        if (next.isDeleting) {
            unconfirmed = null
            isRequestingDelete = false
            draftText = ""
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
                error = null
            }
            if (!switchesDirty) draftSwitches = next.switches.normalized()
            if (!modelDirty) draftModel = next.model
        } else {
            isRequestingDelete = false
        }
    }

    private fun clearForGone(markGone: Boolean) {
        state = null
        streamingReply = ""
        pendingSend = null
        unconfirmed = null
        isRequestingDelete = false
        isStopping = false
        draftText = ""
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
                error = e.reason
            }
        }
    }

    fun send(textOverride: String? = null): Boolean {
        val currentState = state ?: return false
        if (currentState.isReplying || isDeleting || currentState.unavailable != null || pendingSend != null) return false
        val trimmed = (textOverride ?: draftText).trim()
        if (trimmed.isEmpty()) return false
        val currentApi = api() ?: return false

        val id = unconfirmed?.takeIf { it.text == trimmed }?.id ?: newId()
        val modelId = effectiveModel.id
        val switches = effectiveSwitches
        pendingSend = PendingSend(id, trimmed)
        unconfirmed = pendingSend
        error = null
        streamingReply = ""
        if (textOverride == null) draftText = ""

        scope.launch {
            try {
                currentApi.sendPluginChat(id, trimmed, modelId, switches)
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
                                pendingSend = null
                                error = "Couldn't confirm the message. Try again."
                                if (draftText.isEmpty()) draftText = trimmed
                            }
                        }
                    }
                }
            } catch (e: LifeError) {
                withContext(mainDispatcher) {
                    if (pendingSend?.id == id) pendingSend = null
                    error = e.reason
                    if (textOverride == null && draftText.isEmpty()) draftText = trimmed
                }
            }
        }
        return true
    }

    /** Retries the last owner message after a failed or stopped answer. */
    fun tryAgain(): Boolean {
        val lastOwnerText = state?.messages?.lastOrNull { it.isOwner }?.text ?: return false
        return send(textOverride = lastOwnerText)
    }

    fun stop() {
        if (state?.isReplying != true || isStopping) return
        val currentApi = api() ?: return
        isStopping = true
        error = null
        scope.launch {
            try {
                currentApi.stopPluginChat()
            } catch (e: LifeError) {
                isStopping = false
                error = e.reason
            }
        }
    }

    fun delete() {
        if (isDeleting) return
        val currentApi = api() ?: return
        isRequestingDelete = true
        draftText = ""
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

    /** Drops everything in memory (on unpair / pairing change / ViewModel clear). */
    fun forget() {
        clearForGone(markGone = false)
        draftSwitches = PluginChatSwitches()
        draftModel = null
        isGone = false
    }
}

/** Short placeholder for the composer field (`Example Large` -> `Message Example`). */
internal fun pluginChatPlaceholder(modelName: String): String {
    val first = modelName.trim().substringBefore(' ').ifEmpty { null }
    return if (first != null) "Message $first" else "Message"
}
