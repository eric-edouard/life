package com.ericedouard.life.thread

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.boundsInRoot
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipeDown
import androidx.compose.ui.test.swipeUp
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.ui.layout.onSizeChanged
import com.ericedouard.life.pluginchat.MessagesBody
import com.ericedouard.life.pluginchat.PluginChatMessage
import com.ericedouard.life.pluginchat.PluginChatModel
import com.ericedouard.life.ui.Design
import com.ericedouard.life.ui.DesignBasic
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** Real `LazyColumn` layout tests for `AnswerRoomTracker` and `AnswerRoomTracker.rowModifier`. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w412dp-h915dp-mdpi")
class AnswerRoomLayoutTest {
    @get:Rule val rule = createComposeRule()

    @Test fun a_ownerFarAboveOpenedAtBottomAddsNoRoom() {
        var lastRowHeight = -1
        rule.setContent {
            CompositionLocalProvider(LocalDensity provides Density(1f, 1f)) {
                val tracker = remember { AnswerRoomTracker() }
                val rows = remember { (0..19).map { "row-$it" } }
                val ownerKey = rows.first()
                val lastKey = rows.last()
                val trackedKeys = remember(rows) { rows.subList(0, rows.lastIndex) }
                tracker.syncActive(ownerKey, trackedKeys)
                val listState = rememberLazyListState(initialFirstVisibleItemIndex = 19, initialFirstVisibleItemScrollOffset = 1_000_000)
                LazyColumn(Modifier.width(360.dp).height(600.dp), state = listState) {
                    items(rows, key = { it }) { key ->
                        val mod = tracker.rowModifier(
                            key = key,
                            ownerKey = ownerKey,
                            lastKey = lastKey,
                            trackedKeys = trackedKeys,
                            viewportHeight = { 600 },
                            sentEndInset = { 68 },
                            bottomEdge = 0,
                        )
                        Box(
                            Modifier.fillMaxWidth()
                                .then(if (key == lastKey) Modifier.onGloballyPositioned { lastRowHeight = it.size.height } else Modifier)
                                .then(mod)
                                .height(100.dp),
                        )
                    }
                }
            }
        }
        rule.waitForIdle()
        assertEquals("unmeasured owner row far above must add zero phantom room", 100, lastRowHeight)
    }

    @Test fun b_queuedAskLastShrinksRoomToZeroAsRowAboveGrows() {
        var answerHeightPx by mutableIntStateOf(60)
        var queuedHeight = -1
        rule.setContent {
            CompositionLocalProvider(LocalDensity provides Density(1f, 1f)) {
                val tracker = remember { AnswerRoomTracker() }
                val ownerKey = "turn-1"
                val lastKey = "queued-1"
                val trackedKeys = remember { listOf(ownerKey) }
                tracker.syncActive(ownerKey, trackedKeys)
                val listState = rememberLazyListState(initialFirstVisibleItemIndex = 1, initialFirstVisibleItemScrollOffset = 1_000_000)
                LazyColumn(Modifier.width(360.dp).height(600.dp), state = listState) {
                    item(key = ownerKey) {
                        Column(
                            Modifier.fillMaxWidth()
                                .then(tracker.rowModifier(ownerKey, ownerKey, lastKey, trackedKeys, { 600 }, { 68 }, 0)),
                        ) {
                            Box(
                                Modifier.fillMaxWidth()
                                    .reportHeight { tracker.recordOwnerBubbleHeight(ownerKey, it) }
                                    .height(50.dp),
                            )
                            Box(Modifier.fillMaxWidth().height(answerHeightPx.dp))
                        }
                    }
                    item(key = lastKey) {
                        Box(
                            Modifier.fillMaxWidth()
                                .onGloballyPositioned { queuedHeight = it.size.height }
                                .then(tracker.rowModifier(lastKey, ownerKey, lastKey, trackedKeys, { 600 }, { 68 }, 0))
                                .height(100.dp),
                        )
                    }
                }
            }
        }
        rule.waitForIdle()
        // Remaining room = 600 - 68 - 60 (answer) - 100 (queued) = 372 -> queued height = 472.
        assertEquals(472, queuedHeight)

        // Streaming answer above grows past the remaining room: queued ask must remeasure and shrink to natural height.
        answerHeightPx = 500
        rule.waitForIdle()
        assertEquals("queued ask room must shrink to zero when row above fills screen", 100, queuedHeight)
    }

    @Test fun c_prependingOlderRowsKeepsRoomUnchanged() {
        var rows by mutableStateOf(listOf("turn-1", "card-1"))
        var lastHeight = -1
        rule.setContent {
            CompositionLocalProvider(LocalDensity provides Density(1f, 1f)) {
                val tracker = remember { AnswerRoomTracker() }
                val ownerKey = "turn-1"
                val lastKey = "card-1"
                val trackedKeys = remember(rows) { listOf(ownerKey) }
                tracker.syncActive(ownerKey, trackedKeys)
                val listState = rememberLazyListState(initialFirstVisibleItemIndex = rows.lastIndex, initialFirstVisibleItemScrollOffset = 1_000_000)
                LazyColumn(Modifier.width(360.dp).height(600.dp), state = listState) {
                    items(rows, key = { it }) { key ->
                        val mod = tracker.rowModifier(key, ownerKey, lastKey, trackedKeys, { 600 }, { 68 }, 0)
                        if (key == ownerKey) {
                            Column(Modifier.fillMaxWidth().then(mod)) {
                                Box(Modifier.fillMaxWidth().reportHeight { tracker.recordOwnerBubbleHeight(ownerKey, it) }.height(50.dp))
                                Box(Modifier.fillMaxWidth().height(40.dp))
                            }
                        } else {
                            Box(
                                Modifier.fillMaxWidth()
                                    .then(if (key == lastKey) Modifier.onGloballyPositioned { lastHeight = it.size.height } else Modifier)
                                    .then(mod)
                                    .height(90.dp),
                            )
                        }
                    }
                }
            }
        }
        rule.waitForIdle()
        val before = lastHeight
        assertEquals(492, before)

        // Prepend older rows: stable keys keep the measured room unchanged.
        rows = listOf("old-1", "old-2", "old-3", "old-4", "old-5", "turn-1", "card-1")
        rule.waitForIdle()
        assertEquals("prepending older rows must not shift tracked keys or change room", before, lastHeight)
    }

    @Test fun d_shortExchangeWithCardAfterOpenedAtBottomPlacesBubbleEndAtInset() {
        var bubbleBottomInRoot = -1f
        rule.setContent {
            CompositionLocalProvider(LocalDensity provides Density(1f, 1f)) {
                val tracker = remember { AnswerRoomTracker() }
                val ownerKey = "turn-1"
                val lastKey = "card-1"
                val trackedKeys = remember { listOf(ownerKey) }
                tracker.syncActive(ownerKey, trackedKeys)
                val listState = rememberLazyListState(initialFirstVisibleItemIndex = 2, initialFirstVisibleItemScrollOffset = 1_000_000)
                SideEffect {
                    if (!listState.isScrollInProgress) listState.requestScrollToItem(2, 1_000_000)
                }
                LazyColumn(Modifier.width(360.dp).height(600.dp), state = listState) {
                    item(key = "old-0") { Box(Modifier.fillMaxWidth().height(200.dp)) }
                    item(key = ownerKey) {
                        Column(
                            Modifier.fillMaxWidth()
                                .then(tracker.rowModifier(ownerKey, ownerKey, lastKey, trackedKeys, { 600 }, { 68 }, 0)),
                        ) {
                            Box(
                                Modifier.fillMaxWidth()
                                    .reportHeight { tracker.recordOwnerBubbleHeight(ownerKey, it) }
                                    .onGloballyPositioned { bubbleBottomInRoot = it.boundsInRoot().bottom }
                                    .height(50.dp),
                            )
                            Box(Modifier.fillMaxWidth().height(40.dp))
                        }
                    }
                    item(key = lastKey) {
                        val mod = tracker.rowModifier(lastKey, ownerKey, lastKey, trackedKeys, { 600 }, { 68 }, 0)
                        SideEffect {
                            if (!listState.isScrollInProgress) listState.requestScrollToItem(2, 1_000_000)
                        }
                        Box(
                            Modifier.fillMaxWidth()
                                .then(mod)
                                .height(90.dp),
                        )
                    }
                }
            }
        }
        rule.waitForIdle()
        assertEquals("owner bubble end must rest at sentEndInset when opened at bottom with trailing card", 68f, bubbleBottomInRoot, 1f)
    }

    @Test fun e_shrinkingViewportWithMediumSettledAnswerKeepsLastLineVisible() {
        var viewportHeightPx by mutableIntStateOf(700)
        var bubbleBottom = -1f
        var lastLineBottom = -1f
        rule.setContent {
            CompositionLocalProvider(LocalDensity provides Density(1f, 1f)) {
                val tracker = remember { AnswerRoomTracker() }
                val ownerKey = "turn-1"
                val trackedKeys = emptyList<String>()
                tracker.syncActive(ownerKey, trackedKeys)
                val listState = rememberLazyListState(initialFirstVisibleItemIndex = 1, initialFirstVisibleItemScrollOffset = 1_000_000)
                // Settled answer returns to Mode.Bottom so viewport shrink (keyboard) anchors to the bottom.
                SideEffect {
                    if (!listState.isScrollInProgress) listState.requestScrollToItem(1, 1_000_000)
                }
                LazyColumn(Modifier.width(360.dp).height(viewportHeightPx.dp), state = listState) {
                    item(key = "old-0") { Box(Modifier.fillMaxWidth().height(200.dp)) }
                    item(key = ownerKey) {
                        Column(
                            Modifier.fillMaxWidth()
                                .then(tracker.rowModifier(ownerKey, ownerKey, ownerKey, trackedKeys, { viewportHeightPx }, { 68 }, 0)),
                        ) {
                            Box(
                                Modifier.fillMaxWidth()
                                    .reportHeight { tracker.recordOwnerBubbleHeight(ownerKey, it) }
                                    .onGloballyPositioned { bubbleBottom = it.boundsInRoot().bottom }
                                    .height(50.dp),
                            )
                            Box(Modifier.fillMaxWidth().height(340.dp))
                            Box(
                                Modifier.fillMaxWidth()
                                    .onGloballyPositioned { lastLineBottom = it.boundsInRoot().bottom }
                                    .height(20.dp),
                            )
                        }
                    }
                }
            }
        }
        rule.waitForIdle()
        assertEquals("before keyboard, bubble end rests at inset", 68f, bubbleBottom, 1f)

        // Keyboard shrinks viewport from 700 to 360: medium answer (360 below bubble) exceeds remaining space,
        // so room shrinks to 0 and the last line stays visible at the bottom of the shrunk viewport.
        viewportHeightPx = 360
        rule.waitForIdle()
        assertTrue("last line ($lastLineBottom) must stay visible above shrunk viewport (360)", lastLineBottom <= 360.5f && lastLineBottom > 0f)
    }

    @Test fun f_pluginChatShortOpenAndSendPlaceBubbleEndAtInset() {
        val prior = (1..8).flatMap { i ->
            listOf(
                PluginChatMessage(id = "o-$i", by = "owner", text = "Earlier ask $i"),
                PluginChatMessage(id = "m-$i", by = "model", text = "Earlier reply $i with enough text to fill history."),
            )
        }
        var messages by mutableStateOf(
            prior + listOf(
                PluginChatMessage(id = "o-last", by = "owner", text = "Short question?"),
                PluginChatMessage(id = "m-last", by = "model", text = "Short reply."),
            ),
        )
        var pending by mutableStateOf<PluginChatModel.PendingSend?>(null)
        var replying by mutableStateOf(false)
        val expectedReplyTop = ThreadAnswerRoom.SENT_END_INSET_DP + Design.builtIn[DesignBasic.SpeakerGap]
        rule.setContent {
            CompositionLocalProvider(LocalDensity provides Density(1f, 1f)) {
                Box(Modifier.width(360.dp).height(600.dp)) {
                    MessagesBody(
                        messages = messages,
                        pendingSend = pending,
                        isReplying = replying,
                        streamingReply = "",
                        canRetry = true,
                        padding = PaddingValues(0.dp),
                        onTryAgain = {},
                    )
                }
            }
        }
        rule.waitForIdle()
        val openReplyTop = rule.onNodeWithText("Short reply.").fetchSemanticsNode().boundsInRoot.top
        assertEquals("short plugin chat open must place owner bubble end at inset", expectedReplyTop, openReplyTop, 2f)

        // Sending a new ask must also scroll the newly sent bubble's end to the inset once room arrives.
        pending = PluginChatModel.PendingSend(id = "p-1", text = "Brand new ask?")
        replying = true
        rule.waitForIdle()
        val thinkingTop = rule.onNodeWithText("Thinking…").fetchSemanticsNode().boundsInRoot.top
        assertEquals("plugin chat send must place new owner bubble end at inset", expectedReplyTop, thinkingTop, 2f)
    }

    @Test fun g_pluginChatKeyboardShrinkKeepsMediumSettledAnswerVisible() {
        val prior = (1..8).flatMap { i ->
            listOf(
                PluginChatMessage(id = "o-$i", by = "owner", text = "Earlier ask $i"),
                PluginChatMessage(id = "m-$i", by = "model", text = "Earlier reply $i with enough text to fill history."),
            )
        }
        val medium = (1..10).joinToString("\n\n") { "Errand step $it with enough words to fill a full line." } +
            "\n\nFinal errand line before four."
        val messages = prior + listOf(
            PluginChatMessage(id = "o-med", by = "owner", text = "List the errands?"),
            PluginChatMessage(id = "m-med", by = "model", text = medium),
        )
        var viewportHeightDp by mutableIntStateOf(700)
        rule.setContent {
            CompositionLocalProvider(LocalDensity provides Density(1f, 1f)) {
                Box(Modifier.width(360.dp).height(viewportHeightDp.dp)) {
                    MessagesBody(
                        messages = messages,
                        pendingSend = null,
                        isReplying = false,
                        streamingReply = "",
                        canRetry = true,
                        padding = PaddingValues(0.dp),
                        onTryAgain = {},
                    )
                }
            }
        }
        rule.waitForIdle()

        // Keyboard shrinks viewport from 700 to 360: settled medium answer's last line must stay visible above composer.
        viewportHeightDp = 360
        rule.waitForIdle()
        val lastLineBottom = rule.onNodeWithText("Final errand line before four.", substring = true).fetchSemanticsNode().boundsInRoot.bottom
        assertTrue("plugin chat medium answer bottom ($lastLineBottom) must stay visible above 360", lastLineBottom <= 360.5f && lastLineBottom > 0f)
    }

    @Test fun h_pluginChatOpenedIdleThenReplyDragUpAndBackDoesNotAutoFollow() {
        val prior = (1..8).flatMap { i ->
            listOf(
                PluginChatMessage(id = "o-$i", by = "owner", text = "Earlier ask $i"),
                PluginChatMessage(id = "m-$i", by = "model", text = "Earlier reply $i with enough text to fill history."),
            )
        }
        var pending by mutableStateOf<PluginChatModel.PendingSend?>(null)
        var replying by mutableStateOf(false)
        var streaming by mutableStateOf("")
        rule.setContent {
            CompositionLocalProvider(LocalDensity provides Density(1f, 1f)) {
                Box(Modifier.width(360.dp).height(600.dp)) {
                    MessagesBody(
                        messages = prior,
                        pendingSend = pending,
                        isReplying = replying,
                        streamingReply = streaming,
                        canRetry = true,
                        padding = PaddingValues(0.dp),
                        onTryAgain = {},
                    )
                }
            }
        }
        // 1. Opened idle (isReplying = false).
        rule.waitForIdle()

        // 2. Start a reply while open.
        pending = PluginChatModel.PendingSend(id = "p-stream", text = "Stream a long plan")
        replying = true
        streaming = "Start of the streamed reply."
        rule.waitForIdle()
        val startTopBeforeDrag = rule.onNodeWithText("Start of the streamed reply.").fetchSemanticsNode().boundsInRoot.top

        // 3. User drags up and back to the bottom while it is still streaming inside the room.
        rule.onRoot().performTouchInput { swipeDown() }
        rule.waitForIdle()
        rule.onRoot().performTouchInput { swipeUp() }
        rule.waitForIdle()

        // 4. Stream past the fold: view must NOT auto-follow to the end.
        streaming = "Start of the streamed reply.\n\n" +
            (1..28).joinToString("\n\n") { "Paragraph $it of the long streamed reply that grows well past the viewport fold." }
        rule.waitForIdle()
        val startTopAfterStream = rule.onNodeWithText("Start of the streamed reply.", substring = true).fetchSemanticsNode().boundsInRoot.top
        assertEquals(
            "dragging up and back while streaming must keep reading position and never auto-follow",
            startTopBeforeDrag,
            startTopAfterStream,
            2f,
        )
    }

    @Test fun i_shortExchangeWithCardKeepsGapAfterWidthAndFontScaleChange() {
        var widthDp by mutableIntStateOf(360)
        var fontScale by mutableFloatStateOf(1f)
        var bubbleBottomInRoot = -1f
        rule.setContent {
            CompositionLocalProvider(LocalDensity provides Density(1f, fontScale)) {
                var widthEpoch by remember { mutableIntStateOf(0) }
                val lastWidth = remember { intArrayOf(0) }
                val tracker = remember(widthEpoch, fontScale) { AnswerRoomTracker() }
                val ownerKey = "turn-1"
                val lastKey = "card-1"
                val trackedKeys = remember { listOf(ownerKey) }
                tracker.syncActive(ownerKey, trackedKeys)
                val listState = rememberLazyListState(initialFirstVisibleItemIndex = 2, initialFirstVisibleItemScrollOffset = 1_000_000)
                val sentEndInsetPx = (ThreadAnswerRoom.SENT_END_INSET_DP * fontScale.coerceAtLeast(1f)).toInt()
                SideEffect {
                    if (!listState.isScrollInProgress) listState.requestScrollToItem(2, 1_000_000)
                }
                Box(
                    Modifier.width(widthDp.dp).height(600.dp).onSizeChanged {
                        if (it.width > 0) {
                            if (lastWidth[0] != 0 && lastWidth[0] != it.width) widthEpoch++
                            lastWidth[0] = it.width
                        }
                    },
                ) {
                    LazyColumn(Modifier.width(widthDp.dp).height(600.dp), state = listState) {
                        item(key = "old-0") { Box(Modifier.fillMaxWidth().height(200.dp)) }
                        item(key = ownerKey) {
                            Column(
                                Modifier.fillMaxWidth()
                                    .then(tracker.rowModifier(ownerKey, ownerKey, lastKey, trackedKeys, { 600 }, { sentEndInsetPx }, 0)),
                            ) {
                                Box(
                                    Modifier.fillMaxWidth()
                                        .reportHeight { tracker.recordOwnerBubbleHeight(ownerKey, it) }
                                        .onGloballyPositioned { bubbleBottomInRoot = it.boundsInRoot().bottom }
                                        .height(50.dp),
                                )
                                Box(Modifier.fillMaxWidth().height(40.dp))
                            }
                        }
                        item(key = lastKey) {
                            val mod = tracker.rowModifier(lastKey, ownerKey, lastKey, trackedKeys, { 600 }, { sentEndInsetPx }, 0)
                            SideEffect {
                                if (!listState.isScrollInProgress) listState.requestScrollToItem(2, 1_000_000)
                            }
                            Box(Modifier.fillMaxWidth().then(mod).height(90.dp))
                        }
                    }
                }
            }
        }
        rule.waitForIdle()
        assertEquals("initial gap places bubble end at inset", 68f, bubbleBottomInRoot, 1f)

        // Width change (e.g. rotation / split-screen): gap must survive with fresh measurements.
        widthDp = 420
        rule.waitForIdle()
        assertEquals("gap must survive width change", 68f, bubbleBottomInRoot, 1f)

        // Font scale change: gap must survive and scale with fontScale (68 * 1.25 = 85).
        fontScale = 1.25f
        rule.waitForIdle()
        assertEquals("gap must survive font scale change", 85f, bubbleBottomInRoot, 1f)
    }
}
