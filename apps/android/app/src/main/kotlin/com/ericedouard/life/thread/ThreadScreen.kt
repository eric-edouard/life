package com.ericedouard.life.thread

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.ericedouard.life.cards.CardRow
import com.ericedouard.life.shell.READING_WIDTH
import com.ericedouard.life.thread.ThreadTimeline.Line
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.DesignBasic
import com.ericedouard.life.ui.LocalDesign
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.QuietNote
import com.ericedouard.life.ui.SelectableWords
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.sized
import com.ericedouard.life.ui.title

/** The thread, newest at the bottom, in the sizes and gaps he set. A card is a row that opens it. `entryToShow` is
 * scrolled to; `wasShown` says so, or that Life's own newest page, read since he asked for it, does not hold it. */
@Composable
fun ThreadScreen(
    model: ThreadModel, padding: PaddingValues, entryToShow: EntryToShow?, wasShown: (Boolean) -> Unit,
    openCard: (String) -> Unit, tryAgain: () -> Unit,
) {
    val brand = Brand.current
    val design = LocalDesign.current
    val lines = model.timeline.lines
    val page = model.page
    if (page == null && lines.isEmpty()) {
        Column(Modifier.padding(padding).padding(20.dp), verticalArrangement = Arrangement.spacedBy(16.dp)) {
            QuietNote(model.problem ?: "Reading your thread…")
            if (model.problem != null) Pill("Try again", primary = false, onClick = tryAgain)
        }
        return
    }
    val list = rememberLazyListState()
    LaunchedEffect(entryToShow, page, model.pagesRead) {
        if (entryToShow == null || page == null) return@LaunchedEffect
        val index = lines.asReversed().indexOfFirst { it is Line.Turn && it.entry.entry == entryToShow.id }
        if (index >= 0) list.scrollToItem(index + if (model.staleBecause == null) 0 else 1)
        if (index >= 0 || model.pagesRead > entryToShow.pagesRead) wasShown(index >= 0)
    }
    Box(Modifier.fillMaxSize(), contentAlignment = Alignment.BottomCenter) {
        LazyColumn(
            Modifier.widthIn(max = READING_WIDTH).fillMaxSize(),
            state = list,
            reverseLayout = true,
            contentPadding = PaddingValues(
                start = design[DesignBasic.Gutter].dp, end = design[DesignBasic.Gutter].dp,
                top = padding.calculateTopPadding() + 12.dp, bottom = padding.calculateBottomPadding() + 12.dp,
            ),
            verticalArrangement = Arrangement.spacedBy(design[DesignBasic.TurnGap].dp),
        ) {
            model.staleBecause?.let { why ->
                item(key = "stale") {
                    Column(Modifier.semantics { liveRegion = LiveRegionMode.Polite }, verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        QuietNote("This may not be the newest. $why")
                        Pill("Try again", primary = false, onClick = tryAgain)
                    }
                }
            }
            items(lines.asReversed(), key = { it.key }) { line ->
                when (line) {
                    is Line.Turn -> Turn(line, model)
                    is Line.Card -> CardRow(line.card, model.answers) { openCard(line.card.ref) }
                }
            }
            val greeting = page?.opening?.greeting?.takeIf { it.isNotEmpty() }
            val subtitle = page?.opening?.subtitle?.takeIf { it.isNotEmpty() }
            if (greeting != null || subtitle != null) {
                item(key = "greeting") {
                    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        greeting?.let { BasicText(it, Modifier.semantics { heading() }, style = title(brand.ink)) }
                        subtitle?.let { QuietNote(it) }
                    }
                }
            }
        }
    }
}

/** His words in a quiet bubble on the right; Life's answer plain on the left, its links open and its words can be copied. */
@Composable
private fun Turn(line: Line.Turn, model: ThreadModel) {
    Column(verticalArrangement = Arrangement.spacedBy(LocalDesign.current[DesignBasic.SpeakerGap].dp)) {
        if (line.hasQuestion) Bubble(line.entry.words)
        line.response?.let { Answer(it, model.live[it.id], model) }
        // Its answer stands under a later ask of his; how the ask itself went still shows under it.
        if (line.response?.id != line.entry.id && line.entry.phase != ThreadEntry.Phase.Answered) Standing(line.entry, model)
    }
}

@Composable
private fun Answer(entry: ThreadEntry, live: LiveAnswer?, model: ThreadModel) {
    val brand = Brand.current
    val design = LocalDesign.current
    val style = body(brand.ink).sized(design[DesignBasic.AnswerSize], design[DesignBasic.AnswerLineSpacing])
    if (!entry.answer.isNullOrBlank()) return SelectableWords(entry.answer, style)
    Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
        live?.runs?.forEach { BasicText(it, style = style) }
        if (live != null) QuietNote(live.line)
        Standing(entry, model)
    }
}

private val LiveAnswer.line: String
    get() = when (stage) {
        LiveAnswer.Stage.Sending -> "Sending…"
        LiveAnswer.Stage.Received -> "Life has it…"
        LiveAnswer.Stage.Queued -> "Waiting for your last ask…"
        LiveAnswer.Stage.Reconnecting -> "Reconnecting…"
        LiveAnswer.Stage.OutOfReach -> "Waiting for a connection"
        LiveAnswer.Stage.Thinking -> step?.let { "${it.verb} ${it.what}…" } ?: "Thinking…"
    }

@Composable
private fun Standing(entry: ThreadEntry, model: ThreadModel) {
    when (entry.phase) {
        ThreadEntry.Phase.Sending -> if (entry.id !in model.live) QuietNote(entry.progress?.let { "${it.verb} ${it.what}…" } ?: "Life is on it…")
        ThreadEntry.Phase.Waiting -> QuietNote("Waiting for a connection")
        ThreadEntry.Phase.Stopped -> QuietNote("Stopped")
        ThreadEntry.Phase.Failed -> {
            BasicText(entry.failure, Modifier.semantics { liveRegion = LiveRegionMode.Polite }, style = body(Brand.current.flag))
            if (entry.isInterrupted) Pill("Continue", primary = false) { model.continueAsk(entry.id) }
            else if (entry.canAskAgain) Pill("Try again", primary = false) { model.askAgain(entry.id) }
        }
        ThreadEntry.Phase.Answered -> {}
    }
}

@Composable
private fun Bubble(words: String) {
    val brand = Brand.current
    val design = LocalDesign.current
    Box(Modifier.fillMaxWidth().padding(start = design[DesignBasic.OwnerInset].dp), contentAlignment = Alignment.CenterEnd) {
        SelectionContainer {
            BasicText(
                words,
                Modifier.background(brand.tint, RoundedCornerShape(Brand.block))
                    .padding(horizontal = design[DesignBasic.OwnerHorizontalPadding].dp, vertical = design[DesignBasic.OwnerVerticalPadding].dp),
                style = body(brand.ink).sized(design[DesignBasic.OwnerSize], design[DesignBasic.OwnerLineSpacing]),
            )
        }
    }
}
