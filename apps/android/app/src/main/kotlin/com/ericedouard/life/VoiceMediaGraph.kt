package com.ericedouard.life

import android.content.Context
import android.os.SystemClock
import com.ericedouard.life.dictation.ComposerUpload
import com.ericedouard.life.dictation.Dictation
import com.ericedouard.life.dictation.DictationAPI
import com.ericedouard.life.dictation.DictationCapture
import com.ericedouard.life.dictation.DictationRecoveryStore
import com.ericedouard.life.maclink.Pairing
import com.ericedouard.life.pendant.LatestTurnsAPI
import com.ericedouard.life.voice.AndroidAudioRouteMonitor
import com.ericedouard.life.voice.ClipAudio
import com.ericedouard.life.voice.FileQuietRangeOutbox
import com.ericedouard.life.voice.MediaPlayerBackend
import com.ericedouard.life.voice.NamedVoices
import com.ericedouard.life.voice.NewVoicesAPI
import com.ericedouard.life.voice.OwnerVoiceAPI
import com.ericedouard.life.voice.PlaybackStore
import com.ericedouard.life.voice.QuietRangesAPI
import com.ericedouard.life.voice.RecordingPlayCoordinator
import com.ericedouard.life.voice.RecordingsAPI
import com.ericedouard.life.voice.VOICE_SAMPLE_DIR
import java.io.File
import java.util.concurrent.ConcurrentHashMap
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import okhttp3.OkHttpClient

/**
 * Owns voice-server pairing identity, voice/recordings API factories, clip audio caching, shared playback,
 * quiet-range outbox, and field dictation capture/upload state.
 */
internal class VoiceMediaGraph(
    private val context: Context,
    private val scope: CoroutineScope,
    private val activeVoicePairing: () -> Pairing?,
    private val voiceHttp: (Pairing) -> OkHttpClient,
    private val registerReset: (() -> Unit) -> Unit,
) {
    private val _voicePairingId = MutableStateFlow<String?>(null)
    val voicePairingIdFlow: StateFlow<String?> = _voicePairingId.asStateFlow()

    @Volatile var playbackOrNull: PlaybackStore? = null
    @Volatile var clipAudioOrNull: ClipAudio? = null

    fun currentVoicePairingId(): String? = activeVoicePairing()?.let(::voicePairingKey)

    fun publishVoicePairingId(id: String?) {
        _voicePairingId.value = id
    }

    fun ownerVoice(): OwnerVoiceAPI? = activeVoicePairing()?.let { OwnerVoiceAPI(it, voiceHttp(it)) }

    fun newVoices(): NewVoicesAPI? = activeVoicePairing()?.let { NewVoicesAPI(it, voiceHttp(it)) }

    fun latestTurns(): LatestTurnsAPI? = activeVoicePairing()?.let { LatestTurnsAPI(it, voiceHttp(it)) }

    fun latestTurnsFor(expectedPairingId: String?): LatestTurnsAPI? =
        expectedPairingId?.let { expected ->
            activeVoicePairing()?.takeIf { voicePairingKey(it) == expected }?.let { LatestTurnsAPI(it, voiceHttp(it)) }
        }

    fun recordings(): RecordingsAPI? = activeVoicePairing()?.let { RecordingsAPI(it, voiceHttp(it)) }

    fun recordingsFor(expectedPairingId: String): RecordingsAPI? =
        activeVoicePairing()?.takeIf { voicePairingKey(it) == expectedPairingId }?.let { RecordingsAPI(it, voiceHttp(it)) }

    fun ownerVoiceFor(expectedPairingId: String): OwnerVoiceAPI? =
        activeVoicePairing()?.takeIf { voicePairingKey(it) == expectedPairingId }?.let { OwnerVoiceAPI(it, voiceHttp(it)) }

    val clipAudio by lazy {
        ClipAudio(
            folder = File(context.cacheDir, Store.CLIPS_DIR),
            pairingIdOf = ::voicePairingKey,
            activePairing = activeVoicePairing,
            fetchAudio = { target, job -> RecordingsAPI(target, voiceHttp(target)).jobAudio(job) },
        ).also { clipAudioOrNull = it }
    }

    fun clearClipCache() {
        clipAudioOrNull?.clear() ?: runCatching { File(context.cacheDir, Store.CLIPS_DIR).deleteRecursively() }
    }

    val quietOutbox by lazy { FileQuietRangeOutbox(File(context.filesDir, FileQuietRangeOutbox.FILE_NAME)) }

    val playback by lazy {
        PlaybackStore(
            backend = MediaPlayerBackend(context),
            routes = AndroidAudioRouteMonitor(context),
            quietWriter = { id, span, expectedPairing, source ->
                val active = activeVoicePairing()?.takeIf { voicePairingKey(it) == expectedPairing } ?: return@PlaybackStore false
                QuietRangesAPI(active, voiceHttp(active)).put(id, span, source)
            },
            pairingId = { activeVoicePairing()?.let(::voicePairingKey) },
            scope = scope,
            elapsedMs = SystemClock::elapsedRealtime,
            quietOutbox = quietOutbox,
        ).also {
            playbackOrNull = it
            registerReset { it.forget() }
        }
    }

    val recordingPlay by lazy {
        RecordingPlayCoordinator(playback, clipAudio, ::currentVoicePairingId)
    }

    val namedVoices = NamedVoices().also { voices -> registerReset { voices.clear() } }

    val dictationRecovery by lazy { DictationRecoveryStore(File(context.filesDir, "dictation-recovery")) }

    val dictationCapture by lazy { DictationCapture(context, dictationRecovery) }

    private val uploads = ConcurrentHashMap<Dictation, Pair<String, ComposerUpload>>()

    fun composerUpload(of: Dictation): ComposerUpload? {
        val active = activeVoicePairing() ?: return null
        val key = voicePairingKey(active)
        uploads[of]?.takeIf { it.first == key }?.let { return it.second }
        return ComposerUpload(DictationAPI(active, voiceHttp(active))).also { uploads[of] = key to it }
    }

    suspend fun resetComposerUpload() {
        val old = uploads.values.toList()
        uploads.clear()
        old.forEach { it.second.reset() }
    }

    fun clearOnPairingEnd() {
        clearClipCache()
        runCatching { File(context.cacheDir, VOICE_SAMPLE_DIR).deleteRecursively() }
        namedVoices.clear()
    }
}
