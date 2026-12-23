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
import com.ericedouard.life.connector.ThreadItem
import com.ericedouard.life.shell.READING_WIDTH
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
    val page = model.page
    if (page == null && model.asking == null) {
        Column(Modifier.padding(padding).padding(20.dp), verticalArrangement = Arrangement.spacedBy(16.dp)) {
            QuietNote(model.problem ?: "Reading your thread…")
            if (model.problem != null) Pill("Try again", primary = false, onClick = tryAgain)
        }
        return
    }
    val items = page?.items.orEmpty().sortedByDescending { it.at }
    val list = rememberLazyListState()
    LaunchedEffect(entryToShow, page, model.pagesRead) {
        if (entryToShow == null || page == null) return@LaunchedEffect
        val index = items.indexOfFirst { it is ThreadItem.Entry && it.id == entryToShow.id }
        if (index >= 0) list.scrollToItem(index + listOfNotNull(model.staleBecause, model.asking).size)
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
            model.asking?.let { asking -> item(key = "asking") { Asking(asking) { model.ask(asking.words, asking.from) } } }
            items(items, key = { it.key }) { item ->
                when (item) {
                    is ThreadItem.Entry -> Entry(item)
                    is ThreadItem.OwnerRequest -> CardRow(item.item, model.answers) { openCard(item.item.ref) }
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

/** An entry a link asked for, and how many pages Life had answered with by then. */
data class EntryToShow(val id: Int, val pagesRead: Int)

private val ThreadItem.key: String
    get() = when (this) {
        is ThreadItem.Entry -> "entry-$id"
        is ThreadItem.OwnerRequest -> "ask-${item.ref}"
    }

/** His words in a quiet bubble on the right; Life's answer plain on the left, its links open and its words can be copied. */
@Composable
private fun Entry(entry: ThreadItem.Entry) {
    val brand = Brand.current
    Turn(entry.words) {
        when {
            entry.answer != null -> SelectableWords(entry.answer, answerStyle())
            entry.error != null -> SelectionContainer { BasicText(entry.error, style = body(brand.flag)) }
            else -> QuietNote("Life is on it…")
        }
    }
}

/** Life's answers, in the size, weight and spacing he set. */
@Composable
internal fun answerStyle() = LocalDesign.current.let {
    body(Brand.current.ink).sized(it[DesignBasic.AnswerSize], it[DesignBasic.AnswerLineSpacing], it[DesignBasic.AnswerWeight])
}

@Composable
private fun Asking(asking: ThreadModel.Asking, tryAgain: () -> Unit) {
    val brand = Brand.current
    Turn(asking.words) {
        BasicText(
            asking.failure ?: asking.line, Modifier.semantics { liveRegion = LiveRegionMode.Polite },
            style = body(if (asking.failure != null) brand.flag else brand.muted),
        )
        // The same words under the same key: Life takes them once, however often he tries.
        if (asking.failure != null) Pill("Try again", primary = false, onClick = tryAgain)
    }
}

@Composable
internal fun Turn(words: String?, answer: @Composable () -> Unit) {
    Column(verticalArrangement = Arrangement.spacedBy(LocalDesign.current[DesignBasic.SpeakerGap].dp)) {
        words?.let { Bubble(it) }
        answer()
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
                style = body(brand.ink).sized(design[DesignBasic.OwnerSize], design[DesignBasic.OwnerLineSpacing], design[DesignBasic.OwnerWeight]),
            )
        }
    }
}
