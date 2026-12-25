package com.ericedouard.life.wear

import android.app.Activity
import android.content.Intent
import android.os.Bundle
import android.speech.RecognizerIntent
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.repeatOnLifecycle
import com.ericedouard.life.watch.FaceNote
import com.ericedouard.life.watch.WatchCard
import com.ericedouard.life.watch.WatchCommand
import com.ericedouard.life.watch.WatchCommandReply
import com.ericedouard.life.watch.WatchEvent
import com.ericedouard.life.watch.WatchRecordingGlance
import com.ericedouard.life.watch.WatchSnapshot
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.UUID

/** Life's dark OLED brand tokens for Wear OS (`assets/brand/tokens.css`, zero Material defaults). */
private object WatchBrand {
    val page = Color(0xFF000000)
    val card = Color(0xFF1A1C20)
    val ink = Color(0xFFFFF8EA)
    val muted = Color(0xFF8A867E)
    val flag = Color(0xFFF0896F)
    val ok = Color(0xFF78B88A)
    val tint = ink.copy(alpha = 0.12f)

    val title = TextStyle(color = ink, fontSize = 15.sp, fontWeight = FontWeight.SemiBold, fontFamily = FontFamily.SansSerif)
    val body = TextStyle(color = ink, fontSize = 13.sp, fontWeight = FontWeight.Normal, fontFamily = FontFamily.SansSerif)
    val small = TextStyle(color = muted, fontSize = 11.sp, fontWeight = FontWeight.Normal, fontFamily = FontFamily.SansSerif)
    val smallInk = TextStyle(color = ink, fontSize = 12.sp, fontWeight = FontWeight.Medium, fontFamily = FontFamily.SansSerif)
    val smallOnInk = TextStyle(color = page, fontSize = 12.sp, fontWeight = FontWeight.SemiBold, fontFamily = FontFamily.SansSerif)
    val smallFlag = TextStyle(color = flag, fontSize = 11.sp, fontWeight = FontWeight.Medium, fontFamily = FontFamily.SansSerif)
    val smallOk = TextStyle(color = ok, fontSize = 11.sp, fontWeight = FontWeight.Medium, fontFamily = FontFamily.SansSerif)
}

/**
 * Wear OS entry point: status, freshness, waiting cards, upcoming event, active work (W1a), plus live
 * non-queued pause/resume (`C145`), non-sensitive card answers (`C148`), and complication tap handling (`C146`).
 */
class WearMainActivity : ComponentActivity() {
    private val pendingComplicationToggle = MutableStateFlow<WatchRecordingGlance.Request?>(null)

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        consumeToggleIntent(intent)
        val store = WatchSnapshotStore.of(applicationContext)
        val commands = PhoneCommandClient.of(applicationContext)
        setContent {
            val lifecycle = LocalLifecycleOwner.current
            LaunchedEffect(lifecycle) {
                lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
                    WatchDataListenerService.syncLatest(applicationContext)
                }
            }
            val snapshot by store.snapshot.collectAsStateWithLifecycle()
            val faceNote by store.faceNote.collectAsStateWithLifecycle()
            val launchToggle by pendingComplicationToggle.collectAsStateWithLifecycle()
            WearAppScreen(
                snapshot = snapshot,
                faceNote = faceNote,
                launchToggle = launchToggle,
                onConsumeLaunchToggle = { pendingComplicationToggle.value = null },
                actionScope = lifecycleScope,
                onSendCommand = { command, pendingLabel -> commands.send(command, pendingLabel) },
            )
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        consumeToggleIntent(intent)
    }

    private fun consumeToggleIntent(intent: Intent?) {
        val raw = intent?.getStringExtra(EXTRA_COMPLICATION_TOGGLE) ?: return
        intent.removeExtra(EXTRA_COMPLICATION_TOGGLE)
        pendingComplicationToggle.value = when (raw) {
            TOGGLE_PAUSE -> WatchRecordingGlance.Request.Pause
            TOGGLE_RESUME -> WatchRecordingGlance.Request.Resume
            else -> null
        }
    }

    companion object {
        const val EXTRA_COMPLICATION_TOGGLE = "com.ericedouard.life.wear.COMPLICATION_TOGGLE"
        const val TOGGLE_PAUSE = "pause"
        const val TOGGLE_RESUME = "resume"
    }
}

@Composable
internal fun WearAppScreen(
    snapshot: WatchSnapshot?,
    faceNote: FaceNote? = null,
    launchToggle: WatchRecordingGlance.Request? = null,
    onConsumeLaunchToggle: () -> Unit = {},
    actionScope: CoroutineScope? = null,
    onSendCommand: suspend (WatchCommand, String) -> WatchCommandReply = { cmd, _ ->
        WatchCommandReply(cmd.id, ok = false, outcome = "No phone", detail = "Couldn't reach your phone.")
    },
) {
    val fallbackScope = rememberCoroutineScope()
    val commandScope = actionScope ?: fallbackScope
    val haptic = LocalHapticFeedback.current
    var nowMillis by remember { mutableLongStateOf(System.currentTimeMillis()) }
    var selectedCardRef by remember { mutableStateOf<String?>(null) }
    var recordingBusyLabel by remember { mutableStateOf<String?>(null) }
    var recordingFeedback by remember { mutableStateOf<WatchCommandReply?>(null) }

    // Re-evaluate freshness and FaceNote boundaries automatically without polling.
    LaunchedEffect(snapshot, faceNote) {
        while (true) {
            val now = System.currentTimeMillis()
            nowMillis = now
            val nextBoundary = nextRefreshMillis(snapshot, now, faceNote) ?: break
            val wait = (nextBoundary - now).coerceIn(500L, 60 * 60_000L)
            delay(wait)
        }
    }

    fun triggerRecording(request: WatchRecordingGlance.Request) {
        if (recordingBusyLabel != null) return
        val toRecord = request == WatchRecordingGlance.Request.Resume
        val label = if (toRecord) "Resuming…" else "Pausing…"
        recordingBusyLabel = label
        recordingFeedback = null
        haptic.performHapticFeedback(HapticFeedbackType.LongPress)
        commandScope.launch {
            val reply = onSendCommand(
                WatchCommand.SetRecording(id = UUID.randomUUID().toString(), toRecord = toRecord),
                label,
            )
            recordingBusyLabel = null
            recordingFeedback = reply
        }
    }

    LaunchedEffect(launchToggle) {
        val toggle = launchToggle ?: return@LaunchedEffect
        onConsumeLaunchToggle()
        triggerRecording(toggle)
    }

    val opened = selectedCardRef?.let { ref ->
        snapshot?.visibleCards(nowMillis)?.firstOrNull { it.ref == ref }
    }
    LaunchedEffect(opened == null) {
        if (opened == null) selectedCardRef = null
    }
    BackHandler(enabled = opened != null) { selectedCardRef = null }

    Box(
        Modifier
            .fillMaxSize()
            .background(WatchBrand.page),
    ) {
        if (opened != null) {
            val openedRef = opened.ref
            WatchCardDetailScreen(
                card = opened,
                commandScope = commandScope,
                onBack = { if (selectedCardRef == openedRef) selectedCardRef = null },
                onSendCommand = onSendCommand,
            )
        } else {
            WatchHomeScreen(
                snapshot = snapshot,
                nowMillis = nowMillis,
                recordingBusyLabel = recordingBusyLabel,
                recordingFeedback = recordingFeedback,
                onToggleRecording = ::triggerRecording,
                onSelectCard = { selectedCardRef = it.ref },
            )
        }
    }
}

@Composable
private fun WatchHomeScreen(
    snapshot: WatchSnapshot?,
    nowMillis: Long,
    recordingBusyLabel: String?,
    recordingFeedback: WatchCommandReply?,
    onToggleRecording: (WatchRecordingGlance.Request) -> Unit,
    onSelectCard: (WatchCard) -> Unit,
) {
    if (snapshot == null || snapshot.cleared) {
        Box(
            Modifier.fillMaxSize().padding(horizontal = 20.dp),
            contentAlignment = Alignment.Center,
        ) {
            Column(
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                BasicText("No status yet", style = WatchBrand.title.copy(textAlign = TextAlign.Center))
                BasicText("Open Life on your phone", style = WatchBrand.small.copy(textAlign = TextAlign.Center))
            }
        }
        return
    }

    val cards = snapshot.visibleCards(nowMillis)
    val waitingCount = snapshot.visibleWaitingCount(nowMillis)
    val nextEvent = snapshot.visibleEvent(nowMillis)
    val work = snapshot.visibleWork(nowMillis)

    LazyColumn(
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 26.dp, bottom = 32.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        snapshot.recording?.takeUnless { it.statusHeadline == "No pendant" }?.let { rec ->
            item(key = "recording") {
                RecordingCard(
                    recording = rec,
                    nowMillis = nowMillis,
                    busyLabel = recordingBusyLabel,
                    feedback = recordingFeedback,
                    onToggle = onToggleRecording,
                )
            }
        }

        if (waitingCount != null) {
            item(key = "waiting-header") {
                val label = if (waitingCount == 0) "Nothing’s waiting" else "$waitingCount waiting"
                val age = if (snapshot.isCardsStale(nowMillis)) {
                    snapshot.cardsReadAtMillis?.let { " · As of ${formatTime(it)}" }.orEmpty()
                } else ""
                BasicText(
                    "$label$age",
                    Modifier.padding(top = 4.dp, start = 4.dp).semantics { heading() },
                    style = WatchBrand.small,
                )
            }
            items(cards, key = { it.ref }) { card ->
                WatchCardRow(card, onClick = { onSelectCard(card) })
            }
        }

        if (nextEvent != null) {
            item(key = "event") {
                EventCard(nextEvent)
            }
        }

        if (work.isNotEmpty()) {
            item(key = "work") {
                WorkCard(work)
            }
        }
    }
}

@Composable
private fun RecordingCard(
    recording: WatchRecordingGlance,
    nowMillis: Long,
    busyLabel: String?,
    feedback: WatchCommandReply?,
    onToggle: (WatchRecordingGlance.Request) -> Unit,
) {
    val reading = recording.reading(nowMillis)
    val headline = recording.headline(nowMillis)
    val battery = recording.batteryLine(nowMillis)
    val isLowBattery = recording.batteryIsLow(nowMillis)
    val toggle = recording.toggle(nowMillis)
    val dotColor = when {
        recording.needsAttention -> WatchBrand.flag
        reading is WatchRecordingGlance.Reading.Confirmed && reading.microphone == WatchRecordingGlance.Microphone.Recording -> WatchBrand.flag
        recording.connected -> WatchBrand.ok
        else -> WatchBrand.muted
    }
    val sound = recording.soundLine()
    val summary = listOfNotNull("Pendant", headline, recording.statusDetail, battery?.let { "Battery $it" }).joinToString(". ")

    Column(
        Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(16.dp))
            .background(WatchBrand.card)
            .padding(12.dp),
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        Column(
            Modifier.semantics(mergeDescendants = true) { contentDescription = summary },
            verticalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            Row(
                Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Row(
                    Modifier.weight(1f),
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Box(Modifier.size(8.dp).clip(CircleShape).background(dotColor))
                    BasicText(headline, style = WatchBrand.title, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
                if (battery != null) {
                    BasicText(
                        battery,
                        style = if (isLowBattery) WatchBrand.smallFlag else WatchBrand.small,
                    )
                }
            }
            recording.statusDetail?.let { detail ->
                BasicText(detail, style = WatchBrand.small, maxLines = 2, overflow = TextOverflow.Ellipsis)
            }
            if (sound != null) {
                BasicText(sound, style = WatchBrand.small, maxLines = 1)
            }
        }

        if (busyLabel != null) {
            WatchPill(label = busyLabel, enabled = false, onClick = {})
        } else if (toggle != null) {
            val label = if (toggle == WatchRecordingGlance.Request.Pause) "Pause" else "Resume"
            WatchPill(label = label, enabled = true, onClick = { onToggle(toggle) })
        }

        if (feedback != null && busyLabel == null) {
            BasicText(
                feedback.detail ?: feedback.outcome,
                style = if (feedback.ok) WatchBrand.smallOk else WatchBrand.smallFlag,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
            )
        }
    }
}

@Composable
private fun WatchCardRow(card: WatchCard, onClick: () -> Unit) {
    Column(
        Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(14.dp))
            .background(WatchBrand.card)
            .clickable(role = Role.Button, onClick = onClick)
            .padding(horizontal = 12.dp, vertical = 10.dp),
        verticalArrangement = Arrangement.spacedBy(3.dp),
    ) {
        BasicText(card.title, style = WatchBrand.body, maxLines = 2, overflow = TextOverflow.Ellipsis)
        val sub = when {
            card.isSensitive -> "Open on phone"
            card.draftPreview != null -> card.draftPreview
            card.hasDraft -> "Draft ready"
            else -> null
        }
        if (sub != null) {
            BasicText(sub, style = WatchBrand.small, maxLines = 2, overflow = TextOverflow.Ellipsis)
        }
    }
}

@Composable
private fun EventCard(event: WatchEvent) {
    val line = listOfNotNull(formatTime(event.startsAtMillis), event.place).joinToString(" · ")
    Column(
        Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(14.dp))
            .background(WatchBrand.card)
            .padding(horizontal = 12.dp, vertical = 10.dp),
        verticalArrangement = Arrangement.spacedBy(2.dp),
    ) {
        BasicText("Next up", style = WatchBrand.small)
        BasicText(event.title, style = WatchBrand.body, maxLines = 2, overflow = TextOverflow.Ellipsis)
        BasicText(line, style = WatchBrand.small, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}

@Composable
private fun WorkCard(lines: List<String>) {
    Column(
        Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(14.dp))
            .background(WatchBrand.card)
            .padding(horizontal = 12.dp, vertical = 10.dp),
        verticalArrangement = Arrangement.spacedBy(3.dp),
    ) {
        BasicText("Working", style = WatchBrand.small)
        for (line in lines) {
            BasicText(line, style = WatchBrand.body, maxLines = 2, overflow = TextOverflow.Ellipsis)
        }
    }
}

@Composable
private fun WatchCardDetailScreen(
    card: WatchCard,
    commandScope: CoroutineScope,
    onBack: () -> Unit,
    onSendCommand: suspend (WatchCommand, String) -> WatchCommandReply,
) {
    val haptic = LocalHapticFeedback.current
    var busyLabel by remember(card.ref) { mutableStateOf<String?>(null) }
    var feedback by remember(card.ref) { mutableStateOf<WatchCommandReply?>(null) }
    var voiceError by remember(card.ref) { mutableStateOf<String?>(null) }

    fun runAction(action: WatchCommand.CardAction, pendingLabel: String, replyText: String? = null) {
        if (busyLabel != null || card.isSensitive) return
        busyLabel = pendingLabel
        feedback = null
        voiceError = null
        haptic.performHapticFeedback(HapticFeedbackType.LongPress)
        // Launched on activity/app-lived scope so navigating back or card disappearance never drops the command.
        commandScope.launch {
            val reply = onSendCommand(
                WatchCommand.AnswerCard(
                    id = UUID.randomUUID().toString(),
                    ref = card.ref,
                    cardVersion = card.cardVersion,
                    action = action,
                    replyText = replyText,
                ),
                pendingLabel,
            )
            busyLabel = null
            feedback = reply
            if (reply.ok) {
                delay(900L)
                onBack()
            }
        }
    }

    val speechLauncher = rememberLauncherForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        if (result.resultCode != Activity.RESULT_OK) return@rememberLauncherForActivityResult
        val spoken = result.data
            ?.getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS)
            ?.firstOrNull()
            ?.trim()
            ?.ifEmpty { null }
            ?: return@rememberLauncherForActivityResult
        runAction(WatchCommand.CardAction.Reply, "Replying…", replyText = spoken)
    }

    LazyColumn(
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(start = 18.dp, end = 18.dp, top = 26.dp, bottom = 32.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        item {
            BasicText(card.title, Modifier.semantics { heading() }, style = WatchBrand.title)
        }
        if (card.isSensitive) {
            item {
                BasicText("Confirm this on your phone.", style = WatchBrand.small)
            }
        } else {
            card.recipient?.let { to ->
                item {
                    BasicText("To $to", style = WatchBrand.small)
                }
            }
            if (card.draftPreview != null) {
                item {
                    BasicText(card.draftPreview!!, style = WatchBrand.body)
                }
            } else if (card.hasDraft) {
                item {
                    BasicText("Draft ready on your phone.", style = WatchBrand.small)
                }
            }
        }
        card.deadlineMillis?.let { due ->
            item {
                BasicText("By ${formatTime(due)}", style = WatchBrand.small)
            }
        }

        if (busyLabel != null) {
            item {
                WatchPill(label = busyLabel!!, enabled = false, onClick = {})
            }
        } else if (!card.isSensitive) {
            if (card.canSend) {
                item {
                    WatchPill(
                        label = "Send",
                        primary = true,
                        onClick = { runAction(WatchCommand.CardAction.Send, "Sending…") },
                    )
                }
            }
            if (card.canReply) {
                item {
                    WatchPill(
                        label = "Reply",
                        onClick = {
                            val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
                                putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                                putExtra(RecognizerIntent.EXTRA_PROMPT, "Speak your reply")
                            }
                            runCatching { speechLauncher.launch(intent) }.onFailure {
                                voiceError = "Voice reply unavailable on this watch."
                            }
                        },
                    )
                }
            }
            if (card.canLater) {
                item {
                    WatchPill(
                        label = "Later",
                        onClick = { runAction(WatchCommand.CardAction.Later, "Saving…") },
                    )
                }
            }
        }

        if (voiceError != null) {
            item {
                BasicText(voiceError!!, style = WatchBrand.smallFlag)
            }
        }
        if (feedback != null && busyLabel == null) {
            item {
                BasicText(
                    feedback!!.detail ?: feedback!!.outcome,
                    style = if (feedback!!.ok) WatchBrand.smallOk else WatchBrand.smallFlag,
                )
            }
        }

        item {
            WatchPill(
                label = "Back",
                modifier = Modifier.padding(top = 4.dp),
                onClick = onBack,
            )
        }
    }
}

@Composable
private fun WatchPill(
    label: String,
    modifier: Modifier = Modifier,
    primary: Boolean = false,
    enabled: Boolean = true,
    onClick: () -> Unit,
) {
    val bg = when {
        !enabled -> WatchBrand.tint.copy(alpha = 0.06f)
        primary -> WatchBrand.ink
        else -> WatchBrand.tint
    }
    val style = when {
        !enabled -> WatchBrand.small
        primary -> WatchBrand.smallOnInk
        else -> WatchBrand.smallInk
    }
    Box(
        modifier
            .fillMaxWidth()
            .heightIn(min = 44.dp)
            .clip(CircleShape)
            .background(bg)
            .clickable(enabled = enabled, role = Role.Button, onClick = onClick)
            .padding(horizontal = 14.dp, vertical = 10.dp),
        contentAlignment = Alignment.Center,
    ) {
        BasicText(label, style = style, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}

internal fun nextRefreshMillis(
    snapshot: WatchSnapshot?,
    nowMillis: Long,
    faceNote: FaceNote? = null,
): Long? {
    val candidates = mutableListOf<Long>()
    faceNote?.untilMillis?.takeIf { it > nowMillis }?.let { candidates += it }
    if (snapshot != null && !snapshot.cleared) {
        snapshot.recording?.let { candidates += it.changeDatesAfter(nowMillis) }
        snapshot.cardsReadAtMillis?.let {
            candidates += it + WatchSnapshot.STALE_AFTER_MILLIS
            candidates += it + WatchSnapshot.DROPPED_AFTER_MILLIS
        }
        snapshot.nextEventReadAtMillis?.let { candidates += it + WatchSnapshot.DROPPED_AFTER_MILLIS }
        snapshot.nextEvent?.startsAtMillis?.let { candidates += it }
        snapshot.workReadAtMillis?.let { candidates += it + WatchSnapshot.STALE_AFTER_MILLIS }
    }
    return candidates.filter { it > nowMillis }.minOrNull()
}

private val TIME_FORMATTER: DateTimeFormatter = DateTimeFormatter.ofPattern("HH:mm")

private fun formatTime(epochMillis: Long): String =
    TIME_FORMATTER.format(Instant.ofEpochMilli(epochMillis).atZone(ZoneId.systemDefault()))
