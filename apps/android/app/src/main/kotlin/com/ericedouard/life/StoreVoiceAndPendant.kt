package com.ericedouard.life

import com.ericedouard.life.dictation.OggOpusWriter
import com.ericedouard.life.pendant.LimitlessPage
import com.ericedouard.life.pendant.OmiLiveAudioBatch
import com.ericedouard.life.pendant.PendantKind
import com.ericedouard.life.pendant.RecordingState
import com.ericedouard.life.pendant.toPressMode
import com.ericedouard.life.pendant.SystemPendantNotices
import com.ericedouard.life.pendant.UploadWorker
import com.ericedouard.life.press.ButtonReport
import com.ericedouard.life.press.PressCoordinator
import com.ericedouard.life.press.PressMode
import com.ericedouard.life.settings.SettingsMap
import com.ericedouard.life.settings.SettingsView
import com.ericedouard.life.settings.phone.DiagnosticSanitizer
import com.ericedouard.life.spokenask.HeyLifeCheckMode
import com.ericedouard.life.spokenask.LiveOpusPacket
import com.ericedouard.life.spokenask.SpokenAskState
import com.ericedouard.life.voice.HeyLifeAudioController
import com.ericedouard.life.voice.OpusPcmDecoder
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.floatOrNull

/** Live pendant audio ingest, Hey Life wake/settings sync, and pendant button press coordination for `Store`. */
internal fun Store.createLiveAudio(): HeyLifeAudioController = HeyLifeAudioController(
    context = context,
    scope = scope,
    voicePairing = { pairing.pairing },
    currentVoicePairingId = ::currentVoicePairingId,
    httpClientFor = { voiceHttp(it) },
    api = ::api,
    isPlaybackHeard = { playbackOrNull?.isHeardByPendant == true },
    isDictating = { dictationCapture.isRecording || liveVoice.isHearing },
    quietOutbox = { quietOutbox },
    hapticsEnabled = { settings.phone.value.isHapticsOn != false },
    encodeOggOpus = { packets ->
        runCatching {
            val writer = OggOpusWriter(sampleRate = OpusPcmDecoder.TARGET_SAMPLE_RATE, channels = 1)
            packets.forEachIndexed { idx, pkt ->
                writer.writePacket(pkt, samples48k = OggOpusWriter.packetSamples48k(pkt), isLast = idx == packets.lastIndex)
            }
            writer.finish()
        }.getOrNull()
    },
    onClosedWake = { pairing, wake -> pendant.presses.resolve(pairing, wake, false) },
    onAskHeard = { heyLifeAskTransport.heard(it) },
    sendVerified = { send, onProgress -> heyLifeAskTransport.sendVerified(send, onProgress) },
    cancelTurn = { wakeStartMs, wroteAtMs, cancelReason ->
        heyLifeAskTransport.cancelTurn(wakeStartMs, wroteAtMs, cancelReason)
    },
)

internal fun Store.createPresses(): PressCoordinator = PressCoordinator(
    scope, pendant.presses, liveAudio.liveAudio, ::currentVoicePairingId,
    { pairing.pairing }, ::voiceHttp, ::api, { foreground.current?.readScreenInFront() },
    {
        liveAudio.liveAudio.transcriptionOn == true && pendant.isSyncOn && pendant.recorder != null &&
            pendant.status.value.recording !is RecordingState.Paused
    },
    receipt = { isPaused -> SystemPendantNotices(context).pressed(isPaused) },
    hurry = { UploadWorker.start(context, now = true) },
    clearReceipt = { SystemPendantNotices(context).clearPress() },
    onLiveVoiceAct = ::startLiveVoiceAskedIn,
    pressStatus = {
        if (pendant.kind == PendantKind.Limitless) {
            pendant.pressStatus?.await()?.let {
                com.ericedouard.life.press.PressSilenceStatus(
                    isNotRecording = it.recording == com.ericedouard.life.pendant.RecordingReport.NotRecording,
                    newestPage = it.storage?.newest,
                )
            }
        } else null
    },
    onFastEvent = { fields ->
        val event = DiagnosticSanitizer.event("press.fast", fields, System.currentTimeMillis())
            ?: return@PressCoordinator
        scope.launch(Dispatchers.IO) { runCatching { voiceReports()?.postEvent(event) } }
    },
)

internal fun Store.doOnButton(report: ButtonReport, mode: PressMode, hurryCopy: () -> Unit) {
    val pairingAtPress = currentVoicePairingId()
    val generation = pendant.presses.generation
    scope.launch {
        if (currentVoicePairingId() != pairingAtPress) return@launch
        val wake = heyLife.state.value?.takeIf {
            it.phase == SpokenAskState.Phase.Listening
        }
        presses.receive(report, mode, wake?.wakeStartMs, wake?.firstWakeEndMs, generation) {
            if (wake != null) heyLife.finishAtButton(wake.id, report.at)
            hurryCopy()
        }
        // Its mode may have become known while the press was on its way here.
        if (mode == PressMode.Unknown) presses.onModeEvidence(pendant.status.value.recording.toPressMode())
    }
}

internal fun Store.syncHeyLifeSettings(view: SettingsView) {
    liveAudio.liveAudio.transcription((view.setting("transcription")?.let(settingsModel::shown) as? JsonPrimitive)?.booleanOrNull)
    val enabled = (view.setting(SettingsMap.HEY_LIFE)?.let(settingsModel::shown) as? JsonPrimitive)?.booleanOrNull == true
    val threshold = (view.setting("voice.heyLifeThreshold")?.let(settingsModel::shown) as? JsonPrimitive)?.floatOrNull
    val checkRaw = (view.setting(SettingsMap.HEY_LIFE_CHECK)?.let(settingsModel::shown) as? JsonPrimitive)?.contentOrNull
    liveAudio.syncSettings(enabled, threshold, HeyLifeCheckMode.of(checkRaw))
}

internal fun Store.doOnLivePendantPage(page: LimitlessPage) {
    if (currentVoicePairingId() == null) return
    val chunks = page.audioChunks()
    if (chunks.isNotEmpty()) {
        val now = System.currentTimeMillis()
        val pageOpenedAt = page.openedAt
        val pageUptime = page.uptime
        val packets = ArrayList<LiveOpusPacket>()
        val rawPackets = ArrayList<ByteArray>()
        for (chunk in chunks) {
            var packetMs = chunk.startMs
            val chunkOffset = if (pageOpenedAt != null) maxOf(chunk.startMs - pageOpenedAt, 0L) else 0L
            var packetUptime = pageUptime?.let { it + chunkOffset }
            for (packet in chunk.opusPackets) {
                packets += LiveOpusPacket(packetMs, page.boot, page.index, packetUptime, packet)
                rawPackets += packet
                packetMs += HeyLifeAudioController.LIVE_PACKET_MS
                packetUptime = packetUptime?.plus(HeyLifeAudioController.LIVE_PACKET_MS)
            }
        }
        liveAudio.onLivePackets(
            pageIndex = page.index,
            startMs = chunks.first().startMs,
            packets = packets,
            rawPackets = rawPackets,
            receivedAtMillis = now,
        )
    }
    // After its sound: whoever waits for this page's end finds its words already there.
    liveAudio.liveAudio.recordPageEnd(page.boot, page.index, page.endsWithStopSession, hasAudio = chunks.isNotEmpty() || page.audioMillis > 0)
}

internal fun Store.doOnLiveOmiAudio(batch: OmiLiveAudioBatch) {
    if (batch.packets.isEmpty()) return
    if (currentVoicePairingId() == null) return
    var packetMs = batch.startMillis
    val packets = batch.packets.map { packet ->
        LiveOpusPacket(packetMs, boot = 0L, pageIndex = batch.pageIndex, uptimeMs = null, data = packet).also {
            packetMs += HeyLifeAudioController.LIVE_PACKET_MS
        }
    }
    liveAudio.onLivePackets(
        pageIndex = batch.pageIndex,
        startMs = batch.startMillis,
        packets = packets,
        rawPackets = batch.packets,
        receivedAtMillis = batch.receivedAtMillis,
    )
}
