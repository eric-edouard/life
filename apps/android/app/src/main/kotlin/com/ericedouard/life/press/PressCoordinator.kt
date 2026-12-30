package com.ericedouard.life.press

import com.ericedouard.life.Pairing
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.pendant.LimitlessStatus
import com.ericedouard.life.spokenask.SpokenAskLiveAudio
import com.ericedouard.life.thread.AskRequest
import com.ericedouard.life.thread.AskResult
import com.ericedouard.life.thread.AskedFrom
import com.ericedouard.life.thread.MainSessionAct
import com.ericedouard.life.thread.PressAsk
import com.ericedouard.life.thread.WireEntry
import com.ericedouard.life.thread.askLife
import com.ericedouard.life.thread.readLifeConversation
import com.ericedouard.life.thread.withPressAnswer
import java.time.Instant
import java.util.concurrent.ConcurrentHashMap
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import okhttp3.OkHttpClient

/** One local press shown in the thread until Life's entry settles or replaces it. */
data class PendingPress(
    val press: Press,
    val mode: PressMode = PressMode.Recording,
    val timedOut: Boolean = false,
) {
    val id: String get() = press.id
    val at: Long get() = press.at
    val isPaused: Boolean get() = mode == PressMode.Paused
}

/** A wake owns the button until it closes. Only the id, mode and clocks survive a restart. */
class PressCoordinator(
    private val scope: CoroutineScope,
    private val queue: Presses,
    private val audio: SpokenAskLiveAudio,
    private val pairingId: () -> String?,
    private val voice: () -> Pairing?,
    private val http: (Pairing) -> OkHttpClient,
    private val api: () -> LifeAPI?,
    private val screen: () -> AskedFrom?,
    private val recording: () -> Boolean,
    private val receipt: (isPaused: Boolean) -> Unit,
    private val hurry: () -> Unit,
    private val clearReceipt: () -> Unit = {},
    private val onLiveVoiceAct: (entry: Int) -> Unit = {},
    private val pressStatus: (suspend () -> LimitlessStatus?)? = null,
    private val onFastEvent: (Map<String, String>) -> Unit = {},
    private val clockMs: () -> Long = System::currentTimeMillis,
    private val pendingMs: Long = 180_000,
) {
    val pending = MutableStateFlow<List<PendingPress>>(emptyList())

    private val expiry = ConcurrentHashMap<String, Job>()
    private val shared = ConcurrentHashMap<String, Int>()
    private val pausedInFlight = ConcurrentHashMap.newKeySet<String>()
    private val reported = ConcurrentHashMap.newKeySet<String>()

    private fun emitOnce(pressId: String, metrics: PressFastMetrics) {
        if (reported.add(pressId)) emit(pressId, metrics)
    }

    private fun emit(pressId: String, metrics: PressFastMetrics) {
        runCatching { onFastEvent(metrics.toFields() + ("id" to pressId)) }
    }

    internal fun trackReply(id: String, result: AskResult) {
        if (result is AskResult.Reply && result.acts.any { it is MainSessionAct.LiveVoice }) {
            scope.launch(Dispatchers.Main.immediate) { onLiveVoiceAct(result.entry) }
        }
        if (result is AskResult.Reply && result.text.isEmpty() && result.replyEntry != null &&
            pending.value.any { it.id == id }
        ) shared[id] = result.replyEntry
    }

    fun receive(
        report: ButtonReport,
        mode: PressMode,
        wakeStart: Long?,
        wakeEnd: Long?,
        generation: Long = queue.generation,
        accepted: () -> Unit,
    ) {
        val pairing = pairingId()
        val item = queue.receive(report, pairing, wakeStart, wakeEnd, generation, mode) ?: return
        accepted()
        if (wakeStart == null) start(item, pairing, screen()) else hurry()
    }

    /** Called on fresh mode evidence (confirmed command, long press, or drain pages). */
    fun onModeEvidence(mode: PressMode) {
        if (mode == PressMode.Unknown) return
        val pairing = pairingId() ?: return
        val resolvedPaused = queue.resolveUnknown(pairing, mode)
        if (mode != PressMode.Paused || resolvedPaused.isEmpty()) return
        pending.update { list ->
            val byId = list.associateBy { it.id }
            val updated = list.map { item ->
                if (resolvedPaused.any { it.id == item.id }) item.copy(mode = PressMode.Paused, timedOut = false) else item
            }
            val missing = resolvedPaused.filter { it.id !in byId }.map { PendingPress(it, PressMode.Paused) }
            updated + missing
        }
        resolvedPaused.forEach { expiry.remove(it.id)?.cancel() }
        runCatching { receipt(true) }
        resolvedPaused.forEach { press -> sendPaused(press, pairing, null) }
    }

    /** Sends any persisted paused presses not yet acknowledged (e.g. after offline or restart). */
    fun flushPaused() {
        val pairing = pairingId() ?: return
        val due = queue.pausedFor(pairing)
        if (due.isEmpty()) return
        pending.update { list ->
            val existing = list.mapTo(mutableSetOf()) { it.id }
            list + due.filter { it.id !in existing }.map { PendingPress(it, PressMode.Paused) }
        }
        due.forEach { press -> sendPaused(press, pairing, null) }
    }

    suspend fun refreshAfterRefusal(item: AcceptedPress) {
        val pairing = pairingId() ?: return
        val life = api() ?: return
        val history = life.readLifeConversation(includeHidden = true)
        if (life.pairingId == api()?.pairingId && pairing == pairingId()) {
            queue.follow(pairing, history.entries, item)
        }
    }

    fun follow(entries: List<WireEntry>) {
        val pairing = pairingId() ?: return
        for (item in queue.follow(pairing, entries)) start(item, pairing, null)
        queue.landed(pairing, entries.mapNotNullTo(mutableSetOf()) { it.pressId })
        flushPaused()
        val seen = mutableSetOf<String>()
        for (item in pending.value) {
            val press = item.press
            val own = entries.firstOrNull { it.pressId == press.id }
            val reply = shared[press.id]
            val resolved = own?.withPressAnswer(entries)
                ?: entries.firstOrNull { it.id == reply }?.copy(pressId = press.id)
            if (resolved?.isSettled == true) seen.add(press.id)
            else if (resolved != null && !item.isPaused) expireAfterSilence(press)
        }
        seen.forEach { shared.remove(it); expiry.remove(it)?.cancel(); reported.remove(it) }
        if (pending.value.lastOrNull()?.let { it.id in seen } == true) clearReceipt()
        pending.update { list -> list.filterNot { it.id in seen } }
    }

    fun forget() {
        queue.disconnect()
        shared.clear()
        pausedInFlight.clear()
        reported.clear()
        expiry.values.forEach { it.cancel() }
        expiry.clear()
        pending.value = emptyList()
        clearReceipt()
    }

    private fun expireAfterSilence(press: Press) {
        expiry.put(press.id, scope.launch {
            delay(pendingMs)
            expiry.remove(press.id)
            shared.remove(press.id)
            var becameTimedOut = false
            pending.update { list ->
                list.map { item ->
                    if (item.id == press.id && !item.isPaused) {
                        becameTimedOut = true
                        item.copy(timedOut = true)
                    } else item
                }
            }
            if (becameTimedOut) {
                if (pending.value.lastOrNull()?.id == press.id) clearReceipt()
                // Beside the press's own event: how it went first, then that nothing came of it.
                emit(press.id, PressFastMetrics("no_entry", reason = "timeout"))
            }
        })?.cancel()
    }

    private fun start(item: AcceptedPress, pairing: String?, from: AskedFrom?) {
        val press = item.press
        pending.update { list -> list.filterNot { it.id == press.id } + PendingPress(press, item.mode) }
        runCatching { receipt(item.mode == PressMode.Paused) }
        if (item.mode == PressMode.Paused) {
            if (pairing != null) sendPaused(press, pairing, from)
            else emitOnce(press.id, PressFastMetrics("paused", reason = "unpaired", via = "paused"))
            return
        }
        expireAfterSilence(press)
        hurry()
        if (pairing == null || !recording()) {
            emitOnce(press.id, PressFastMetrics("fallback", reason = if (pairing == null) "unpaired" else "recording_off"))
            return
        }
        val target = voice()
        val life = api()
        if (target == null || life == null) {
            emitOnce(press.id, PressFastMetrics("fallback", reason = "unpaired"))
            return
        }
        val epoch = audio.epoch
        scope.launch(Dispatchers.IO) {
            fun current() = recording() && pairingId() == pairing && audio.epoch == epoch
            val metrics = item.ask(
                audio, pairing, from,
                stillRecording = ::current,
                hear = { clip -> hearPress(target, http(target), clip) { audio.maySend(clip, pairing) && current() } },
                send = { request, key ->
                    val result = AskResult.parse(life.askLife(request, key))
                    if (result is AskResult.Reply || result is AskResult.Working) queue.landed(pairing, setOf(key))
                    if (current()) trackReply(key, result)
                },
                pressStatus = pressStatus,
                clockMs = clockMs,
            )
            emitOnce(press.id, metrics)
        }
    }

    private fun sendPaused(press: Press, pairing: String, from: AskedFrom?) {
        val life = api() ?: return
        if (!pausedInFlight.add(press.id)) return
        scope.launch(Dispatchers.IO) {
            val started = clockMs()
            try {
                val input = PressAsk(
                    id = press.id,
                    at = Instant.ofEpochMilli(press.at).toString(),
                    turns = emptyList(),
                    isPaused = true,
                )
                val result = AskResult.parse(life.askLife(AskRequest(press = input, screen = from), press.id))
                val sendMs = (clockMs() - started).coerceAtLeast(0L)
                if (result is AskResult.Reply || result is AskResult.Working) {
                    queue.landed(pairing, setOf(press.id))
                    if (pairingId() == pairing) trackReply(press.id, result)
                    emitOnce(press.id, PressFastMetrics("paused", via = "paused", sendMs = sendMs))
                }
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                // Offline or transient failure: remains persisted in PAUSED for retry.
            } finally {
                pausedInFlight.remove(press.id)
            }
        }
    }
}
