package com.ericedouard.life.wear

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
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
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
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
import androidx.lifecycle.repeatOnLifecycle
import com.ericedouard.life.watch.WatchCard
import com.ericedouard.life.watch.WatchEvent
import com.ericedouard.life.watch.WatchRecordingGlance
import com.ericedouard.life.watch.WatchSnapshot
import kotlinx.coroutines.delay
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter

/** Life's dark OLED brand tokens for Wear OS (`assets/brand/tokens.css`, zero Material defaults). */
private object WatchBrand {
    val page = Color(0xFF000000)
    val card = Color(0xFF1A1C20)
    val ink = Color(0xFFFFF8EA)
    val muted = Color(0xFF8A867E)
    val flag = Color(0xFFF0896F)
    val ok = Color(0xFF78B88A)
    val tint = ink.copy(alpha = 0.10f)

    val title = TextStyle(color = ink, fontSize = 15.sp, fontWeight = FontWeight.SemiBold, fontFamily = FontFamily.SansSerif)
    val body = TextStyle(color = ink, fontSize = 13.sp, fontWeight = FontWeight.Normal, fontFamily = FontFamily.SansSerif)
    val small = TextStyle(color = muted, fontSize = 11.sp, fontWeight = FontWeight.Normal, fontFamily = FontFamily.SansSerif)
    val smallInk = TextStyle(color = ink, fontSize = 11.sp, fontWeight = FontWeight.Medium, fontFamily = FontFamily.SansSerif)
    val smallFlag = TextStyle(color = flag, fontSize = 11.sp, fontWeight = FontWeight.Medium, fontFamily = FontFamily.SansSerif)
}

/**
 * Wear OS entry point (Order W1a: read-only status, freshness, waiting cards, upcoming event, and active work).
 * W1b adds pause/resume and card/reminder actions over `MessageClient` (`WatchWire.COMMAND_PREFIX`).
 */
class WearMainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val store = WatchSnapshotStore.of(applicationContext)
        setContent {
            val lifecycle = LocalLifecycleOwner.current
            LaunchedEffect(lifecycle) {
                lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
                    WatchDataListenerService.syncLatest(applicationContext)
                }
            }
            val snapshot by store.snapshot.collectAsStateWithLifecycle()
            WearAppScreen(snapshot)
        }
    }
}

@Composable
internal fun WearAppScreen(snapshot: WatchSnapshot?) {
    var nowMillis by remember { mutableLongStateOf(System.currentTimeMillis()) }
    var selectedCardRef by remember { mutableStateOf<String?>(null) }

    // Re-evaluate freshness boundaries automatically so stale readings turn "Last known" without polling.
    LaunchedEffect(snapshot) {
        while (true) {
            val now = System.currentTimeMillis()
            nowMillis = now
            val nextBoundary = nextRefreshMillis(snapshot, now) ?: break
            val wait = (nextBoundary - now).coerceIn(500L, 60 * 60_000L)
            delay(wait)
        }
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
            WatchCardDetailScreen(card = opened, onBack = { selectedCardRef = null })
        } else {
            WatchHomeScreen(
                snapshot = snapshot,
                nowMillis = nowMillis,
                onSelectCard = { selectedCardRef = it.ref },
            )
        }
    }
}

@Composable
private fun WatchHomeScreen(
    snapshot: WatchSnapshot?,
    nowMillis: Long,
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
        snapshot.recording?.let { rec ->
            item(key = "recording") {
                RecordingCard(rec, nowMillis)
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
private fun RecordingCard(recording: WatchRecordingGlance, nowMillis: Long) {
    val reading = recording.reading(nowMillis)
    val headline = recording.headline(nowMillis)
    val battery = recording.batteryLine(nowMillis)
    val isLowBattery = recording.batteryIsLow(nowMillis)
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
            .semantics(mergeDescendants = true) { contentDescription = summary }
            .padding(12.dp),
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
private fun WatchCardDetailScreen(card: WatchCard, onBack: () -> Unit) {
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
        } else if (card.draftPreview != null) {
            item {
                BasicText(card.draftPreview!!, style = WatchBrand.body)
            }
        } else if (card.hasDraft) {
            item {
                BasicText("Draft ready on your phone.", style = WatchBrand.small)
            }
        }
        card.deadlineMillis?.let { due ->
            item {
                BasicText("By ${formatTime(due)}", style = WatchBrand.small)
            }
        }
        item {
            Box(
                Modifier
                    .fillMaxWidth()
                    .padding(top = 6.dp)
                    .heightIn(min = 44.dp)
                    .clip(CircleShape)
                    .background(WatchBrand.tint)
                    .clickable(role = Role.Button, onClick = onBack)
                    .padding(vertical = 10.dp),
                contentAlignment = Alignment.Center,
            ) {
                BasicText("Back", style = WatchBrand.smallInk)
            }
        }
    }
}

internal fun nextRefreshMillis(snapshot: WatchSnapshot?, nowMillis: Long): Long? {
    if (snapshot == null || snapshot.cleared) return null
    val candidates = mutableListOf<Long>()
    snapshot.recording?.let { candidates += it.changeDatesAfter(nowMillis) }
    snapshot.cardsReadAtMillis?.let {
        candidates += it + WatchSnapshot.STALE_AFTER_MILLIS
        candidates += it + WatchSnapshot.DROPPED_AFTER_MILLIS
    }
    snapshot.nextEventReadAtMillis?.let { candidates += it + WatchSnapshot.DROPPED_AFTER_MILLIS }
    snapshot.nextEvent?.startsAtMillis?.let { candidates += it }
    snapshot.workReadAtMillis?.let { candidates += it + WatchSnapshot.STALE_AFTER_MILLIS }
    return candidates.filter { it > nowMillis }.minOrNull()
}

private val TIME_FORMATTER: DateTimeFormatter = DateTimeFormatter.ofPattern("HH:mm")

private fun formatTime(epochMillis: Long): String =
    TIME_FORMATTER.format(Instant.ofEpochMilli(epochMillis).atZone(ZoneId.systemDefault()))
