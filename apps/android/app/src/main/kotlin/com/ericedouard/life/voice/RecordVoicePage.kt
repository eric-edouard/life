package com.ericedouard.life.voice

import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.media.MediaRecorder
import android.net.Uri
import android.os.SystemClock
import android.provider.Settings
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts.RequestPermission
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.ericedouard.life.App
import com.ericedouard.life.R
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.settings.OpenUpdates
import com.ericedouard.life.settings.SettingsMap
import com.ericedouard.life.settings.isOn
import com.ericedouard.life.shell.Page
import com.ericedouard.life.shell.PageFrame
import com.ericedouard.life.shell.ScrollingColumn
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.QuietNote
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.heading
import com.ericedouard.life.ui.small
import java.io.File
import java.util.UUID
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.max
import kotlin.math.sin
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonPrimitive

internal const val VOICE_SAMPLE_DIR = "voice-sample"

/**
 * Thin `MediaRecorder` wrapper capturing mono 16 kHz Ogg Opus into a temporary cache file that is read into memory
 * and deleted immediately on stop, cancel, error, or dispose (never kept on disk).
 */
internal class OggOpusRecorder(private val context: Context) {
    private var recorder: MediaRecorder? = null
    private var tempFile: File? = null
    @Volatile private var maxDurationReached = false

    private fun sampleDir(): File = File(context.cacheDir, VOICE_SAMPLE_DIR).apply { mkdirs() }

    @Synchronized fun start(maxMs: Long, onLimit: () -> Unit, onError: () -> Unit): Boolean {
        cancel()
        maxDurationReached = false
        // Clear any leftover sample file from an interrupted prior process.
        sampleDir().listFiles()?.forEach { runCatching { it.delete() } }
        val file = File(sampleDir(), "${UUID.randomUUID()}.ogg")
        val mr = MediaRecorder(context)
        return try {
            mr.setAudioSource(MediaRecorder.AudioSource.MIC)
            mr.setOutputFormat(MediaRecorder.OutputFormat.OGG)
            mr.setAudioEncoder(MediaRecorder.AudioEncoder.OPUS)
            mr.setAudioSamplingRate(16_000)
            mr.setAudioChannels(1)
            mr.setAudioEncodingBitRate(24_000)
            mr.setOutputFile(file.absolutePath)
            // Cushion beyond pollJob's stop at maxMs so MediaRecorder doesn't race stop() at the limit.
            mr.setMaxDuration((maxMs + MAX_DURATION_CUSHION_MS).toInt())
            mr.setOnInfoListener { _, what, _ ->
                if (what == MediaRecorder.MEDIA_RECORDER_INFO_MAX_DURATION_REACHED) {
                    maxDurationReached = true
                    onLimit()
                }
            }
            mr.setOnErrorListener { _, _, _ -> onError() }
            mr.prepare()
            mr.start()
            recorder = mr
            tempFile = file
            true
        } catch (_: Exception) {
            runCatching { mr.release() }
            runCatching { file.delete() }
            false
        }
    }

    /** Normalized loudness 0..1 since the last poll. */
    @Synchronized fun maxAmplitude(): Float = try {
        ((recorder?.maxAmplitude ?: 0) / 32_767f).coerceIn(0f, 1f)
    } catch (_: RuntimeException) {
        0f
    }

    /** Stops recording, reads the Ogg bytes into memory, and deletes the temporary file immediately. */
    @Synchronized fun stopAndRead(): ByteArray? {
        val mr = recorder
        val file = tempFile
        val hitLimit = maxDurationReached
        recorder = null
        tempFile = null
        maxDurationReached = false
        if (mr == null || file == null) {
            runCatching { file?.delete() }
            return null
        }
        return try {
            if (hitLimit) mr.reset() else mr.stop()
            if (file.exists()) file.readBytes() else null
        } catch (_: RuntimeException) {
            null
        } finally {
            runCatching { mr.release() }
            runCatching { file.delete() }
        }
    }

    /** Stops and releases the microphone immediately and deletes any temporary file. */
    @Synchronized fun cancel() {
        val mr = recorder
        val file = tempFile
        recorder = null
        tempFile = null
        maxDurationReached = false
        if (mr != null) {
            runCatching { mr.stop() }
            runCatching { mr.release() }
        }
        runCatching { file?.delete() }
    }

    private companion object {
        const val MAX_DURATION_CUSHION_MS = 2_000L
    }
}

/** Ring of rays around a center icon (ported from `VoiceRing` in iOS): one ray per sample, animated during sound. */
@Composable
fun VoiceRing(
    sampleCount: Int,
    modifier: Modifier = Modifier,
    isActiveSound: Boolean = false,
    soundAtMs: Long = 0L,
    trace: SoundTrace? = null,
    iconRes: Int = R.drawable.ic_mic,
    isConfirmed: Boolean = false,
    centerLabel: String? = null,
    onCenterClick: (() -> Unit)? = null,
) {
    val brand = Brand.current
    val drawn = (if (isActiveSound) VoiceRays.PLACES else sampleCount).coerceAtLeast(0).toDouble()
    val places = VoiceRays.count(drawn).toInt().coerceAtLeast(VoiceRays.PLACES)
    val ringModifier = modifier.size(196.dp)
    Box(ringModifier, contentAlignment = Alignment.Center) {
        Canvas(
            Modifier.size(196.dp).clearAndSetSemantics { },
        ) {
            val radius = size.minDimension / 2f
            val inner = radius * 0.56f
            val baseLen = radius * 0.14f
            val extraLen = radius * 0.24f
            for (index in 0 until places) {
                val turn = index.toFloat() / places.toFloat()
                val angle = turn * 2.0 * PI - PI / 2.0
                val held = VoiceRays.samples(index, drawn)
                val pulse = if (isActiveSound && trace != null) trace.level(soundAtMs, turn) else 0f
                val length = when {
                    isActiveSound -> baseLen + extraLen * pulse.coerceIn(0f, 1f)
                    held > 0.0 -> baseLen + extraLen * VoiceRays.growth(held).toFloat()
                    else -> baseLen * 0.45f
                }
                val start = Offset(
                    x = center.x + (cos(angle) * inner).toFloat(),
                    y = center.y + (sin(angle) * inner).toFloat(),
                )
                val end = Offset(
                    x = center.x + (cos(angle) * (inner + length)).toFloat(),
                    y = center.y + (sin(angle) * (inner + length)).toFloat(),
                )
                val color = when {
                    isActiveSound -> brand.ink.copy(alpha = 0.35f + 0.65f * pulse.coerceIn(0f, 1f))
                    held > 0.0 -> brand.ink
                    else -> brand.tint
                }
                drawLine(color, start, end, strokeWidth = 3.dp.toPx(), cap = StrokeCap.Round)
            }
        }
        val keyModifier = Modifier
            .size(72.dp)
            .clip(CircleShape)
            .background(brand.tint)
            .let { base ->
                if (onCenterClick != null) {
                    base.clickable(role = Role.Button, onClickLabel = centerLabel, onClick = onCenterClick)
                } else {
                    base
                }
            }
        Box(keyModifier, contentAlignment = Alignment.Center) {
            Icon(
                painterResource(iconRes),
                contentDescription = if (onCenterClick != null) centerLabel else null,
                modifier = Modifier.size(28.dp),
                tint = if (isConfirmed) brand.ok else brand.ink,
            )
        }
    }
}

/**
 * Records one phrase sample (`POST /owner-voice`, rows C61, C63, C64, C69) or one "Hey Life" wake-seed clip
 * (`POST /owner-voice/wake-seeds` with `X-Wake-Seed-Consent: local-retain`, rows C65, B204).
 *
 * Invariants:
 * - `RECORD_AUDIO` is requested only on explicit Start tap (never on mount).
 * - Recorded audio lives in a cache temp file only while recording and is deleted immediately once read into memory,
 *   saved, dropped, interrupted, or unpaired.
 * - Playback reuses `Store.playback`.
 * - Nothing is uploaded without explicit "Only my voice, save it" / "Save this clip" confirmation.
 * - Voice pairing change immediately stops playback, discards buffered bytes, and closes the page.
 */
data class RecordVoicePage(
    val mode: VoiceSampleMode = VoiceSampleMode.Phrase,
    val originVoicePairingId: String? = null,
) : Page {
    @Composable override fun Content(app: App) {
        val brand = Brand.current
        val context = LocalContext.current
        val lifecycleOwner = LocalLifecycleOwner.current
        val scope = rememberCoroutineScope()
        val playback = app.store.playback
        val activeVoicePairingId by app.store.voicePairingIdFlow.collectAsStateWithLifecycle()
        val pinnedPairingId = remember(originVoicePairingId) { originVoicePairingId ?: app.store.currentVoicePairingId() }
        val session = remember(mode, pinnedPairingId) { VoiceSampleSession(mode, pinnedPairingId) }
        val recorder = remember(context) { OggOpusRecorder(context.applicationContext) }
        val trace = remember { SoundTrace() }
        var uiTick by remember { mutableIntStateOf(0) }
        var workJob by remember { mutableStateOf<Job?>(null) }
        var pollJob by remember { mutableStateOf<Job?>(null) }
        var playbackId by remember { mutableStateOf(UUID.randomUUID().toString()) }
        var elapsedMs by remember { mutableLongStateOf(0L) }
        var soundAtMs by remember { mutableLongStateOf(0L) }
        var isLoadingPlayback by remember { mutableStateOf(false) }
        var latestSeeds by remember { mutableStateOf(app.voice.wakeSeeds) }
        var levelSmooth by remember { mutableFloatStateOf(0f) }

        fun syncUi() {
            uiTick++
        }

        // Subscribe to uiTick so Compose recomposes on every VoiceSampleSession transition.
        @Suppress("UNUSED_EXPRESSION") uiTick

        val openedAtMs = remember { SystemClock.elapsedRealtime() }
        val reportedStates = remember { mutableSetOf<String>() }
        LaunchedEffect(session.phase) {
            val step = if (mode == VoiceSampleMode.Phrase) "voice" else "hey_life"
            val state = when (session.phase) {
                VoiceSampleSession.Phase.Idle -> "prompt"
                VoiceSampleSession.Phase.Opening -> "starting"
                is VoiceSampleSession.Phase.Listening -> "recording"
                VoiceSampleSession.Phase.Closing -> "stopping"
                VoiceSampleSession.Phase.Refused -> "mic_denied"
                VoiceSampleSession.Phase.Unclear -> "retry"
                is VoiceSampleSession.Phase.Kept -> "profile_saved"
                is VoiceSampleSession.Phase.WakeSeedSaved -> "practice_saved"
                else -> "review"
            }
            if (reportedStates.add("$step:$state")) {
                val seconds = (SystemClock.elapsedRealtime() - openedAtMs) / 1000.0
                app.store.reportProgress(
                    com.ericedouard.life.settings.phone.PhoneReport.voiceSetupState(
                        step = step,
                        state = state,
                        seconds = seconds,
                        phoneBuild = com.ericedouard.life.BuildConfig.VERSION_CODE.toString(),
                    ),
                )
            }
        }

        fun stopAllPlayback() {
            isLoadingPlayback = false
            playback.stopIf(playbackId)
        }

        fun popThisPage() {
            if (app.pages.top.page == this@RecordVoicePage) app.pages.back()
        }

        fun discardRecording() {
            pollJob?.cancel()
            pollJob = null
            workJob?.cancel()
            workJob = null
            stopAllPlayback()
            recorder.cancel()
            trace.clear()
            elapsedMs = 0L
            soundAtMs = 0L
            levelSmooth = 0f
            session.discard()
            syncUi()
        }

        fun finishCapture(expectedRunId: Int) {
            if (!session.beginClosing(expectedRunId)) return
            pollJob?.cancel()
            pollJob = null
            syncUi()
            workJob = scope.launch {
                val bytes = withContext(Dispatchers.IO) { recorder.stopAndRead() }
                session.onRecorded(expectedRunId, bytes, app.store.currentVoicePairingId())
                syncUi()
            }
        }

        fun beginRecordingNow() {
            val active = app.store.currentVoicePairingId()
            if (pinnedPairingId == null || active != pinnedPairingId) {
                session.onPairingChanged(active)
                syncUi()
                popThisPage()
                return
            }
            stopAllPlayback()
            playback.stop()
            pollJob?.cancel()
            workJob?.cancel()
            recorder.cancel()
            trace.clear()
            playbackId = UUID.randomUUID().toString()
            elapsedMs = 0L
            soundAtMs = 0L
            levelSmooth = 0f
            val runId = session.beginOpening(active) ?: run {
                syncUi()
                return
            }
            syncUi()
            workJob = scope.launch {
                val started = withContext(Dispatchers.IO) {
                    recorder.start(
                        maxMs = mode.maxMs,
                        onLimit = { scope.launch { finishCapture(runId) } },
                        onError = {
                            scope.launch {
                                pollJob?.cancel()
                                pollJob = null
                                recorder.cancel()
                                trace.clear()
                                session.interrupted(runId)
                                syncUi()
                            }
                        },
                    )
                }
                if (session.runId != runId) {
                    if (started) withContext(Dispatchers.IO) { recorder.cancel() }
                    return@launch
                }
                if (!started) {
                    session.interrupted(runId)
                    syncUi()
                    return@launch
                }
                val startMs = SystemClock.elapsedRealtime()
                if (!session.onListening(runId, startMs, app.store.currentVoicePairingId())) {
                    withContext(Dispatchers.IO) { recorder.cancel() }
                    syncUi()
                    return@launch
                }
                syncUi()
                pollJob = scope.launch {
                    while (session.runId == runId && session.phase is VoiceSampleSession.Phase.Listening) {
                        val now = SystemClock.elapsedRealtime()
                        val delta = (now - startMs).coerceAtLeast(0L)
                        elapsedMs = delta
                        soundAtMs = delta
                        val raw = recorder.maxAmplitude()
                        levelSmooth = max(raw, levelSmooth * 0.72f)
                        trace.hear(levelSmooth, delta)
                        if (delta >= mode.maxMs) {
                            finishCapture(runId)
                            break
                        }
                        delay(SoundTrace.EVERY_MS)
                    }
                }
            }
        }

        val micPermission = rememberLauncherForActivityResult(RequestPermission()) { granted ->
            if (granted) {
                beginRecordingNow()
            } else {
                val active = app.store.currentVoicePairingId()
                val runId = session.beginOpening(active)
                if (runId != null) session.onPermissionDenied(runId)
                syncUi()
            }
        }

        fun onStartTapped() {
            val active = app.store.currentVoicePairingId()
            if (pinnedPairingId == null || active != pinnedPairingId) {
                session.onPairingChanged(active)
                syncUi()
                popThisPage()
                return
            }
            val hasMic = context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED
            if (hasMic) beginRecordingNow() else micPermission.launch(Manifest.permission.RECORD_AUDIO)
        }

        fun onStopTapped() {
            val runId = session.runId
            if (session.shouldStopOrCancel(SystemClock.elapsedRealtime())) {
                finishCapture(runId)
            } else {
                discardRecording()
            }
        }

        fun onPlaySample(sound: ByteArray) {
            if (isLoadingPlayback) return
            if (playback.playingID == playbackId && playback.isPlaying) {
                playback.stopIf(playbackId)
                return
            }
            isLoadingPlayback = true
            workJob?.cancel()
            workJob = scope.launch {
                val ok = playback.playBytes(playbackId, sound)
                isLoadingPlayback = false
                if (!ok && session.phase is VoiceSampleSession.Phase.Review) {
                    session.onCouldNotPlay()
                    syncUi()
                }
            }
        }

        fun onSaveSample() {
            val active = app.store.currentVoicePairingId()
            val expectedLifePairingId = app.store.pairing.load()?.pairingId
            val (runId, sound) = session.beginSave(active) ?: return
            stopAllPlayback()
            syncUi()
            workJob?.cancel()
            workJob = scope.launch {
                val api = app.store.ownerVoiceFor(pinnedPairingId ?: return@launch)
                if (api == null) {
                    session.onPairingChanged(app.store.currentVoicePairingId())
                    syncUi()
                    popThisPage()
                    return@launch
                }
                try {
                    if (mode == VoiceSampleMode.Phrase) {
                        val reply = api.teach(sound)
                        if (session.onPhraseSaved(runId, reply, app.store.currentVoicePairingId())) {
                            if (reply.state == OwnerVoiceStatus.State.Ready || reply.state == OwnerVoiceStatus.State.Unknown) {
                                app.voice.updateStatus(reply)
                            }
                            syncUi()
                            if (reply.state == OwnerVoiceStatus.State.Ready && expectedLifePairingId != null) {
                                app.store.scope.launch {
                                    enableHeyLifeIfOff(app, pinnedPairingId, expectedLifePairingId)
                                }
                            }
                            return@launch
                        }
                    } else {
                        val reply = api.saveWakeSeed(sound)
                        if (session.onWakeSeedSaved(runId, reply, app.store.currentVoicePairingId())) {
                            latestSeeds = reply
                            app.voice.updateWakeSeeds(reply)
                        }
                    }
                } catch (e: CancellationException) {
                    throw e
                } catch (_: LifeError) {
                    session.onSaveFailed(runId, app.store.currentVoicePairingId())
                }
                syncUi()
            }
        }

        // Read current wake-seed count when practicing "Hey Life".
        LaunchedEffect(mode, pinnedPairingId) {
            if (mode == VoiceSampleMode.WakeSeed && pinnedPairingId != null) {
                val seeds = try {
                    app.store.ownerVoiceFor(pinnedPairingId)?.readWakeSeeds()
                } catch (_: LifeError) {
                    null
                }
                if (seeds != null && app.store.currentVoicePairingId() == pinnedPairingId) {
                    latestSeeds = seeds
                    app.voice.updateWakeSeeds(seeds)
                }
            }
        }

        // Follow playback position for ring animation during sample review.
        LaunchedEffect(playback.playingID, playback.isPlaying) {
            while (playback.playingID == playbackId && playback.isPlaying) {
                soundAtMs = (playback.heardPosition * 1000.0).toLong().coerceAtLeast(0L)
                delay(SoundTrace.EVERY_MS)
            }
        }

        // Voice re-pairing or unpair immediately discards any recording and exits cleanly.
        LaunchedEffect(activeVoicePairingId) {
            if (pinnedPairingId == null || activeVoicePairingId != pinnedPairingId) {
                discardRecording()
                session.onPairingChanged(activeVoicePairingId)
                popThisPage()
            }
        }

        // Release the mic when backgrounded, and clear Refused if mic permission was granted in phone settings.
        DisposableEffect(lifecycleOwner, session) {
            val observer = LifecycleEventObserver { _, event ->
                when (event) {
                    Lifecycle.Event.ON_STOP -> if (session.isRecording) {
                        pollJob?.cancel()
                        pollJob = null
                        workJob?.cancel()
                        workJob = null
                        recorder.cancel()
                        trace.clear()
                        session.interrupted()
                        syncUi()
                    }
                    Lifecycle.Event.ON_RESUME -> if (
                        session.phase == VoiceSampleSession.Phase.Refused &&
                        context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED
                    ) {
                        session.discard()
                        syncUi()
                    }
                    else -> Unit
                }
            }
            lifecycleOwner.lifecycle.addObserver(observer)
            onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
        }

        DisposableEffect(pinnedPairingId, mode) {
            onDispose {
                pollJob?.cancel()
                workJob?.cancel()
                stopAllPlayback()
                recorder.cancel()
                trace.clear()
                session.discard()
            }
        }

        val isPlayingSample = playback.playingID == playbackId && playback.isPlaying
        val isListening = session.phase is VoiceSampleSession.Phase.Listening
        val knownSamples = app.voice.status?.samples ?: 0
        // Kept with his voice's status, so it still stands when he comes back from Updates.
        val needsUpdate = app.voice.status?.takeIf { mode == VoiceSampleMode.Phrase && it.state == OwnerVoiceStatus.State.Unknown }?.unknownLine
        val titleText = if (mode == VoiceSampleMode.WakeSeed) "Practice “Hey Life”" else "Your voice"

        PageFrame(app, titleText) { padding ->
            ScrollingColumn(padding) {
                Column(
                    Modifier.fillMaxWidth(),
                    verticalArrangement = Arrangement.spacedBy(16.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                ) {
                    VoiceRing(
                        sampleCount = when (val phase = session.phase) {
                            is VoiceSampleSession.Phase.Kept -> phase.status.samples ?: knownSamples
                            is VoiceSampleSession.Phase.WakeSeedSaved -> phase.seeds.count
                            else -> if (mode == VoiceSampleMode.WakeSeed) latestSeeds?.count ?: 0 else knownSamples
                        },
                        isActiveSound = isListening || isPlayingSample,
                        soundAtMs = soundAtMs,
                        trace = trace,
                        iconRes = when (session.phase) {
                            is VoiceSampleSession.Phase.Kept, is VoiceSampleSession.Phase.WakeSeedSaved -> R.drawable.ic_tick
                            else -> R.drawable.ic_mic
                        },
                        isConfirmed = session.phase is VoiceSampleSession.Phase.Kept ||
                            session.phase is VoiceSampleSession.Phase.WakeSeedSaved,
                    )

                    when (val phase = session.phase) {
                        VoiceSampleSession.Phase.Idle -> if (needsUpdate != null) {
                            BasicText("Update Life first", style = heading(brand.ink).copy(textAlign = TextAlign.Center))
                            BasicText(needsUpdate, style = body(brand.muted).copy(textAlign = TextAlign.Center))
                            OpenUpdates(app, primary = true, Modifier.fillMaxWidth())
                        } else {
                            if (mode == VoiceSampleMode.WakeSeed) {
                                val target = latestSeeds?.target?.coerceAtLeast(1) ?: 3
                                val count = latestSeeds?.count?.coerceIn(0, target) ?: 0
                                BasicText(
                                    if (count >= target) "All $target saved" else "Say “Hey Life” ($count of $target)",
                                    style = heading(brand.ink).copy(textAlign = TextAlign.Center),
                                )
                                BasicText(
                                    "Record at least 3 seconds, somewhere quiet.\nYou can add more anytime.",
                                    style = body(brand.muted).copy(textAlign = TextAlign.Center),
                                )
                            } else {
                                BasicText(
                                    if (knownSamples > 0) "Record another sample" else "Teach Life your voice",
                                    style = heading(brand.ink).copy(textAlign = TextAlign.Center),
                                )
                                BasicText(
                                    "Then it knows which words in a recording are yours.\nIt takes 20 seconds, somewhere quiet.",
                                    style = body(brand.muted).copy(textAlign = TextAlign.Center),
                                )
                            }
                            session.note?.let { BasicText(it, style = small(brand.flag).copy(textAlign = TextAlign.Center)) }
                            Pill("Start", primary = true, Modifier.fillMaxWidth(), onClick = ::onStartTapped)
                        }

                        VoiceSampleSession.Phase.Opening -> {
                            BasicText("Opening microphone…", style = heading(brand.ink))
                            CircularProgressIndicator(Modifier.size(28.dp), color = brand.muted, strokeWidth = 3.dp)
                            Pill("Cancel", primary = false, Modifier.fillMaxWidth(), onClick = ::discardRecording)
                        }

                        is VoiceSampleSession.Phase.Listening -> {
                            val isEnough = VoiceSampleLength.isEnough(elapsedMs, mode.minMs)
                            BasicText(
                                if (mode == VoiceSampleMode.WakeSeed) "Say “Hey Life”" else "Read this aloud",
                                style = heading(brand.ink).copy(textAlign = TextAlign.Center),
                            )
                            BasicText(
                                if (mode == VoiceSampleMode.WakeSeed) {
                                    "Say ${VoiceRecognitionWords.WAKE_PHRASE} clearly once or twice."
                                } else {
                                    VoiceRecognitionWords.LINES
                                },
                                style = body(brand.ink),
                            )
                            BasicText(
                                VoiceSampleLength.line(elapsedMs, mode.minMs),
                                style = small(brand.muted).copy(textAlign = TextAlign.Center),
                            )
                            TimeRemainingBar(elapsedMs = elapsedMs, maxMs = mode.maxMs)
                            Pill(
                                if (isEnough) "Stop" else "Cancel",
                                primary = isEnough,
                                Modifier.fillMaxWidth(),
                                onClick = ::onStopTapped,
                            )
                        }

                        VoiceSampleSession.Phase.Closing -> {
                            BasicText("Finishing…", style = heading(brand.ink))
                            CircularProgressIndicator(Modifier.size(28.dp), color = brand.muted, strokeWidth = 3.dp)
                        }

                        is VoiceSampleSession.Phase.Review -> {
                            BasicText("Is that just you?", style = heading(brand.ink).copy(textAlign = TextAlign.Center))
                            BasicText("Listen for other voices.", style = body(brand.muted).copy(textAlign = TextAlign.Center))
                            session.note?.let { BasicText(it, style = small(brand.flag).copy(textAlign = TextAlign.Center)) }
                            Pill(
                                if (isPlayingSample) "Stop" else if (isLoadingPlayback) "Loading…" else "Play the sample",
                                primary = false,
                                Modifier.fillMaxWidth(),
                            ) { onPlaySample(phase.sound) }
                            Pill(
                                if (mode == VoiceSampleMode.WakeSeed) "Save this clip" else "Only my voice, save it",
                                primary = true,
                                Modifier.fillMaxWidth(),
                                onClick = ::onSaveSample,
                            )
                            Pill("Record again", primary = false, Modifier.fillMaxWidth(), onClick = ::onStartTapped)
                            QuietNote(
                                if (mode == VoiceSampleMode.WakeSeed) {
                                    "Stored locally on your computer to improve “Hey Life”."
                                } else {
                                    "Your computer keeps what your voice sounds like, and deletes the clip."
                                },
                            )
                        }

                        is VoiceSampleSession.Phase.Saving -> {
                            BasicText("Saving", style = heading(brand.ink))
                            BasicText(
                                if (mode == VoiceSampleMode.WakeSeed) {
                                    "Your computer is keeping this clip locally."
                                } else {
                                    "Your computer is learning your voice."
                                },
                                style = body(brand.muted).copy(textAlign = TextAlign.Center),
                            )
                            CircularProgressIndicator(Modifier.size(28.dp), color = brand.muted, strokeWidth = 3.dp)
                        }

                        VoiceSampleSession.Phase.Refused -> {
                            BasicText("Life can’t hear you", style = heading(brand.ink).copy(textAlign = TextAlign.Center))
                            BasicText(
                                "The microphone is off for Life in your phone’s settings.",
                                style = body(brand.muted).copy(textAlign = TextAlign.Center),
                            )
                            Pill("Open phone settings", primary = true, Modifier.fillMaxWidth()) {
                                context.startActivity(
                                    Intent(
                                        Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                                        Uri.fromParts("package", context.packageName, null),
                                    ),
                                )
                            }
                        }

                        VoiceSampleSession.Phase.Unclear -> {
                            BasicText("That wasn’t clear enough", style = heading(brand.ink).copy(textAlign = TextAlign.Center))
                            BasicText(
                                "Nothing was saved. Try somewhere quieter, a little closer.",
                                style = body(brand.muted).copy(textAlign = TextAlign.Center),
                            )
                            Pill("Record again", primary = true, Modifier.fillMaxWidth(), onClick = ::onStartTapped)
                        }

                        is VoiceSampleSession.Phase.Kept -> {
                            val (head, detail) = VoiceRecognitionWords.saved(phase.status)
                            BasicText(head, style = heading(brand.ink).copy(textAlign = TextAlign.Center))
                            BasicText(detail, style = body(brand.muted).copy(textAlign = TextAlign.Center))
                            Pill("Done", primary = true, Modifier.fillMaxWidth(), onClick = ::popThisPage)
                            if (phase.status.isConfirmed != true && phase.status.canRecord) {
                                Pill("Record another sample", primary = false, Modifier.fillMaxWidth(), onClick = ::onStartTapped)
                            }
                        }

                        is VoiceSampleSession.Phase.WakeSeedSaved -> {
                            val target = phase.seeds.target.coerceAtLeast(1)
                            val count = phase.seeds.count.coerceIn(0, target)
                            val done = phase.seeds.isComplete
                            BasicText(
                                if (done) "All $target saved" else "$count of $target saved",
                                style = heading(brand.ink).copy(textAlign = TextAlign.Center),
                            )
                            BasicText(
                                if (done) {
                                    "Your computer saved those clips locally for “Hey Life”."
                                } else {
                                    "Record another one so your computer has $target clips."
                                },
                                style = body(brand.muted).copy(textAlign = TextAlign.Center),
                            )
                            if (done) {
                                Pill("Done", primary = true, Modifier.fillMaxWidth(), onClick = ::popThisPage)
                            } else {
                                Pill("Record next", primary = true, Modifier.fillMaxWidth(), onClick = ::onStartTapped)
                                Pill("Done", primary = false, Modifier.fillMaxWidth(), onClick = ::popThisPage)
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun TimeRemainingBar(elapsedMs: Long, maxMs: Long) {
    val brand = Brand.current
    val remaining = (1f - elapsedMs.toFloat() / maxMs.coerceAtLeast(1L).toFloat()).coerceIn(0f, 1f)
    Box(
        Modifier
            .fillMaxWidth()
            .height(6.dp)
            .clip(RoundedCornerShape(50))
            .background(brand.tint),
    ) {
        Box(
            Modifier
                .fillMaxWidth(remaining)
                .height(6.dp)
                .clip(RoundedCornerShape(50))
                .background(brand.ink),
        )
    }
}

/** Row C64: saving a ready voice sample also switches on instant Hey Life feedback when it is off on the same pairings. */
private suspend fun enableHeyLifeIfOff(app: App, expectedVoicePairingId: String, expectedLifePairingId: String) {
    if (app.store.currentVoicePairingId() != expectedVoicePairingId) return
    if (app.store.pairing.load()?.pairingId != expectedLifePairingId) return
    val model = app.store.settingsModel
    if (model.view == null) model.refresh()
    if (app.store.currentVoicePairingId() != expectedVoicePairingId) return
    if (app.store.pairing.load()?.pairingId != expectedLifePairingId) return
    val setting = model.view?.setting(SettingsMap.HEY_LIFE) ?: return
    if (setting.notYet != null) return
    if (model.shown(setting)?.isOn == true) return
    model.save(SettingsMap.HEY_LIFE, JsonPrimitive(true))
}
