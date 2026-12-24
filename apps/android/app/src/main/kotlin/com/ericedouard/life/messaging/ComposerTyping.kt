package com.ericedouard.life.messaging

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/**
 * His typing indicator shown in a chat (ported from `ComposerTyping.swift`):
 * - Fires ONLY while both the owner's per-network switch (`signals.typing`) and the chat (`takes.typing`) allow it.
 * - First keystroke sends `true`; steady typing renews every 10 s (network timeout is 15 s), never more often.
 * - 10 s of idle, Send, emptying the field, leaving the page, or backgrounding sends `false` at once if currently on.
 * - Words loaded for him (not typed) never trigger typing.
 */
class ComposerTyping(
    private val scope: CoroutineScope,
    private val nowMs: () -> Long = System::currentTimeMillis,
    private val wait: suspend (Long) -> Unit = { delay(it) },
    private val act: (Boolean) -> Unit,
) {
    var isAllowed: Boolean = false
    private var onSinceMs: Long? = null
    private var idleJob: Job? = null
    private var loaded: String? = null

    /** Marks text placed into the field by code (not typed by the owner). */
    fun load(text: String) {
        loaded = text
    }

    /** Called whenever the field's text changes. */
    fun changed(to: String) {
        if (to == loaded) return
        loaded = null
        if (to.isEmpty()) {
            stop()
            return
        }
        if (!isAllowed) return
        val at = nowMs()
        val since = onSinceMs
        if (since == null || at - since >= EVERY_MILLIS) {
            act(true)
            onSinceMs = at
        }
        idleJob?.cancel()
        idleJob = scope.launch {
            wait(EVERY_MILLIS)
            stop()
        }
    }

    /** Turns typing off at once if it was on (Send, leaving page, app going away). */
    fun stop() {
        idleJob?.cancel()
        idleJob = null
        if (onSinceMs == null) return
        onSinceMs = null
        act(false)
    }

    companion object {
        const val EVERY_MILLIS = 10_000L
    }
}
