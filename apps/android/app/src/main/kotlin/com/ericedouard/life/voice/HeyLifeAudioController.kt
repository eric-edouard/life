package com.ericedouard.life.voice

import android.content.Context
import com.ericedouard.life.Pairing
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.heylife.HeyLifeAPI
import com.ericedouard.life.heylife.HeyLifeAudioWindow
import com.ericedouard.life.heylife.HeyLifeLiveCoordinator
import com.ericedouard.life.heylife.HeyLifeServerError
import com.ericedouard.life.heylife.LiveOpusPacket
import com.ericedouard.life.heylife.PendingWakeCancel
import com.ericedouard.life.heylife.QuietInterval
import com.ericedouard.life.heylife.hasExcessiveLossOrRestart
import com.ericedouard.life.heylife.isHeyLifeRangeQuiet
import com.ericedouard.life.spokenask.HeyLifeCheckMode
import com.ericedouard.life.spokenask.HeyLifeCues
import com.ericedouard.life.spokenask.HeyLifeSendOutcome
import com.ericedouard.life.spokenask.HeyLifeSession
import com.ericedouard.life.spokenask.HeyLifeThreadUpdate
import com.ericedouard.life.spokenask.HeyLifeVerifiedSend
import com.ericedouard.life.wake.HeyLifeDetector
import com.ericedouard.life.wake.WakeAudioPage
import com.ericedouard.life.wake.WakeModelAPI
import com.ericedouard.life.wake.WakeModelCache
import com.ericedouard.life.wake.WakeModelDownload
import java.io.File
import java.time.Instant
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.encodeToString
import okhttp3.OkHttpClient

/**
 * Owns the live pendant Opus ring buffer, Opus->PCM decoding, VAD speech framing, on-device Hey Life wake
 * detection, and the live [HeyLifeLiveCoordinator].
 */
internal class HeyLifeAudioController(
    private val context: Context,
    private val scope: CoroutineScope,
    private val voicePairing: () -> Pairing?,
    private val currentVoicePairingId: () -> String?,
    private val httpClientFor: (Pairing) -> OkHttpClient,
    private val api: () -> LifeAPI?,
    private val isPlaybackHeard: () -> Boolean,
    private val isDictating: () -> Boolean,
    private val quietOutbox: () -> QuietRangeOutbox,
    private val hapticsEnabled: () -> Boolean,
    private val encodeOggOpus: (List<ByteArray>) -> ByteArray?,
    private val onAskHeard: (askId: String) -> Unit,
    private val sendVerified: suspend (HeyLifeVerifiedSend, (HeyLifeSendOutcome) -> Unit) -> HeyLifeSendOutcome,
    private val cancelTurn: suspend (wakeStartMs: Long, wroteAtMs: Long, cancelReason: String?) -> Boolean,
    private val stopTurn: suspend (askId: String, wakeStartMs: Long) -> Pair<Boolean, String?>,
) {
    @Volatile private var wakeDetectorOrNull: HeyLifeDetector? = null
    @Volatile private var heyLifeOrNull: HeyLifeLiveCoordinator? = null
    @Volatile private var heyLifeCheckMode: HeyLifeCheckMode = HeyLifeCheckMode.WAKE

    /** Updated synchronously by `Shell` so eyes-free cues suppress tones only when the Thread is truly visible. */
    @Volatile var isThreadVisible: Boolean = false

    private val liveOpusPackets = ArrayDeque<LiveOpusPacket>()
    private val opusDecoder = OpusPcmDecoder()
    private val heyLifeCues by lazy {
        HeyLifeCues(context, scope, hapticsEnabled = hapticsEnabled)
    }

    /** Live "Hey Life" coordinator wired to the pendant wake detector, silence clock, live words, cues, and Thread UI. */
    val heyLife: HeyLifeLiveCoordinator by lazy {
        HeyLifeLiveCoordinator(
            scope = scope,
            session = HeyLifeSession(checkMode = heyLifeCheckMode),
            pairingId = currentVoicePairingId,
            isQuiet = { startMs, endMs ->
                isRangeQuiet(startMs, endMs, currentVoicePairingId())
            },
            isQuietNow = { isPlaybackHeard() || isDictating() },
            isDictating = isDictating,
            isOnMainScreen = { isThreadVisible },
            audioWindow = { startAfterMs, throughMs ->
                withContext(Dispatchers.Default) {
                    encodeHeyLifeWindow(startAfterMs, throughMs)
                }
            },
            fetchWords = { window ->
                val active = voicePairing() ?: return@HeyLifeLiveCoordinator null
                HeyLifeAPI(active, httpClientFor(active)).words(
                    window.ogg,
                    Instant.ofEpochMilli(window.fromMs),
                    Instant.ofEpochMilli(window.toMs),
                    isContinuation = window.isContinuation,
                )
            },
            fetchRequestEnd = { lines ->
                val activeApi = api() ?: return@HeyLifeLiveCoordinator null
                HeyLifeAPI.readRequestEnd(activeApi, lines)
            },
            fetchVerified = { window ->
                val active = voicePairing() ?: throw HeyLifeServerError(503, "held", "Unpaired")
                HeyLifeAPI(active, httpClientFor(active)).verifiedWords(
                    window.ogg,
                    Instant.ofEpochMilli(window.fromMs),
                    Instant.ofEpochMilli(window.toMs),
                    isContinuation = window.isContinuation,
                )
            },
            onAskHeard = onAskHeard,
            sendVerified = sendVerified,
            cancelTurn = cancelTurn,
            loadPendingCancels = {
                val file = File(context.noBackupFilesDir, PENDING_CANCELS_FILE)
                if (!file.exists()) emptyList()
                else runCatching { LifeAPI.json.decodeFromString<List<PendingWakeCancel>>(file.readText()) }.getOrDefault(emptyList())
            },
            savePendingCancels = { list ->
                val file = File(context.noBackupFilesDir, PENDING_CANCELS_FILE)
                runCatching {
                    if (list.isEmpty()) file.delete()
                    else file.writeText(LifeAPI.json.encodeToString(list))
                }
            },
            stopTurn = stopTurn,
            emitCue = heyLifeCues::play,
        ).also { heyLifeOrNull = it }
    }

    /** On-device Hey Life wake-word detector (CPU-only ONNX Runtime, model from `GET /wake-model`, no backup). */
    val wakeDetector: HeyLifeDetector by lazy {
        HeyLifeDetector(
            cache = WakeModelCache(File(context.noBackupFilesDir, WAKE_MODEL_DIR)),
            download = { etag ->
                val active = voicePairing() ?: return@HeyLifeDetector WakeModelDownload.NotFound
                WakeModelAPI(active, httpClientFor(active)).download(etag)
            },
            isQuiet = { range, _ ->
                isRangeQuiet(range.startMillis, range.endMillis, currentVoicePairingId())
            },
            onWakeCandidate = { startMs, endMs, _ ->
                scope.launch(Dispatchers.Main.immediate) { heyLife.onWake(startMs, endMs) }
            },
        ).also { wakeDetectorOrNull = it }
    }

    suspend fun onPendantLinkChanged(isUp: Boolean) {
        if (wakeDetectorOrNull != null || isUp) {
            wakeDetector.setConnected(isUp)
        }
        if (isUp && (heyLifeOrNull != null || hasPendingCancelsFile())) {
            scope.launch(Dispatchers.Main.immediate) { heyLife.flushPendingCancels() }
        }
    }

    fun syncSettings(enabled: Boolean, threshold: Float?, mode: HeyLifeCheckMode) {
        heyLifeCheckMode = mode
        heyLifeOrNull?.session?.checkMode = mode
        scope.launch(Dispatchers.IO) { wakeDetector.setEnabled(enabled, threshold) }
    }

    /** Reconciles thread entries carrying `wakeStart` back into an active Hey Life ask (pendant batch fallback). */
    fun syncThreadEntries(entries: List<HeyLifeThreadUpdate>, activePairingId: String?) {
        val coord = heyLifeOrNull ?: if (hasPendingCancelsFile()) heyLife else return
        scope.launch(Dispatchers.Main.immediate) { coord.onThreadEntries(entries, activePairingId) }
    }

    /** Flushes any persisted wake cancellations to completion before queued pendant audio uploads. True when none remain. */
    suspend fun flushPendingCancelsNow(): Boolean {
        val coord = heyLifeOrNull ?: if (hasPendingCancelsFile()) heyLife else return true
        return coord.flushPendingCancelsNow()
    }

    private fun hasPendingCancelsFile(): Boolean =
        File(context.noBackupFilesDir, PENDING_CANCELS_FILE).exists()

    fun clearHeyLife() {
        synchronized(liveOpusPackets) { liveOpusPackets.clear() }
        opusDecoder.release()
        scope.launch(Dispatchers.Main.immediate) {
            heyLifeOrNull?.onPairingChanged(currentVoicePairingId())
        }
    }

    fun clearWakeDetector() {
        val detector = wakeDetectorOrNull
        if (detector != null) {
            detector.fenceForPairingChange()
            scope.launch(Dispatchers.IO) { detector.wipePendingForPairingChange() }
        } else {
            WakeModelCache(File(context.noBackupFilesDir, WAKE_MODEL_DIR)).clear()
        }
    }

    /** Appends live Opus packets from Limitless or Omi, trims the ring buffer, and dispatches wake + VAD off-thread. */
    fun onLivePackets(
        pageIndex: Long,
        startMs: Long,
        packets: List<LiveOpusPacket>,
        rawPackets: List<ByteArray>,
        receivedAtMillis: Long,
    ) {
        if (rawPackets.isEmpty()) return
        if (currentVoicePairingId() == null) return
        synchronized(liveOpusPackets) {
            for (packet in packets) {
                liveOpusPackets.addLast(packet)
            }
            trimLivePacketsLocked(receivedAtMillis)
        }
        dispatchLiveAudio(pageIndex = pageIndex, startMs = startMs, packets = rawPackets, now = receivedAtMillis)
    }

    private fun trimLivePacketsLocked(now: Long) {
        val cutoff = now - LIVE_BUFFER_MAX_MS
        while (liveOpusPackets.isNotEmpty() && liveOpusPackets.first().startMs < cutoff) {
            liveOpusPackets.removeFirst()
        }
        while (liveOpusPackets.size > LIVE_MAX_PACKETS) {
            liveOpusPackets.removeFirst()
        }
    }

    private fun dispatchLiveAudio(pageIndex: Long, startMs: Long, packets: List<ByteArray>, now: Long) {
        val activePairing = currentVoicePairingId() ?: return
        val activeAsk = heyLifeOrNull?.state?.value
        val needsWake = wakeDetectorOrNull?.tryBeginPage() == true
        val needsSpeech = activeAsk != null && !activeAsk.isFinal
        if (!needsWake && !needsSpeech) return
        scope.launch(Dispatchers.Default) {
            val pcm = opusDecoder.decode(packets) ?: ShortArray(0)
            if (needsWake) {
                wakeDetector.processAccepted(
                    WakeAudioPage(
                        pageIndex = pageIndex,
                        deviceTimeMillis = startMs,
                        packetCount = packets.size,
                        receivedAtMillis = now,
                        pcm = pcm,
                    ),
                )
            }
            if (pcm.isNotEmpty() && currentVoicePairingId() == activePairing) {
                val durationMs = pcm.size * 1000L / OpusPcmDecoder.TARGET_SAMPLE_RATE.toLong()
                val quiet = isRangeQuiet(startMs, startMs + durationMs, activePairing)
                if (!quiet) {
                    val isVoice = pcmRms(pcm) >= LIVE_VOICE_RMS
                    scope.launch(Dispatchers.Main.immediate) {
                        heyLifeOrNull?.onSpeechFrame(startMs, isVoice, durationMs)
                    }
                }
            }
        }
    }

    private fun encodeHeyLifeWindow(startAfterMs: Long?, throughMs: Long?): HeyLifeAudioWindow? {
        val ask = heyLifeOrNull?.state?.value ?: return null
        val startCutoff = startAfterMs ?: (ask.wakeStartMs - WAKE_PREROLL_MS).coerceAtLeast(0L)
        val snapshot = synchronized(liveOpusPackets) {
            liveOpusPackets.filter { pkt ->
                pkt.startMs >= startCutoff && (throughMs == null || pkt.startMs <= throughMs)
            }
        }
        if (snapshot.isEmpty() || hasExcessiveLossOrRestart(snapshot, packetMs = LIVE_PACKET_MS)) return null
        val ogg = encodeOggOpus(snapshot.map { it.data }) ?: return null
        return HeyLifeAudioWindow(
            ogg = ogg,
            fromMs = snapshot.first().startMs,
            toMs = snapshot.last().startMs + LIVE_PACKET_MS,
            isContinuation = ask.isContinuation,
        )
    }

    private suspend fun isRangeQuiet(startMs: Long, endMs: Long, pairingId: String?): Boolean {
        val outboxEntries = runCatching { quietOutbox().all() }.getOrDefault(emptyList()).map {
            QuietInterval(it.pairingId, it.startMs, it.endMs)
        }
        return isHeyLifeRangeQuiet(
            startMs = startMs,
            endMs = endMs,
            isPlaybackHeard = isPlaybackHeard(),
            isDictating = isDictating(),
            outboxIntervals = outboxEntries,
            pairingId = pairingId,
        )
    }

    companion object {
        const val LIVE_PACKET_MS = 20L
        private const val WAKE_MODEL_DIR = "wake-model"
        private const val PENDING_CANCELS_FILE = "hey-life-pending-cancels.json"
        private const val WAKE_PREROLL_MS = 500L
        private const val LIVE_BUFFER_MAX_MS = 120_000L
        private const val LIVE_MAX_PACKETS = 6_000
        private const val LIVE_VOICE_RMS = 0.015
    }
}
