package com.ericedouard.life.press

import com.ericedouard.life.Pairing
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.spokenask.SpokenAskLiveAudio
import com.ericedouard.life.thread.AskedFrom
import com.ericedouard.life.thread.AskResult
import com.ericedouard.life.thread.MainSessionAct
import com.ericedouard.life.thread.WireEntry
import com.ericedouard.life.thread.withPressAnswer
import com.ericedouard.life.thread.askLife
import com.ericedouard.life.thread.readLifeConversation
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import okhttp3.OkHttpClient

/** A wake owns the button until it closes. Only the id and clocks survive a restart. */
internal class PressCoordinator(
    private val scope: CoroutineScope,
    private val queue: Presses,
    private val audio: SpokenAskLiveAudio,
    private val pairingId: () -> String?,
    private val voice: () -> Pairing?,
    private val http: (Pairing) -> OkHttpClient,
    private val api: () -> LifeAPI?,
    private val screen: () -> AskedFrom?,
    private val recording: () -> Boolean,
    private val receipt: () -> Unit,
    private val hurry: () -> Unit,
    private val clearReceipt: () -> Unit = {},
    private val onLiveVoiceAct: () -> Unit = {},
    private val pendingMs: Long = 180_000,
) {
    val pending = MutableStateFlow<List<Press>>(emptyList())

    private val expiry = java.util.concurrent.ConcurrentHashMap<String, kotlinx.coroutines.Job>()
    private val shared = java.util.concurrent.ConcurrentHashMap<String, Int>()

    internal fun trackReply(id: String, result: AskResult) {
        if (result is AskResult.Reply && result.acts.any { it is MainSessionAct.LiveVoice }) {
            scope.launch(Dispatchers.Main.immediate) { onLiveVoiceAct() }
        }
        if (result is AskResult.Reply && result.text.isEmpty() && result.replyEntry != null &&
            pending.value.any { it.id == id }
        ) shared[id] = result.replyEntry
    }

    fun receive(report: ButtonReport, paused: Boolean, wakeStart: Long?, wakeEnd: Long?, generation: Long = queue.generation, accepted: () -> Unit) {
        val pairing = pairingId()
        val item = queue.receive(report, pairing, wakeStart, wakeEnd, generation) ?: return
        accepted()
        if (wakeStart == null) start(item, pairing, paused, screen()) else hurry()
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
        for (item in queue.follow(pairing, entries)) start(item, pairing, false, null)
        val seen = mutableSetOf<String>()
        for (press in pending.value) {
            val own = entries.firstOrNull { it.pressId == press.id }
            val reply = shared[press.id]
            val resolved = own?.withPressAnswer(entries)
                ?: entries.firstOrNull { it.id == reply }?.copy(pressId = press.id)
            if (resolved?.isSettled == true) seen.add(press.id)
            else if (resolved != null) expireAfterSilence(press)
        }
        seen.forEach { shared.remove(it); expiry.remove(it)?.cancel() }
        if (pending.value.lastOrNull()?.let { it.id in seen } == true) clearReceipt()
        pending.update { list -> list.filterNot { it.id in seen } }
    }

    fun forget() {
        queue.disconnect()
        shared.clear()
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
            pending.update { it - press }
        })?.cancel()
    }

    private fun start(item: AcceptedPress, pairing: String?, paused: Boolean, from: AskedFrom?) {
        val press = item.press
        pending.update { it + press }
        expireAfterSilence(press)
        hurry()
        runCatching { receipt() }
        if (paused || pairing == null || !recording()) return
        val target = voice() ?: return
        val life = api() ?: return
        val epoch = audio.epoch
        scope.launch(Dispatchers.IO) {
            fun current() = recording() && pairingId() == pairing && audio.epoch == epoch
            item.ask(audio, pairing, from,
                stillRecording = ::current,
                hear = { clip -> hearPress(target, http(target), clip) { audio.maySend(clip, pairing) && current() } },
                send = { request, key ->
                    val result = AskResult.parse(life.askLife(request, key))
                    if (current()) trackReply(key, result)
                },
            )
        }
    }
}
