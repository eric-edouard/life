package com.ericedouard.life.matters

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.ericedouard.life.R
import com.ericedouard.life.blocks.LinkHost
import com.ericedouard.life.cards.hisClock
import com.ericedouard.life.thread.ThreadEntry
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.DatedRow
import com.ericedouard.life.ui.LocalOpenLink
import com.ericedouard.life.ui.MIN_TOUCH_TARGET_DP
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.QuietNote
import com.ericedouard.life.ui.RowWords
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.heading
import com.ericedouard.life.ui.headline
import com.ericedouard.life.ui.small
import com.ericedouard.life.voice.PlaybackStore
import com.ericedouard.life.voice.ReadAlongPlayButton
import com.ericedouard.life.voice.ReadAlongSource
import com.ericedouard.life.voice.RecordingPlayCoordinator
import com.ericedouard.life.voice.RecordingRef
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.time.Instant

/**
 * Content of a matter's History page: steps, his words (`told` and `newAsks` just sent), evidence with quote and audio,
 * what it waits for and when Life looks again, its worker with its external link, and how it closed with its proof;
 * one unified list, newest first, days on the left.
 */
@Composable
internal fun MatterHistoryContent(
    matter: Matter?,
    entries: List<ThreadEntry>,
    waitsFor: (ThreadEntry) -> String,
    playback: PlaybackStore,
    recordingPlay: RecordingPlayCoordinator,
    pairingId: () -> String?,
    onOpenRef: (String) -> Unit,
    evidence: @Composable (String) -> Unit,
) {
    val brand = Brand.current
    BasicText("History", Modifier.padding(bottom = 14.dp).semantics { heading() }, style = headline(brand.ink))
    if (matter == null) {
        QuietNote("Reading…")
        return
    }
    val clock = hisClock()
    val now = Instant.now()
    val history = matter.historyEntries(entries, clock, now)
    if (history.isEmpty()) {
        QuietNote("Nothing recorded yet.")
        return
    }
    val hasDays = history.any { it.day != null }
    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(24.dp)) {
        // Each day once, with what happened on it close together: a quote sits under the step it proves.
        val days = history.fold(emptyList<List<MatterHistoryEntry>>()) { days, entry ->
            if (days.isNotEmpty() && days.last().last().date == entry.date) days.dropLast(1) + listOf(days.last() + entry) else days + listOf(listOf(entry))
        }
        for (sameDay in days) {
            DatedRow(day = sameDay.first().day, hasDayColumn = hasDays) {
                Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    for (entry in sameDay) HistoryRow(entry, waitsFor, playback, recordingPlay, pairingId, onOpenRef, evidence)
                }
            }
        }
    }
}

@Composable
private fun HistoryRow(
    entry: MatterHistoryEntry,
    waitsFor: (ThreadEntry) -> String,
    playback: PlaybackStore,
    recordingPlay: RecordingPlayCoordinator,
    pairingId: () -> String?,
    onOpenRef: (String) -> Unit,
    evidence: @Composable (String) -> Unit,
) {
    val brand = Brand.current
    val openLink = LocalOpenLink.current
    when (entry) {
        is MatterHistoryEntry.ClosedEntry -> {
            val closed = entry.closed
            val title = "${if (closed.ending == "dropped") "Dropped" else "Done"}${if (closed.proof == "owner") " on your word" else ""}"
            DatedRow(
                day = null,
                hasDayColumn = false,
                spokenDescription = listOfNotNull(entry.day?.spoken, title).joinToString(". "),
            ) {
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    RowWords(title, entry.time)
                    if (closed.proof != "owner" && closed.refs.isNotEmpty()) {
                        var showProof by rememberSaveable(closed.at.epochSecond) { mutableStateOf(false) }
                        Pill(if (showProof) "Hide what proved it" else "What proved it", primary = false) { showProof = !showProof }
                        if (showProof) closed.refs.map { it.ref }.distinct().forEach { evidence(it) }
                    }
                }
            }
        }
        is MatterHistoryEntry.WatchEntry -> {
            val spoken = listOfNotNull(entry.day?.spoken, entry.watch.expects, entry.detail).joinToString(". ")
            DatedRow(day = null, hasDayColumn = false, spokenDescription = spoken) {
                RowWords(entry.watch.expects, entry.detail)
            }
        }
        is MatterHistoryEntry.WorkerEntry -> {
            val spoken = listOfNotNull(entry.name, entry.stands).joinToString(". ")
            DatedRow(day = null, hasDayColumn = false, spokenDescription = spoken) {
                Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    RowWords(entry.name, entry.stands)
                    entry.link?.let { link ->
                        Row(
                            Modifier
                                .heightIn(min = MIN_TOUCH_TARGET_DP.dp)
                                .clickable(role = Role.Button) { openLink(link) },
                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            BasicText(LinkHost.openLabel(link), style = heading(brand.ai))
                            Icon(
                                painterResource(R.drawable.ic_open),
                                contentDescription = null,
                                tint = brand.ai,
                                modifier = Modifier.size(14.dp),
                            )
                        }
                    }
                }
            }
        }
        is MatterHistoryEntry.AskEntry -> {
            val standing = entry.entry.standing(waitsFor)
            val spoken = listOfNotNull(entry.day?.spoken, entry.title, standing).joinToString(". ")
            DatedRow(day = null, hasDayColumn = false, spokenDescription = spoken) {
                RowWords(entry.title, standing)
            }
        }
        is MatterHistoryEntry.ToldEntry -> {
            val spoken = listOfNotNull(entry.day?.spoken, entry.told.words, entry.detail.ifBlank { null }).joinToString(". ")
            DatedRow(day = null, hasDayColumn = false, spokenDescription = spoken) {
                RowWords(entry.told.words, entry.detail)
            }
        }
        is MatterHistoryEntry.StepEntry -> {
            val step = entry.step
            val isDone = step.ending != null
            val sub = listOfNotNull(step.said?.let { "“$it”" }, step.detail).joinToString("\n").ifEmpty { null }
            val spoken = listOfNotNull(entry.day?.spoken, if (isDone) "Done" else null, step.text, step.said, step.detail).joinToString(". ")
            DatedRow(
                day = null,
                hasDayColumn = false,
                spokenDescription = spoken,
                modifier = if (isDone) Modifier.semantics { stateDescription = "Done" } else Modifier,
            ) {
                RowWords(step.text, sub, titleColor = brand.ink)
            }
        }
        is MatterHistoryEntry.SourceEntry -> {
            val spoken = listOfNotNull(entry.day?.spoken, entry.source.quote, entry.about).joinToString(". ")
            DatedRow(day = null, hasDayColumn = false, spokenDescription = spoken) {
                HistorySource(entry.source, entry.about, playback, recordingPlay, pairingId) { onOpenRef(entry.source.ref) }
            }
        }
    }
}

/** Verbatim evidence quote with optional pendant audio play button, opening the source on tap. */
@Composable
private fun HistorySource(
    source: Matter.Source,
    about: String,
    playback: PlaybackStore,
    coordinator: RecordingPlayCoordinator,
    pairingId: () -> String?,
    onClick: () -> Unit,
) {
    val brand = Brand.current
    val scope = rememberCoroutineScope()
    val clipSource = remember(source.audio, source.quote) {
        source.audio?.let { audio ->
            RecordingRef.normalizeUuid(audio.jobId)?.let { job ->
                ReadAlongSource(
                    audio = ReadAlongSource.Audio.Clip(job, audio.start, audio.end),
                    text = source.quote.orEmpty(),
                    words = null,
                )
            }
        }
    }
    val playId = clipSource?.playbackID
    val isCurrent = playId != null && playback.playingID == playId
    val isPlaying = isCurrent && playback.isPlaying
    var isFetching by remember(playId) { mutableStateOf(false) }
    var showSpinner by remember(playId) { mutableStateOf(false) }
    var failed by remember(playId) { mutableStateOf(false) }
    var audioNotKept by remember(playId) { mutableStateOf(false) }
    var latestAttempt by remember(playId) { mutableStateOf(0L) }
    var isAlive by remember(playId) { mutableStateOf(true) }

    LaunchedEffect(isFetching) {
        if (isFetching) {
            delay(250L)
            showSpinner = true
        } else {
            showSpinner = false
        }
    }
    DisposableEffect(playId, coordinator) {
        isAlive = true
        onDispose {
            isAlive = false
            coordinator.cancel(playId)
        }
    }

    val channelIcon = when (source.channel?.lowercase()) {
        "gmail", "mail", "email" -> R.drawable.ic_mail
        "voice", "pendant", "heard" -> R.drawable.ic_wave
        null -> if (clipSource != null) R.drawable.ic_wave else null
        else -> R.drawable.ic_chat
    }

    Row(Modifier.fillMaxWidth(), Arrangement.spacedBy(12.dp), Alignment.CenterVertically) {
        if (clipSource != null && playId != null && !audioNotKept) {
            ReadAlongPlayButton(
                isPlaying = isPlaying,
                isFetching = isFetching,
                showSpinner = showSpinner,
                failed = failed,
                ink = brand.ink,
                discBackground = brand.card,
                onClick = {
                    when {
                        isPlaying -> playback.pause()
                        isCurrent -> scope.launch { playback.resume() }
                        isFetching -> Unit
                        else -> {
                            val expectedPairing = pairingId()
                            if (expectedPairing == null) {
                                failed = true
                            } else {
                                val attempt = coordinator.claim()
                                latestAttempt = attempt
                                isFetching = true
                                failed = false
                                scope.launch {
                                    val outcome = coordinator.playClipResult(clipSource, 0.0, attempt, expectedPairing) { isAlive }
                                    if (!isAlive) return@launch
                                    if (attempt == latestAttempt) isFetching = false
                                    if (attempt == latestAttempt && coordinator.isCurrent(attempt, expectedPairing)) {
                                        when (outcome) {
                                            RecordingPlayCoordinator.PlayOutcome.NotKept -> {
                                                audioNotKept = true
                                                failed = false
                                            }
                                            RecordingPlayCoordinator.PlayOutcome.Failed -> failed = true
                                            else -> {}
                                        }
                                    }
                                }
                            }
                        }
                    }
                },
            )
        }
        Row(
            Modifier
                .weight(1f)
                .clip(RoundedCornerShape(Brand.control))
                .clickable(onClickLabel = "Open the original", role = Role.Button, onClick = onClick)
                .height(IntrinsicSize.Min)
                .heightIn(min = 48.dp)
                .padding(vertical = 2.dp),
            Arrangement.spacedBy(12.dp),
            Alignment.Top,
        ) {
            if (clipSource == null || audioNotKept) {
                Box(Modifier.width(3.dp).fillMaxHeight().heightIn(min = 32.dp).background(brand.tint, CircleShape))
            }
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                if (audioNotKept) {
                    BasicText("Audio not kept", style = small(brand.muted))
                }
                source.quote?.trim()?.ifEmpty { null }?.let {
                    BasicText("“$it”", style = TextStyle(fontFamily = Brand.sans, fontSize = 15.sp, lineHeight = 21.sp, color = brand.ink))
                } ?: BasicText("Open what Life read", style = body(brand.ink))
                Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
                    if (channelIcon != null) {
                        Icon(painterResource(channelIcon), contentDescription = null, modifier = Modifier.size(12.dp), tint = brand.muted)
                    }
                    BasicText("$about ↗", style = small(brand.muted))
                }
            }
        }
    }
}
