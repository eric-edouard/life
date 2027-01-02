package com.ericedouard.life.thread

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.text.format.DateFormat
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.wrapContentWidth
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.ericedouard.life.R
import com.ericedouard.life.files.SentFiles
import com.ericedouard.life.files.ThreadFile
import com.ericedouard.life.press.PressWording
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.DesignBasic
import com.ericedouard.life.ui.LocalDesign
import com.ericedouard.life.ui.LocalOpenLink
import com.ericedouard.life.ui.MarkdownWords
import com.ericedouard.life.ui.Motion
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.QuietNote
import com.ericedouard.life.ui.ShimmerText
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.heading
import com.ericedouard.life.ui.shimmer
import com.ericedouard.life.ui.sized
import com.ericedouard.life.ui.small
import java.io.File
import java.time.Instant
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.util.Locale
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** A quiet line naming the day. */
@Composable
internal fun DayMark(day: LocalDate, modifier: Modifier = Modifier) {
    val locale = LocalConfiguration.current.locales[0]
    BasicText(
        dayName(day, LocalDate.now(), DateFormat.getBestDateTimePattern(locale, "EEEEdMMMM"), locale),
        modifier.fillMaxWidth().semantics { heading() }, style = small(Brand.current.muted).copy(textAlign = TextAlign.Center),
    )
}

internal fun dayName(day: LocalDate, today: LocalDate, pattern: String, locale: Locale): String = when (day) {
    today -> "Today"
    today.minusDays(1) -> "Yesterday"
    else -> day.format(DateTimeFormatter.ofPattern(pattern, locale))
}

/** Shared owner bubble with optional sent files, used by both the Life thread and the side chat. */
@Composable
internal fun OwnerMessageBubble(
    text: String,
    modifier: Modifier = Modifier,
    files: List<ThreadFile> = emptyList(),
    loadFile: (suspend (ThreadFile) -> File?)? = null,
    onOpenFile: ((ThreadFile) -> Unit)? = null,
    cacheFilePictures: Boolean = true,
    bubbleModifier: Modifier = Modifier,
    header: (@Composable (Modifier) -> Unit)? = null,
    overlay: (@Composable BoxScope.() -> Unit)? = null,
    above: (@Composable () -> Unit)? = null,
    below: (@Composable () -> Unit)? = null,
) {
    val brand = Brand.current
    val design = LocalDesign.current
    Column(
        modifier.fillMaxWidth().padding(start = design[DesignBasic.OwnerInset].dp),
        verticalArrangement = Arrangement.spacedBy(6.dp),
        horizontalAlignment = Alignment.End,
    ) {
        above?.invoke()
        if (files.isNotEmpty() && loadFile != null) {
            SentFiles(files = files, loadFile = loadFile, open = onOpenFile, cachePictures = cacheFilePictures)
        }
        if (text.isNotEmpty() || header != null) {
            Box {
                val bubble = Modifier.clip(RoundedCornerShape(Brand.block)).background(brand.tint).then(bubbleModifier)
                val inset = Modifier.padding(horizontal = design[DesignBasic.OwnerHorizontalPadding].dp, vertical = design[DesignBasic.OwnerVerticalPadding].dp)
                if (header == null) BasicText(text, bubble.then(inset), style = questionStyle())
                else ReplyBubble(bubble) {
                    header(Modifier.padding(start = 4.dp, top = 4.dp, end = 4.dp, bottom = if (text.isEmpty()) 4.dp else 0.dp))
                    if (text.isNotEmpty()) BasicText(text, inset, style = questionStyle())
                }
                overlay?.invoke(this)
            }
        }
        below?.invoke()
    }
}

@Composable
internal fun PressLine() {
    val muted = Brand.current.muted
    Row(
        Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(7.dp, Alignment.End),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(painterResource(R.drawable.ic_pendant), contentDescription = null, Modifier.size(16.dp), tint = muted)
        BasicText(PressWording.PRESSED, style = small(muted))
    }
}

@Composable
internal fun Caption(icon: Int, words: String) = Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
    Icon(painterResource(icon), contentDescription = null, modifier = Modifier.size(14.dp), tint = Brand.current.muted)
    BasicText(words, style = small(Brand.current.muted))
}

@Composable
internal fun questionStyle() = LocalDesign.current.let {
    body(Brand.current.ink).sized(it[DesignBasic.OwnerSize], it[DesignBasic.OwnerLineSpacing], it[DesignBasic.OwnerWeight])
}

/** A question and its answer as the thread draws them, with nothing to tap: Settings' example of his text and spacing. */
@Composable
internal fun ExampleTurn(question: String, answer: String) {
    val design = LocalDesign.current
    Column(verticalArrangement = Arrangement.spacedBy(design[DesignBasic.SpeakerGap].dp)) {
        BasicText(
            question,
            Modifier.fillMaxWidth().padding(start = design[DesignBasic.OwnerInset].dp).wrapContentWidth(Alignment.End)
                .clip(RoundedCornerShape(Brand.block)).background(Brand.current.tint)
                .padding(horizontal = design[DesignBasic.OwnerHorizontalPadding].dp, vertical = design[DesignBasic.OwnerVerticalPadding].dp),
            style = questionStyle(),
        )
        MarkdownWords(answer, isAnswer = true, isLive = true)
    }
}

/** One exchange a live voice answered without asking Life: his heard words in his bubble, the voice's answer as Life's
 * ordinary text, and one quiet muted line beneath. No button, border, or color of its own; TalkBack reads the three in order. */
@Composable
internal fun VoiceExchangeRow(exchange: VoiceExchange, answer: String) {
    val design = LocalDesign.current
    val brand = Brand.current
    Column(verticalArrangement = Arrangement.spacedBy(design[DesignBasic.SpeakerGap].dp)) {
        if (exchange.heard.isNotBlank()) {
            BasicText(
                exchange.heard,
                Modifier.fillMaxWidth().padding(start = design[DesignBasic.OwnerInset].dp).wrapContentWidth(Alignment.End)
                    .clip(RoundedCornerShape(Brand.block)).background(brand.tint)
                    .padding(horizontal = design[DesignBasic.OwnerHorizontalPadding].dp, vertical = design[DesignBasic.OwnerVerticalPadding].dp),
                style = questionStyle(),
            )
        }
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            MarkdownWords(answer, isAnswer = true)
            Caption(R.drawable.ic_wave, "Answered by the voice")
        }
    }
}

/** Shares an answer's plain words via Android's share sheet (row A259). */
internal fun shareAnswerText(context: Context, words: String): Boolean {
    if (words.isBlank()) return false
    val intent = Intent(Intent.ACTION_SEND).apply {
        type = "text/plain"
        putExtra(Intent.EXTRA_TEXT, words)
    }
    return try {
        context.startActivity(Intent.createChooser(intent, null))
        true
    } catch (_: ActivityNotFoundException) {
        false
    }
}

/** Formats a server `{verb, what}` step into the thread's live working line; empty falls back to "Thinking…". */
internal fun stepLineText(verb: String?, what: String? = null): String {
    val v = verb?.trim().orEmpty()
    if (v.isEmpty()) return "Thinking…"
    val w = what?.trim().orEmpty()
    return if (w.isEmpty()) v else "$v $w"
}

/** Shared live working step line (`ShimmerText` + polite live region), used by Life's thread and the side chat. */
@Composable
internal fun WorkingStepLine(text: String, modifier: Modifier = Modifier) {
    ShimmerText(
        text = text.ifBlank { "Thinking…" },
        modifier = modifier.semantics { liveRegion = LiveRegionMode.Polite },
    )
}

/** Shared settled answer row (Markdown, Stopped note, Failure reason, Try again), used by the side chat. */
@Composable
internal fun ThreadAnswerRow(
    text: String,
    isStopped: Boolean,
    isFailed: Boolean,
    failureReason: String?,
    canRetry: Boolean,
    onTryAgain: () -> Unit,
) {
    Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
        if (text.isNotBlank()) {
            MarkdownWords(text, isAnswer = true, isLive = false)
        }
        when {
            isStopped -> {
                QuietNote("Stopped")
                if (canRetry) Pill("Try again", primary = false, onClick = onTryAgain)
            }
            isFailed -> {
                Failure(failureReason?.trim()?.ifEmpty { null } ?: "Couldn't get a reply.")
                if (canRetry) Pill("Try again", primary = false, onClick = onTryAgain)
            }
        }
    }
}

internal fun showsCompactingLine(isWorking: Boolean, isCompacting: Boolean, live: LiveAnswer?): Boolean =
    isWorking && isCompacting && live?.isCutOff != true &&
        (live == null || live.stage == LiveAnswer.Stage.Thinking || live.stage == LiveAnswer.Stage.Received)

@Composable
internal fun CompactingLine() {
    val brand = Brand.current
    Row(
        Modifier
            .semantics { liveRegion = LiveRegionMode.Polite }
            .shimmer(durationMillis = Motion.ASK_SHIMMER_DURATION_MS),
        horizontalArrangement = Arrangement.spacedBy(6.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(painterResource(R.drawable.ic_compact), contentDescription = null, modifier = Modifier.size(14.dp), tint = brand.muted)
        BasicText("Compacting…", style = body(brand.muted))
    }
}

@Composable
internal fun Failure(why: String) = BasicText(why, Modifier.semantics { liveRegion = LiveRegionMode.Polite }, style = body(Brand.current.flag))

/** Work an agent took over: what it does, how far it is, and Undo while under way. A tap opens its matter. */
@Composable
internal fun HandedRows(
    handed: List<Handed>,
    canUndo: Boolean,
    onUndo: suspend (String) -> String?,
) {
    val now by produceState(Instant.now(), handed) {
        while (handed.any { (it.matter != null && it.running) || it.waitUntil != null }) {
            value = Instant.now()
            delay(60_000)
        }
    }
    val zone = java.time.ZoneId.systemDefault()
    val rows = handed.mapNotNull { work -> work.standing(now, zone)?.let { work to it } }
    if (rows.isEmpty()) return
    val brand = Brand.current
    val open = LocalOpenLink.current
    val scope = rememberCoroutineScope()
    var undoing by remember { mutableStateOf(emptySet<String>()) }
    var failures by remember { mutableStateOf(emptyMap<String, String>()) }
    rows.forEach { (work, standing) ->
        val isUndoing = work.kind in undoing
        val showUndo = canUndo && work.running && !isUndoing && work.kind.isNotEmpty()
        val runUndo: () -> Unit = {
            undoing = undoing + work.kind
            failures = failures - work.kind
            scope.launch {
                val why = onUndo(work.kind)
                undoing = undoing - work.kind
                if (why != null) failures = failures + (work.kind to why)
            }
        }
        if (work.isInlineThinking(now, zone)) {
            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Row(
                    Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    WorkingStepLine(work.title, Modifier.weight(1f))
                    if (showUndo) {
                        Pill("Undo", primary = false, onClick = runUndo)
                    } else if (isUndoing) {
                        BasicText("Undoing…", style = small(brand.muted))
                    }
                }
                failures[work.kind]?.let { why -> Failure(why) }
            }
            return@forEach
        }
        val left = if (isUndoing) null else work.left(now)
        Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Row(
                Modifier.fillMaxWidth().clip(RoundedCornerShape(Brand.block)).background(brand.card)
                    .padding(16.dp),
                horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.CenterVertically,
            ) {
                Row(
                    Modifier.weight(1f)
                        .then(work.matter?.let { matter -> Modifier.clickable(onClickLabel = "Open") { open("life:$matter") } } ?: Modifier),
                    horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.CenterVertically,
                ) {
                    if (left != null) CircularProgressIndicator({ left.done }, Modifier.size(20.dp), color = brand.ai, trackColor = brand.tint, strokeWidth = 3.dp)
                    Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        BasicText(work.title, style = heading(brand.ink))
                        BasicText(
                            if (isUndoing) "Undoing…" else listOfNotNull(standing, left?.words).joinToString(" · "),
                            style = small(brand.muted),
                        )
                    }
                }
                if (showUndo) {
                    Pill("Undo", primary = false, onClick = runUndo)
                }
            }
            failures[work.kind]?.let { Failure(it) }
        }
    }
}
