package com.ericedouard.life.pendant

import com.ericedouard.life.press.ButtonReport
import com.ericedouard.life.press.PressMode

import java.util.TreeSet
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.ReceiveChannel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.selects.onTimeout
import kotlinx.coroutines.selects.select

/** A Limitless Pendant over one link. Both ways throw once the link is lost. */
interface LimitlessDevice {
    /** Its request number, which an answer may carry. */
    suspend fun send(command: LimitlessCommand): Long

    /** One fragment each. */
    val notifications: ReceiveChannel<ByteArray>

    /** Its level, 0 to 100; null when it doesn't say. */
    suspend fun battery(): Int?
}

/**
 * Copies a Limitless Pendant for as long as its link holds, as the iPhone's `DrainCoordinator` does: it is asked for its
 * pages once, sends those it kept and then each new one as it is sealed, and records all the while. A page is freed only
 * once it is fsync'd here, and never across one that didn't come. Whatever is on a page, it is kept and uploaded as it came:
 * the server reads it, and knows one it can't read as a gap.
 */
class LimitlessCopies(
    /** Its address. */
    private val pendant: String,
    private val store: PendantStore,
    private val outbox: Outbox,
    private val alerts: PendantAlerts,
    /** Keeps the phone awake a minute more. */
    private val stayAwake: () -> Unit,
    /** All that came is stored: the phone may sleep until the next page wakes it. */
    private val rest: () -> Unit,
    /** Sends what waits; `isNew`: some of it just came. */
    private val upload: (isNew: Boolean) -> Unit,
    /** He pressed its button once; `mode`: what the phone knew of recording (never collapses Unknown to Recording). */
    private val pressed: (ButtonReport, PressMode) -> Unit,
    private val phoneFree: () -> Long,
    private val watchedMillis: () -> Long,
    private val now: () -> Long = System::currentTimeMillis,
    private val waits: Waits = Waits(),
    private val onLivePage: ((LimitlessPage) -> Unit)? = null,
    private val wantedLight: () -> Int? = { null },
) {
    data class Waits(
        val reply: Long = 10_000,
        /** With pages still to come, this long without one ends the wait. */
        val idle: Long = 5_000,
        /** Pages that come together are stored together. */
        val flush: Long = 500,
        /** Between two questions whether it paused or resumed. */
        val confirm: Long = 1_000,
    )

    /** What the phone has of the Pendant's pages since it connected; the numbers are the Pendant's own. */
    private class Pages(val oldest: Long, var newest: Long) {
        /** The end of the unbroken run from `oldest` that came on this link and is stored. */
        var through = oldest - 1
            private set
        private val ahead = TreeSet<Long>()
        var freed = oldest - 1

        fun stored(page: Long) {
            if (page <= through || page < oldest) return
            ahead += page
            while (ahead.remove(through + 1)) through++
            newest = maxOf(newest, page)
        }

        /** Pages it holds and this phone doesn't yet. */
        val left get() = maxOf(newest - through, 0)

        /** The newest page is the one being written: it comes once sealed. */
        val isWhole get() = through >= newest - 1
    }

    private val reassembler = Reassembler()

    /** Came and not stored yet. */
    private val waiting = mutableListOf<LimitlessPage>()

    /** From this page on, its clock is the one this phone set; null once a page said how that clock runs. */
    private var clockFrom: Long? = null
    private var millisRead = 0L
    private var pagesRead = 0L

    /** Some came since the last look. */
    private var hasNew = false
    private var filesReady = 0
    private var isLive = false

    /** Returns never: it copies until the link, a copy or the phone fails. */
    suspend fun serve(device: LimitlessDevice, settled: () -> Unit): Nothing {
        try {
            stayAwake()
            store.pressGate.linked()
            // Asked before this link was up, he may have changed his mind since.
            store.recordingAsked.tryReceive()
            store.lightAsked.tryReceive()
            store.pressStatusAsked.tryReceive().getOrNull()?.result?.complete(null)
            // Set on each link: without it, a Pendant that started again would not record.
            device.send(LimitlessCommand.SetClock(now()))
            val info = ask(device, LimitlessCommand.DeviceInfo) { (it as? LimitlessMessage.Info)?.info }
            beginLife(info)
            applyWantedLight(device)
            while (true) copyLife(device, settled)
        } finally {
            cancelPressStatusProbe()
            recording.linkLost()
            tellRecording()
            outbox.close()
            // What came before the link dropped never waits for the next one.
            upload(false)
            alerts.copyEnded()
            tellStorage()
        }
    }

    /** Its storage's free share, as it said on this link; told once a copy ended, whole or not. */
    private var storageFree: Double? = null

    /** Some was freed since it said so. */
    private var hasFreedSince = false

    private fun tellStorage() {
        storageFree?.let(alerts::pendantStorage)
        val free = phoneFree()
        store.change { it.copy(phoneFree = free) }
        alerts.phoneStorage(free)
    }

    /** Whose pages come, and of which life of its flash: another's never go under numbers already used. */
    private fun beginLife(info: LimitlessInfo?) = synchronized(outbox) {
        val life = info?.flashLife
        if (store.lifeOmi != pendant) {
            store.recordingBefore = null
            store.recording = store.newRecordingControl(null)
        }
        val isAnother = store.lifeOmi != pendant || life != null && store.flashLife != null && life != store.flashLife
        if (isAnother) store.newLife(pendant, ringId = null, flashLife = life)
        else if (life != null) store.flashLife = life
        if (info != null) store.change { it.copy(omi = it.omi.copy(firmware = info.firmware, model = MODEL, firmwareAt = now())) }
    }

    /** Copies one life of its flash. Returns when it turns out to have been cleared: its numbers began again. */
    private suspend fun copyLife(device: LimitlessDevice, settled: () -> Unit) {
        waiting.clear()
        // One bonded with another device leaves this phone unanswered here.
        val storage = status(device, null)
        val pages = Pages(storage.oldest, storage.newest)
        clockFrom = maxOf(storage.oldest, storage.newest + 1)
        alerts.answered(pages.left)
        device.send(LimitlessCommand.SendPages)
        while (true) {
            if (!catchUp(device, pages)) return
            finishCopy(device, pages, settled)
            if (!holdUntilNextLook(device, pages)) return
            stayAwake()
            if (!flush(pages)) return
            free(device, pages)
            pages.newest = maxOf(pages.newest, status(device, pages).newest)
        }
    }

    /** Until every sealed page is here; false on a cleared flash. */
    private suspend fun catchUp(device: LimitlessDevice, pages: Pages): Boolean {
        var askedAgainAt: Long? = null
        if (!pages.isWhole) report(pages)
        while (!pages.isWhole) {
            val message = next(device, if (waiting.isEmpty()) waits.idle else waits.flush)
            if (message != null) take(device, message, pages)
            val isQuiet = message == null && waiting.isEmpty()
            if (waiting.size >= FREE_EVERY || message == null) {
                if (!flush(pages)) return false
                if (pages.through - pages.freed >= FREE_EVERY) free(device, pages)
                report(pages)
            }
            if (!isQuiet) continue
            // One didn't come: asked for once more, then the link starts over. Never skipped, so nothing after it is freed.
            if (askedAgainAt == pages.through) throw ProtocolException("page ${pages.through + 1} never came")
            askedAgainAt = pages.through
            device.send(LimitlessCommand.SendPages)
        }
        return flush(pages)
    }

    private suspend fun finishCopy(device: LimitlessDevice, pages: Pages, settled: () -> Unit) {
        recording.paged(sign)
        tellRecording()
        free(device, pages)
        outbox.close()
        settled()
        store.change { it.copied(now()).copy(queued = outbox.count) }
        upload(hasNew)
        hasNew = false
        alerts.copied()
        alerts.saved(true)
        alerts.copyEnded()
        // How full it was before is no news of one just emptied.
        if (hasFreedSince) ask(device, LimitlessCommand.DeviceStatus, pages) { (it as? LimitlessMessage.Status)?.status?.storage }
        tellStorage()
        if (now() - store.status.value.omi.batteryAt !in 0..BATTERY_EVERY_MILLIS) {
            attempt { device.battery() }.getOrNull()?.let {
                store.batteryRead(OmiBattery(it, isCharging), now())
                alerts.battery(it, isCharging)
            }
        }
    }

    /** Stores each page as it is sealed, until it is time to look again or he asks; false on a cleared flash. */
    private suspend fun holdUntilNextLook(device: LimitlessDevice, pages: Pages): Boolean = coroutineScope {
        // Undispatched: what he asks from here on is never taken for asked during the copy.
        val look = launch(start = CoroutineStart.UNDISPATCHED) { store.nextCopy.pause(LinkKeeper.COPY_EVERY_MILLIS, watchedMillis()) }
        isLive = true
        try {
            rest()
            while (look.isActive) {
                val message = next(device, if (waiting.isEmpty()) null else waits.flush, look)
                if (message != null) {
                    stayAwake()
                    take(device, message, pages)
                } else {
                    if (!flush(pages)) return@coroutineScope false
                    sign?.let(recording::paged)
                    tellRecording()
                    if (pages.through - pages.freed >= FREE_EVERY) free(device, pages)
                    rest()
                }
            }
            true
        } finally {
            isLive = false
            cancelPressStatusProbe()
            look.cancel()
        }
    }

    private suspend fun take(device: LimitlessDevice, reply: LimitlessReply, pages: Pages?) {
        if (reply.isRefused && reply.request != null && reply.request == confirming?.command) {
            recording.failed()
            tellRecording()
        }
        when (val message = reply.content) {
            // Before its status said where its pages begin, one is left: it comes again.
            is LimitlessMessage.Page -> if (pages != null) {
                waiting += message.page
                if (isLive) onLivePage?.invoke(message.page)
            }
            is LimitlessMessage.Status -> {
                message.status.storage?.let { storage ->
                    if (pages != null) pages.newest = maxOf(pages.newest, storage.newest)
                    storage.free?.let { free ->
                        store.change { it.copy(omi = it.omi.copy(storageFree = free)) }
                        storageFree = free
                        hasFreedSince = false
                    }
                }
                isCharging = message.status.isCharging
                pressStatusPending?.let { pending ->
                    if (reply.request == pending.requestId) {
                        pressStatusPending = null
                        pending.deferred.complete(message.status)
                    }
                }
                message.status.recording?.let { report ->
                    val asked = recording.asked
                    // An answer without a number is to the only question open.
                    val isAnswer = confirming?.question.let { it != null && (reply.request ?: it) == it }
                    recording.reported(report, now(), isAnswer)
                    tellRecording(isHis = asked != null && recording.asked == null)
                }
            }
            is LimitlessMessage.Button -> {
                store.pressGate.accept(message, Uploader.LIMITLESS_SOURCE, now())?.let {
                    val mode = when (recording.state) {
                        is RecordingState.Paused -> PressMode.Paused
                        is RecordingState.Recording -> PressMode.Recording
                        else -> PressMode.Unknown
                    }
                    pressed(it.copy(device = pendant), mode)
                }
                if (message.isHeld) {
                    recording.toggled()
                    tellRecording()
                    device.send(LimitlessCommand.DeviceStatus)
                }
            }
            is LimitlessMessage.Info, LimitlessMessage.Other -> {}
        }
    }

    private var isCharging: Boolean? = null

    // Pause and resume.

    private val recording get() = store.recording

    /** What the pages of this link say of its recording. */
    private var sign: RecordingSign? = null

    /** His request under way: only its status, asked for after the command, says whether it was met. */
    private class Confirming(val command: Long, val until: Long, var question: Long?, var askAt: Long)

    private var confirming: Confirming? = null

    /** A numbered DeviceStatus asked at a button press; never overlaps another open query or copy. */
    private class PendingStatusProbe(val requestId: Long, val until: Long, val deferred: CompletableDeferred<LimitlessStatus?>)

    private var pressStatusPending: PendingStatusProbe? = null
    private var statusQueryOpen = false

    private suspend fun askPressStatus(device: LimitlessDevice, probe: PendantStore.PressStatusProbe) {
        if (!isLive || confirming != null || pressStatusPending != null || statusQueryOpen) {
            probe.result.complete(null)
            return
        }
        val requestId = device.send(LimitlessCommand.DeviceStatus)
        pressStatusPending = PendingStatusProbe(
            requestId = requestId,
            until = System.nanoTime() + minOf(waits.reply, PRESS_STATUS_WAIT_MS) * 1_000_000,
            deferred = probe.result,
        )
    }

    private fun cancelPressStatusProbe() {
        pressStatusPending?.let {
            pressStatusPending = null
            it.deferred.complete(null)
        }
    }

    private suspend fun askRecording(device: LimitlessDevice, toRecord: Boolean) {
        if (!recording.ask(toRecord)) return
        tellRecording()
        val command = device.send(if (toRecord) LimitlessCommand.StartRecording else LimitlessCommand.StopRecording)
        confirming = Confirming(command, until = System.nanoTime() + waits.reply * 1_000_000, question = null, askAt = System.nanoTime())
    }

    /** It may take a moment to obey: asked until it says so, or its time is over. */
    private suspend fun confirm(device: LimitlessDevice) {
        val open = confirming ?: return
        if (recording.asked == null) confirming = null
        else if (System.nanoTime() >= open.until) {
            confirming = null
            recording.failed()
            tellRecording()
        } else {
            open.question = device.send(LimitlessCommand.DeviceStatus)
            open.askAt = System.nanoTime() + waits.confirm * 1_000_000
        }
    }

    /** `isHis`: he asked for it here, so he sees it here. */
    private fun tellRecording(isHis: Boolean = false) {
        val state = recording.state
        if (state != store.status.value.recording) store.change { it.copy(recording = state) }
        alerts.recording(state, isHis, recording.hasStoppedByItself)
    }

    /** Stores what waits. False when a page came back with other bytes at a number this phone holds: the flash was cleared,
     * and what it now holds goes into a new life. Nothing more is freed in the old one. */
    private fun flush(pages: Pages): Boolean {
        if (waiting.isEmpty()) return true
        if (!outbox.hasRoom()) throw PhoneFull()
        synchronized(outbox) {
            val base = store.lifeBase
            val durable = waiting.take(outbox.append(Uploader.LIMITLESS_SOURCE, waiting.map { base + it.index to it.raw }))
            for (page in durable) {
                pages.stored(page.index)
                noteClock(base + page.index, page)
                page.recordingSign?.let { if (it.at >= (sign?.at ?: 0)) sign = it }
                millisRead += page.audioMillis
                pagesRead++
                hasNew = true
                if (page.audioMillis > 0) store.lastRecordAt = now()
            }
            if (durable.size < waiting.size) {
                store.newLife(pendant, ringId = null, flashLife = store.flashLife)
                return false
            }
        }
        waiting.clear()
        return true
    }

    /** Before the page can be uploaded: what times it goes with it. */
    private fun noteClock(page: Long, of: LimitlessPage) {
        if (of.uptime == null) return
        if (store.pendantBoot != of.boot) store.pendantBoot = of.boot
        if (of.index < (clockFrom ?: return)) return
        val anchor = LimitlessClock.anchor(page, of, now()) ?: return
        store.clockAnchors += anchor
        clockFrom = null
    }

    private suspend fun free(device: LimitlessDevice, pages: Pages) {
        if (pages.through <= pages.freed) return
        device.send(LimitlessCommand.Free(pages.through))
        pages.freed = pages.through
        hasFreedSince = true
        alerts.copied()
    }

    private fun report(pages: Pages) {
        stayAwake()
        val recordMillis = if (pagesRead > 0) maxOf(millisRead / pagesRead, 1) else TYPICAL_PAGE_MILLIS
        store.change { it.copying(pages.left, now()).copy(queued = outbox.count, recordMillis = recordMillis) }
        val files = outbox.files().size
        if (files > filesReady) upload(false)
        filesReady = files
    }

    private suspend fun status(device: LimitlessDevice, pages: Pages?): LimitlessStatus.Storage =
        ask(device, LimitlessCommand.DeviceStatus, pages) { (it as? LimitlessMessage.Status)?.status?.storage } ?: throw NoAnswer()

    /** Its answer to `command`: accepts the reply carrying its request number, or an unnumbered one when the firmware omits it. */
    private suspend fun <T : Any> ask(device: LimitlessDevice, command: LimitlessCommand, pages: Pages? = null, answer: (LimitlessMessage) -> T?): T? {
        statusQueryOpen = true
        try {
            val request = device.send(command)
            val until = System.nanoTime() + waits.reply * 1_000_000
            while (true) {
                val left = (until - System.nanoTime()) / 1_000_000
                val message = (if (left > 0) next(device, left) else null) ?: return null
                take(device, message, pages)
                if (message.request != null && message.request != request) continue
                answer(message.content)?.let { return it }
            }
        } finally {
            statusQueryOpen = false
        }
    }

    private suspend fun applyWantedLight(device: LimitlessDevice, level: Int? = wantedLight()) {
        val wanted = level?.coerceIn(0, 100) ?: return
        if (wanted == store.lastLightBrightnessSent) return
        attempt { device.send(LimitlessCommand.SetLedBrightness(wanted)) }.onSuccess {
            store.lastLightBrightnessSent = wanted
        }
    }

    /** Its next whole message; null once `millis` passed without a notification, or `until` ended. */
    @OptIn(ExperimentalCoroutinesApi::class)
    private suspend fun next(device: LimitlessDevice, millis: Long?, until: Job? = null): LimitlessReply? {
        while (true) {
            currentCoroutineContext().ensureActive()
            // His switch, and the questions it takes, never wait for a long copy.
            val question = confirming?.let { maxOf((it.askAt - System.nanoTime()) / 1_000_000, 0) }
            val probeWait = pressStatusPending?.let { maxOf((it.until - System.nanoTime()) / 1_000_000, 0) }
            // A notification is taken or left whole: a time that runs out loses none.
            val notification = select<ByteArray?> {
                device.notifications.onReceive { it }
                store.recordingAsked.onReceive { toRecord -> askRecording(device, toRecord); NOTHING }
                store.lightAsked.onReceive { level -> applyWantedLight(device, level); NOTHING }
                store.pressStatusAsked.onReceive { probe -> askPressStatus(device, probe); NOTHING }
                if (question != null) onTimeout(question) { confirm(device); NOTHING }
                if (probeWait != null) onTimeout(probeWait) { cancelPressStatusProbe(); NOTHING }
                if (until != null) until.onJoin { null }
                if (millis != null) onTimeout(millis) { null }
            } ?: return null
            if (notification === NOTHING) continue
            try {
                return LimitlessReply.of(reassembler.accept(Fragment.of(notification)) ?: continue)
            } catch (_: ProtocolException) {
                // Garbled: a page lost this way is missed, and asked for again.
            }
        }
    }

    companion object {
        private val NOTHING = ByteArray(0)
        private const val MODEL = "Limitless Pendant"
        const val FREE_EVERY = 25
        private const val BATTERY_EVERY_MILLIS = 60_000L

        /** Until its own pages say: 254 of them held 4 minutes of audio (`docs/voice/pendant.md`). */
        private const val TYPICAL_PAGE_MILLIS = 1_000L
        private const val PRESS_STATUS_WAIT_MS = 1_500L
    }
}

/** It connected and never answered: another device holds its bond, or it needs a restart. */
class NoAnswer : Exception("the pendant didn't answer")
