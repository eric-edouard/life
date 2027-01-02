package com.ericedouard.life.thread

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.scaleOut
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyListLayoutInfo
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.Saver
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.runtime.snapshots.Snapshot
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.layout.layout
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.ericedouard.life.R
import com.ericedouard.life.thread.ThreadTimeline.Line
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.DesignBasic
import com.ericedouard.life.ui.JumpPill
import com.ericedouard.life.ui.LocalDesign
import com.ericedouard.life.ui.OnMore
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.QuietNote
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.newMessagesWords
import com.ericedouard.life.ui.rememberIsFarUp
import com.ericedouard.life.ui.small
import kotlinx.coroutines.delay

/** State of a notification/link jump waiting for a specific thread entry (`entryToShow`, row A033). */
internal sealed interface EntryLoadState {
    data object Idle : EntryLoadState
    data object Loading : EntryLoadState
    data class Found(val rowKey: String) : EntryLoadState
    data object NotFound : EntryLoadState
}

internal fun threadEntryLoadState(
    entryToShow: EntryToShow?,
    lines: List<Line>,
    pagesRead: Int,
): EntryLoadState {
    val wanted = entryToShow ?: return EntryLoadState.Idle
    val row = lines.firstOrNull { it is Line.Turn && it.entry.entry == wanted.id }
    if (row != null) return EntryLoadState.Found(row.key)
    return if (pagesRead > wanted.pagesRead) EntryLoadState.NotFound else EntryLoadState.Loading
}

/** What the rows at `indexes` are, by ref: a turn Life has numbered, a card. A header row or an ask still on its way is none. */
internal fun threadRefsInView(lines: List<Line>, indexes: List<Int>): List<String> = indexes.mapNotNull { index ->
    when (val line = lines.getOrNull(index)) {
        is Line.Turn -> line.entry.entry?.let { "entry:$it" }
        is Line.Card -> line.card.ref
        null -> null
    }
}

/** Number of header items rendered before `lines[0]` (day mark + optional `PeopleRow`). */
internal fun threadHeaderOffset(hasPeopleRow: Boolean): Int = if (hasPeopleRow) 2 else 1

/** LazyColumn item index for `lines[rowIndex]`. */
internal fun threadListIndex(rowIndex: Int, hasPeopleRow: Boolean): Int = rowIndex + threadHeaderOffset(hasPeopleRow)

/** LazyColumn item index for the last line in `lines` (plus any queued follow-up rows). */
internal fun threadBottomIndex(lineCount: Int, hasPeopleRow: Boolean, queuedCount: Int = 0): Int =
    (lineCount + queuedCount - 1).coerceAtLeast(0) + threadHeaderOffset(hasPeopleRow)

/** A queued ask waiting for the active turn to finish: dimmed owner bubble with inline Send now, Edit and Cancel. */
@Composable
internal fun QueuedAskRow(
    queued: QueuedAsk,
    sendNow: () -> Unit,
    edit: () -> Unit,
    cancel: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val brand = Brand.current
    Column(
        modifier = modifier,
        horizontalAlignment = Alignment.End,
        verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        if (queued.words.isNotEmpty() || queued.files.isNotEmpty()) {
            val shown = queued.words.ifEmpty {
                if (queued.files.size == 1) "1 attachment" else "${queued.files.size} attachments"
            }
            Box(
                Modifier
                    .alpha(0.6f)
                    .clip(RoundedCornerShape(Brand.panel))
                    .background(brand.card)
                    .padding(horizontal = 18.dp, vertical = 14.dp),
            ) {
                BasicText(shown, style = body(brand.ink))
            }
        }
        Row(
            horizontalArrangement = Arrangement.spacedBy(12.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            BasicText("Queued", style = small(brand.muted))
            Row(
                Modifier
                    .heightIn(min = 48.dp)
                    .clip(RoundedCornerShape(50))
                    .clickable(role = Role.Button, onClick = sendNow)
                    .padding(horizontal = 8.dp),
                horizontalArrangement = Arrangement.spacedBy(4.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Icon(painterResource(R.drawable.ic_send), contentDescription = null, modifier = Modifier.size(14.dp), tint = brand.ink)
                BasicText("Send now", style = small(brand.ink))
            }
            Row(
                Modifier
                    .heightIn(min = 48.dp)
                    .clip(RoundedCornerShape(50))
                    .clickable(role = Role.Button, onClick = edit)
                    .padding(horizontal = 8.dp),
                horizontalArrangement = Arrangement.spacedBy(4.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Icon(painterResource(R.drawable.ic_pencil), contentDescription = null, modifier = Modifier.size(14.dp), tint = brand.muted)
                BasicText("Edit", style = small(brand.muted))
            }
            Box(
                Modifier
                    .size(48.dp)
                    .clip(CircleShape)
                    .clickable(role = Role.Button, onClickLabel = "Cancel queued message", onClick = cancel),
                contentAlignment = Alignment.Center,
            ) {
                Icon(
                    painterResource(R.drawable.ic_close),
                    contentDescription = "Cancel queued message",
                    modifier = Modifier.size(15.dp),
                    tint = brand.muted,
                )
            }
        }
    }
}

/** Tells TalkBack that an answer ended: its words come in unsaid, and the line of what Life does only goes away. */
@Composable
internal fun AnswerNews(model: ThreadModel, isThreadInFront: Boolean, modifier: Modifier) {
    val haptics = LocalHapticFeedback.current
    val inFront by rememberUpdatedState(isThreadInFront)
    // Felt only with the thread in front (mirrors iOS `ThreadView.swift:784`, gated by `phone.haptics` via `LifeTheme`).
    OnMore(model.answersBegun) { if (inFront) haptics.performHapticFeedback(HapticFeedbackType.ContextClick) }
    var said by remember { mutableStateOf("") }
    var landed by remember { mutableIntStateOf(0) }
    OnMore(model.answersLanded) { landed++ }
    LaunchedEffect(landed) {
        if (landed == 0) return@LaunchedEffect
        // Emptied first: only a change is said, and the last answer may still stand there.
        said = ""
        delay(100)
        said = "Life answered"
        delay(2_000)
        said = ""
    }
    Box(modifier.size(1.dp).semantics { liveRegion = LiveRegionMode.Polite; contentDescription = said })
}

/** The newest page would not come: said under the last row, inside it, so the last row stays the list's end. */
@Composable
internal fun Stale(why: String, modifier: Modifier, tryAgain: () -> Unit) =
    Column(modifier.semantics { liveRegion = LiveRegionMode.Polite }, Arrangement.spacedBy(8.dp)) {
        QuietNote("This may not be the newest. $why")
        Pill("Try again", primary = false, onClick = tryAgain)
    }

/** Words of his that nothing answered yet stay close to his next ones. */
@Composable
internal fun gapBetween(above: Line, line: Line, model: ThreadModel) = remember(line, above) {
    derivedStateOf {
        val isAlone = above is Line.Turn && line is Line.Turn && line.day == null && line.hasQuestion &&
            !above.showsLife(model.live[above.entry.id], model.working?.id == above.entry.id)
        if (isAlone) 12.dp else null
    }
}.value ?: LocalDesign.current[DesignBasic.TurnGap].dp

/** The one button floating over the thread's foot: to the words he hasn't read, above or below him, else down to
 * the newest. */
@Composable
internal fun JumpButton(
    list: LazyListState,
    unreadAbove: Int?,
    unreadBelow: Int?,
    hideFloatingPills: Boolean = false,
    go: () -> Unit,
) {
    val isFar = rememberIsFarUp(list) { belowPx }
    // Its words stay as it leaves.
    val lastCount = remember { mutableIntStateOf(0) }
    if (unreadAbove != null) lastCount.intValue = unreadAbove
    Box(contentAlignment = Alignment.BottomCenter) {
        AnimatedVisibility(unreadAbove != null && !hideFloatingPills, enter = fadeIn() + scaleIn(), exit = fadeOut() + scaleOut()) {
            JumpPill(newMessagesWords(unreadAbove ?: lastCount.intValue), "Goes to where you left off", isUp = true, onClick = go)
        }
        AnimatedVisibility(isFar && unreadAbove == null && !hideFloatingPills, enter = fadeIn() + scaleIn(), exit = fadeOut() + scaleOut()) {
            JumpPill(unreadBelow?.let(::newMessagesWords), "Goes to where you left off", onClick = go)
        }
    }
}

@Composable
internal fun Spinner(says: String, modifier: Modifier = Modifier) =
    CircularProgressIndicator(modifier.size(28.dp).semantics { contentDescription = says }, color = Brand.current.muted, strokeWidth = 3.dp)

/** How much of the thread is under what he sees: measured while the last row is on screen, guessed from the rows on
 * screen beyond that. */
internal val LazyListState.belowPx: Int get() = layoutInfo.belowPx
/** More than a screen above the newest words. */
internal val LazyListState.isFarUp: Boolean get() = layoutInfo.run { belowPx > viewportEndOffset - afterContentPadding }
private val LazyListLayoutInfo.belowPx: Int
    get() {
        val shown = visibleItemsInfo
        val lowest = shown.lastOrNull() ?: return 0
        val hidden = totalItemsCount - 1 - lowest.index
        return lowest.offset + lowest.size - (viewportEndOffset - afterContentPadding) + hidden * (shown.sumOf { it.size } / shown.size)
    }

/** Near enough: a last line half out of sight is still the bottom. Nothing laid out yet is too. */
internal val LazyListState.isAtBottom: Boolean
    get() = layoutInfo.run { (visibleItemsInfo.isEmpty() || visibleItemsInfo.last().index == totalItemsCount - 1) && belowPx <= NEAR_PX }

/** Shared bottom-keeper for `ThreadScreen` and `PluginChatScreen`: anchors to bottom when [keepsBottom] is true OR
 * when the viewport shrinks (keyboard / composer) while [wasAtBottom] is true — never following content growth while
 * reading (#2, #3, #6, #7). */
@Composable
internal fun rememberKeepBottom(
    list: LazyListState,
    lastIndex: Int,
    viewportHeightPx: () -> Int,
    keepsBottom: Boolean,
    wasAtBottom: Boolean,
): () -> Unit {
    val last by rememberUpdatedState(lastIndex)
    val anchored by rememberUpdatedState(keepsBottom)
    val atBottom by rememberUpdatedState(wasAtBottom)
    val readViewport by rememberUpdatedState(viewportHeightPx)
    val keep = remember(list) {
        { if (anchored && !list.isScrollInProgress && list.isAtBottom) list.requestScrollToItem(last, PAST_ITS_END) }
    }
    LaunchedEffect(list) {
        var prevViewport = 0
        var prevAtBottom = true
        snapshotFlow { readViewport() to atBottom }.collect { (vp, bottom) ->
            if (prevViewport > 0 && vp in 1..<prevViewport && prevAtBottom && !list.isScrollInProgress) {
                list.requestScrollToItem(last, PAST_ITS_END)
            } else {
                prevAtBottom = bottom
            }
            prevViewport = vp
        }
    }
    SideEffect(keep)
    return keep
}

/** Keyed height tracker for answer room: unmeasured rows between owner and last yield zero room, and the last row
 * remeasures only when a tracked row in that range changes height (never on scroll). */
internal class AnswerRoomTracker {
    private var ownerBubbleKey: String? = null
    private var ownerBubbleHeightPx: Int = 0
    private var activeOwnerKey: String? = null
    private var activeTrackedKeys: Set<String> = emptySet()
    private val rowHeights = HashMap<String, Int>()
    var version by mutableIntStateOf(0)
        private set
    var hasRoom: Boolean = false

    fun syncActive(ownerKey: String?, trackedKeys: List<String>) {
        activeOwnerKey = ownerKey
        activeTrackedKeys = if (trackedKeys.isEmpty()) emptySet() else trackedKeys.toHashSet()
    }

    fun recordOwnerBubbleHeight(key: String, height: Int) {
        if (ownerBubbleKey != key || ownerBubbleHeightPx != height) {
            ownerBubbleKey = key
            ownerBubbleHeightPx = height
            if (key == activeOwnerKey && activeTrackedKeys.isNotEmpty()) {
                Snapshot.withMutableSnapshot { version++ }
            }
        }
    }

    fun recordRowHeight(key: String, height: Int) {
        if (rowHeights[key] != height) {
            rowHeights[key] = height
            if (key in activeTrackedKeys) {
                Snapshot.withMutableSnapshot { version++ }
            }
        }
    }

    fun ownerBubbleHeight(ownerKey: String): Int? =
        if (ownerBubbleKey == ownerKey && ownerBubbleHeightPx > 0) ownerBubbleHeightPx else null

    /** Total measured height between the bottom of the owner bubble at [ownerKey] and the top of the last row.
     * Returns `null` if the owner bubble or any row in [trackedKeys] is unmeasured (no phantom room). */
    fun belowBubbleBeforeLast(ownerKey: String, trackedKeys: List<String>): Int? {
        val bubbleH = ownerBubbleHeight(ownerKey) ?: return null
        if (trackedKeys.isEmpty()) return 0
        var total = 0
        for (key in trackedKeys) {
            val h = rowHeights[key] ?: return null
            total += if (key == ownerKey) (h - bubbleH).coerceAtLeast(0) else h
        }
        return total
    }

    /** Shared modifier for both `ThreadScreen` and `PluginChatScreen`. Called inside each `LazyColumn` item's own
     * scope so only the trailing item observes [version] when rows sit between owner and last (never on scroll). */
    fun rowModifier(
        key: String,
        ownerKey: String?,
        lastKey: String?,
        trackedKeys: List<String>,
        viewportHeight: () -> Int,
        sentEndInset: () -> Int,
        bottomEdge: Int,
        gapAfter: Int = 0,
    ): Modifier = when {
        ownerKey == null || lastKey == null -> Modifier
        key == lastKey -> {
            val v = if (trackedKeys.isNotEmpty()) version else 0
            Modifier.layout { measurable, constraints ->
                @Suppress("UNUSED_EXPRESSION")
                v
                val placeable = measurable.measure(constraints)
                val vp = viewportHeight()
                val before = if (vp > 0) belowBubbleBeforeLast(ownerKey, trackedKeys) else null
                val finalHeight = if (before == null) {
                    hasRoom = false
                    placeable.height
                } else {
                    val bubbleH = ownerBubbleHeight(ownerKey) ?: 0
                    val belowInLast = if (trackedKeys.isEmpty()) (placeable.height - bubbleH).coerceAtLeast(0) else placeable.height
                    val h = ThreadAnswerRoom.itemHeight(
                        naturalItemHeight = placeable.height,
                        belowBubbleInLastItem = belowInLast,
                        belowBubbleBeforeLast = before,
                        viewportHeight = vp,
                        sentEndInset = sentEndInset(),
                        bottomEdge = bottomEdge,
                    )
                    hasRoom = h > placeable.height
                    h
                }
                layout(placeable.width, finalHeight.coerceIn(constraints.minHeight, constraints.maxHeight)) {
                    placeable.place(0, 0)
                }
            }
        }
        key in trackedKeys -> Modifier.reportHeight { h -> recordRowHeight(key, h + gapAfter) }
        else -> Modifier
    }
}

internal fun Modifier.reportHeight(onHeight: ((Int) -> Unit)?): Modifier =
    if (onHeight == null) this else layout { measurable, constraints ->
        val placeable = measurable.measure(constraints)
        onHeight(placeable.height)
        layout(placeable.width, placeable.height) { placeable.place(0, 0) }
    }

internal val SCROLL_SAVER = Saver<ThreadScrollState, List<String>>(
    save = { state ->
        when (state.mode) {
            ThreadScrollState.Mode.Bottom -> listOf("bottom")
            ThreadScrollState.Mode.Reading -> listOf("reading")
        }
    },
    restore = { kept ->
        ThreadScrollState(
            when (kept[0]) {
                "reading" -> ThreadScrollState.Mode.Reading
                else -> ThreadScrollState.Mode.Bottom
            },
        )
    },
)

internal val EDGE = 12.dp

/** With `EDGE`, what the 48 dp pill, 8 dp over the field, needs to stand clear of the last row. */
internal val UNREAD_PILL_ROOM = 52.dp
internal const val NEAR_PX = 120
internal const val ROWS_AHEAD = 8
/** Further than any row is tall: asked to start there, the list stops at its end. */
internal const val PAST_ITS_END = 1_000_000
