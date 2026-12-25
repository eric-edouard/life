package com.ericedouard.life.voice

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.ericedouard.life.App
import com.ericedouard.life.R
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.shell.Page
import com.ericedouard.life.shell.PageFrame
import com.ericedouard.life.shell.ScrollingColumn
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.QuietNote
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.heading
import com.ericedouard.life.ui.small
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.time.format.DateTimeParseException
import java.util.Locale
import kotlin.math.roundToLong
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch

/** Whether an owner-voice clips action or playback is still valid for the originating voice pairing. */
internal fun isSameVoicePairing(originVoicePairingId: String, activeVoicePairingId: String?): Boolean =
    activeVoicePairingId != null && activeVoicePairingId == originVoicePairingId

/**
 * Pure state machine for the owner-voice clips sheet (`OwnerVoiceClipSession` in `OwnerVoiceTeaching.swift`, row C66).
 * Up to 8 clean clips with words; refused or failed confirmations skip silently to the next clip without counting.
 */
data class OwnerVoiceClipSession(
    val clips: List<VoiceClip>,
    val index: Int = 0,
    val confirmedCount: Int = 0,
    /** Server-verified exemplar total; null while confirmations are unverified or when the final read fails. */
    val totalExemplars: Int? = 0,
    val phase: Phase = if (clips.isNotEmpty() && index in clips.indices) Phase.Clip else Phase.Finished,
) {
    enum class Phase { Clip, Confirming, Finishing, Finished }

    val currentClip: VoiceClip? get() = clips.getOrNull(index)

    val progressLabel: String?
        get() = if (clips.isNotEmpty() && index in clips.indices) "Clip ${index + 1} of ${clips.size}" else null

    val isReady: Boolean get() = totalExemplars != null && totalExemplars >= ENOUGH_EXEMPLARS
    val isStillLearning: Boolean get() = !isReady

    val endHeadline: String get() = if (isReady) "Voice updated" else "Needs more clips"
    val endDetail: String
        get() = if (isReady) "Try saying “Hey Life”." else "Confirm a few more when prompted."

    fun beginConfirm(): Pair<OwnerVoiceClipSession, VoiceClip>? {
        val clip = currentClip ?: return null
        if (phase != Phase.Clip) return null
        return copy(phase = Phase.Confirming) to clip
    }

    /** Counts `added == true` confirmations; skips refused/unknown replies silently to the next clip. */
    fun finishConfirm(added: Boolean): OwnerVoiceClipSession {
        if (phase != Phase.Confirming) return this
        val nextConfirmed = if (added) confirmedCount + 1 else confirmedCount
        val nextTotal = if (added) null else totalExemplars
        return advance(nextConfirmed, nextTotal)
    }

    /** Skips silently to the next clip without counting when a confirmation request fails. */
    fun skipAfterFailure(): OwnerVoiceClipSession =
        if (phase == Phase.Confirming) advance(confirmedCount, totalExemplars) else this

    /** Applies the authoritative `GET /owner-voice` exemplar count before showing the end stage. */
    fun applyFinalStatus(status: OwnerVoiceStatus?): OwnerVoiceClipSession {
        if (phase != Phase.Finishing) return this
        return copy(totalExemplars = status?.exemplars?.coerceAtLeast(0), phase = Phase.Finished)
    }

    /** Hides the clip and writes nothing to the server. */
    fun markNotMe(): OwnerVoiceClipSession =
        if (phase == Phase.Clip) advance(confirmedCount, totalExemplars) else this

    /** Skips the clip and writes nothing to the server. */
    fun skip(): OwnerVoiceClipSession =
        if (phase == Phase.Clip) advance(confirmedCount, totalExemplars) else this

    private fun advance(nextConfirmed: Int, nextTotal: Int?): OwnerVoiceClipSession {
        val nextIndex = index + 1
        return if (nextIndex in clips.indices) {
            copy(index = nextIndex, confirmedCount = nextConfirmed, totalExemplars = nextTotal, phase = Phase.Clip)
        } else {
            copy(
                index = nextIndex,
                confirmedCount = nextConfirmed,
                totalExemplars = nextTotal,
                phase = if (nextConfirmed > 0) Phase.Finishing else Phase.Finished,
            )
        }
    }

    companion object {
        const val MAX_CLIPS = 8
        const val ENOUGH_EXEMPLARS = 3

        fun of(clips: List<VoiceClip>, initialExemplars: Int): OwnerVoiceClipSession {
            val clean = clips.filter { it.isPlayableWithWords }.take(MAX_CLIPS)
            return OwnerVoiceClipSession(
                clips = clean,
                index = 0,
                confirmedCount = 0,
                totalExemplars = initialExemplars.coerceAtLeast(0),
                phase = if (clean.isNotEmpty()) Phase.Clip else Phase.Finished,
            )
        }
    }
}

/** Converts a `VoiceClip` into a `ReadAlongSource`, handling both job-relative and clip-relative word timings. */
internal fun VoiceClip.toReadAlongSource(): ReadAlongSource? {
    if (!isPlayableWithWords) return null
    val job = RecordingRef.normalizeUuid(jobId) ?: return null
    val cleanWords = words.mapNotNull { w ->
        val text = w.text.trim()
        if (text.isEmpty()) null else w.copy(text = text)
    }
    if (cleanWords.isEmpty()) return null
    val duration = (end - start).coerceAtLeast(0.0)
    val allTimed = cleanWords.all { it.start != null && it.end != null }
    val joined = StringBuilder()
    val timed = if (allTimed) mutableListOf<List<Long>>() else null
    val isClipRelative = allTimed &&
        start > 0.0 &&
        cleanWords.first().start!! < start - 0.1 &&
        cleanWords.all { it.end!! <= duration + 0.25 }
    val base = if (isClipRelative) 0.0 else start
    cleanWords.forEachIndexed { offset, word ->
        val piece = if (offset == 0) word.text else " ${word.text}"
        joined.append(piece)
        if (timed != null) {
            val startMs = ((word.start!! - base) * 1_000.0).roundToLong().coerceAtLeast(0L)
            val endMs = ((word.end!! - base) * 1_000.0).roundToLong().coerceAtLeast(startMs)
            timed += listOf(startMs, endMs, piece.length.toLong())
        }
    }
    return ReadAlongSource(
        audio = ReadAlongSource.Audio.Clip(job, start, end),
        text = joined.toString(),
        words = timed,
    )
}

/** Formats `"yyyy-MM-dd"` into `"25 Dec"`; returns trimmed raw string if unparseable or `""` if blank. */
internal fun formatClipDay(raw: String?): String {
    val trimmed = raw?.trim().orEmpty()
    if (trimmed.isEmpty()) return ""
    return try {
        LocalDate.parse(trimmed).format(DateTimeFormatter.ofPattern("d MMM", Locale.ENGLISH))
    } catch (_: DateTimeParseException) {
        trimmed
    }
}

/**
 * Walks up to 8 validated owner-voice clips (`OwnerVoiceClipsSheet.swift`, row C66) using `ReadAlong` and
 * the app's single shared `Store.playback`. Strictly scoped to `originVoicePairingId`: re-pairing stops playback,
 * cancels any in-flight confirmation, and closes the sheet cleanly.
 */
data class OwnerVoiceClipsPage(
    val initialClips: List<VoiceClip>,
    val initialExemplars: Int,
    val originVoicePairingId: String,
) : Page {
    @Composable override fun Content(app: App) {
        val brand = Brand.current
        val scope = rememberCoroutineScope()
        val playback = app.store.playback
        val activeVoicePairingId by app.store.voicePairingIdFlow.collectAsStateWithLifecycle()
        var session by remember(originVoicePairingId, initialClips) {
            mutableStateOf(OwnerVoiceClipSession.of(initialClips, initialExemplars))
        }
        var confirmJob by remember(originVoicePairingId) { mutableStateOf<Job?>(null) }
        var hasReportedFinish by remember(originVoicePairingId) { mutableStateOf(false) }

        fun reportFinishedIfNeeded() {
            if (hasReportedFinish) return
            hasReportedFinish = true
            if (isSameVoicePairing(originVoicePairingId, app.store.currentVoicePairingId())) {
                app.store.scope.launch {
                    app.voice.readStatus()
                    app.voice.readClips()
                }
            }
        }

        fun popThisPage() {
            if (app.pages.top.page == this@OwnerVoiceClipsPage) app.pages.back()
        }

        fun finishAndClose() {
            confirmJob?.cancel()
            confirmJob = null
            playback.stop()
            reportFinishedIfNeeded()
            popThisPage()
        }

        // Voice re-pairing or unpair immediately stops playback and exits so old clips never confirm on a new server.
        LaunchedEffect(activeVoicePairingId) {
            if (!isSameVoicePairing(originVoicePairingId, activeVoicePairingId)) {
                confirmJob?.cancel()
                confirmJob = null
                playback.stop()
                hasReportedFinish = true
                popThisPage()
            }
        }

        LaunchedEffect(session.phase, activeVoicePairingId) {
            if (session.phase != OwnerVoiceClipSession.Phase.Finishing) return@LaunchedEffect
            if (!isSameVoicePairing(originVoicePairingId, activeVoicePairingId)) {
                session = session.applyFinalStatus(null)
                return@LaunchedEffect
            }
            val latest = try {
                app.store.ownerVoiceFor(originVoicePairingId)?.status()
            } catch (_: LifeError) {
                null
            }
            if (isSameVoicePairing(originVoicePairingId, app.store.currentVoicePairingId())) {
                session = session.applyFinalStatus(latest)
            }
        }

        DisposableEffect(originVoicePairingId) {
            onDispose {
                confirmJob?.cancel()
                confirmJob = null
                playback.stop()
                reportFinishedIfNeeded()
            }
        }

        val pageTitle = session.progressLabel ?: "Your voice"
        PageFrame(app, pageTitle) { padding ->
            ScrollingColumn(padding) {
                when (session.phase) {
                    OwnerVoiceClipSession.Phase.Clip, OwnerVoiceClipSession.Phase.Confirming -> {
                        val isConfirming = session.phase == OwnerVoiceClipSession.Phase.Confirming
                        val clip = session.currentClip
                        val source = remember(clip) { clip?.toReadAlongSource() }
                        if (clip != null && source != null) {
                            Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(16.dp)) {
                                Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                    BasicText("Is this you?", style = heading(brand.ink))
                                    val day = formatClipDay(clip.day)
                                    if (day.isNotEmpty()) BasicText(day, style = small(brand.muted))
                                }

                                Box(
                                    Modifier
                                        .fillMaxWidth()
                                        .clip(RoundedCornerShape(Brand.block))
                                        .background(brand.tint)
                                        .padding(14.dp),
                                ) {
                                    ReadAlong(
                                        source = source,
                                        playback = playback,
                                        clips = app.store.clipAudio,
                                        pairingId = {
                                            app.store.currentVoicePairingId()
                                                ?.takeIf { isSameVoicePairing(originVoicePairingId, it) }
                                        },
                                        coordinator = app.store.recordingPlay,
                                        isDimmedBeforePlay = false,
                                        isVoiceCard = true,
                                        showsSpeed = false,
                                    )
                                }

                                Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                    Pill(
                                        if (isConfirming) "Saving…" else "Me",
                                        primary = true,
                                        Modifier.fillMaxWidth(),
                                    ) {
                                        if (isConfirming) return@Pill
                                        if (!isSameVoicePairing(originVoicePairingId, app.store.currentVoicePairingId())) {
                                            finishAndClose()
                                            return@Pill
                                        }
                                        val started = session.beginConfirm() ?: return@Pill
                                        session = started.first
                                        val targetClip = started.second
                                        playback.stopIf(source.playbackID)
                                        confirmJob?.cancel()
                                        confirmJob = scope.launch {
                                            val next = try {
                                                val api = app.store.ownerVoiceFor(originVoicePairingId)
                                                    ?: throw CancellationException("Voice pairing changed")
                                                val added = api.confirm(targetClip)
                                                session.finishConfirm(added)
                                            } catch (e: CancellationException) {
                                                throw e
                                            } catch (_: Throwable) {
                                                session.skipAfterFailure()
                                            }
                                            if (isSameVoicePairing(originVoicePairingId, app.store.currentVoicePairingId())) {
                                                session = next
                                            }
                                        }
                                    }
                                    Pill("Not me", primary = false, Modifier.fillMaxWidth()) {
                                        if (!isConfirming) {
                                            playback.stopIf(source.playbackID)
                                            session = session.markNotMe()
                                        }
                                    }
                                    Pill("Skip", primary = false, Modifier.fillMaxWidth()) {
                                        if (!isConfirming) {
                                            playback.stopIf(source.playbackID)
                                            session = session.skip()
                                        }
                                    }
                                }
                            }
                        } else {
                            QuietNote("No clips to check.")
                            Pill("Done", primary = true, Modifier.fillMaxWidth(), onClick = ::finishAndClose)
                        }
                    }

                    OwnerVoiceClipSession.Phase.Finishing -> {
                        Column(
                            Modifier.fillMaxWidth().heightIn(min = 180.dp),
                            verticalArrangement = Arrangement.spacedBy(12.dp, Alignment.CenterVertically),
                            horizontalAlignment = Alignment.CenterHorizontally,
                        ) {
                            CircularProgressIndicator(Modifier.size(28.dp), color = brand.muted, strokeWidth = 3.dp)
                            BasicText("Saving…", style = small(brand.muted))
                        }
                    }

                    OwnerVoiceClipSession.Phase.Finished -> {
                        Column(
                            Modifier.fillMaxWidth().heightIn(min = 220.dp),
                            verticalArrangement = Arrangement.spacedBy(14.dp, Alignment.CenterVertically),
                            horizontalAlignment = Alignment.CenterHorizontally,
                        ) {
                            Icon(
                                painterResource(if (session.isReady) R.drawable.ic_tick else R.drawable.ic_wave),
                                contentDescription = null,
                                modifier = Modifier.size(28.dp),
                                tint = if (session.isReady) brand.ok else brand.ai,
                            )
                            BasicText(
                                session.endHeadline,
                                style = heading(brand.ink).copy(textAlign = TextAlign.Center),
                            )
                            BasicText(
                                session.endDetail,
                                style = body(brand.muted).copy(textAlign = TextAlign.Center),
                            )
                            Pill("Done", primary = true, Modifier.fillMaxWidth(), onClick = ::finishAndClose)
                        }
                    }
                }
            }
        }
    }
}
