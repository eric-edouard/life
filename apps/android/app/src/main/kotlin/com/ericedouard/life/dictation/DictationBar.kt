package com.ericedouard.life.dictation

import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.SizeTransform
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalAccessibilityManager
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import com.ericedouard.life.R
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Motion
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.ShimmerText
import com.ericedouard.life.ui.heading
import com.ericedouard.life.ui.isReducedMotion
import com.ericedouard.life.ui.small
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.map

/** How a dictation of the thread's ended while he was elsewhere, for [DictationBar] to say. */
internal data class DictationEnding(val words: String, val isProblem: Boolean = false, val opens: Boolean = true) {
    companion object {
        val Kept = DictationEnding("In Life’s chat")
        val Sent = DictationEnding("Sent to Life", opens = false)
        val NotSent = DictationEnding("Not sent, it’s in Life’s chat", isProblem = true)

        fun failed(problem: Dictation.Problem) = DictationEnding(problem.line.substringBefore('\n'), isProblem = true)
    }
}

/** What the page in front keeps at its foot (its field, the keyboard), for the bar to stand over. */
@Stable
internal class FootRoom {
    private val rooms = mutableStateMapOf<Any, Dp>()

    /** Two pages side by side, or one giving way to the other: clear of both. */
    val room: Dp get() = rooms.values.maxOrNull() ?: 0.dp

    fun says(page: Any, room: Dp) { rooms[page] = room }

    fun left(page: Any) { rooms.remove(page) }
}

internal val LocalFootRoom = staticCompositionLocalOf<FootRoom?> { null }

/** A page's own word to [FootRoom], while it is on screen. */
@Composable
internal fun SaysFootRoom(room: Dp) {
    val foot = LocalFootRoom.current ?: return
    val page = remember { Any() }
    LaunchedEffect(foot, room) { foot.says(page, room) }
    DisposableEffect(foot) { onDispose { foot.left(page) } }
}

/** What the bar takes over a page's foot: the page's own pill there stands over it. */
internal val DICTATION_BAR_ROOM = 64.dp

/** Whether it has something to say: it records, its words are written, or where they went. */
@Composable
internal fun isDictationBarShown(dictation: Dictation, ending: DictationEnding?, isAway: Boolean): Boolean {
    val state by dictation.state.collectAsState()
    return isAway && (ending != null || isThreadRunning(dictation, state.phase))
}

private fun isThreadRunning(dictation: Dictation, phase: Dictation.Phase) =
    phase != Dictation.Phase.Rest && dictation.recoveryTarget == "thread"

/**
 * A dictation said to Life, while he uses the rest of the app (iOS `DictationBar`): that it still hears him, its time
 * and his last words, Stop, Send, and the way back; then, a moment, where his words went. It floats over the foot of
 * the page in front and moves nothing there; with the thread itself on top its field says all of it (the owner's pick,
 * 1 Jan 2027).
 */
@Composable
internal fun DictationBar(
    dictation: Dictation,
    ending: DictationEnding?,
    isAway: Boolean,
    onEnding: (DictationEnding?) -> Unit,
    open: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val state by dictation.state.collectAsState()
    val isRunning = isThreadRunning(dictation, state.phase)
    val reducedMotion = isReducedMotion
    LaunchedEffect(dictation, isAway) {
        if (!isAway) return@LaunchedEffect onEnding(null)
        // One he already saw in its field is not news; unsure words landed, and the bar says where.
        dictation.state.map { it.problem }.distinctUntilChanged().drop(1).collect { problem ->
            if (problem != null && problem != Dictation.Problem.Unsure && dictation.recoveryTarget == "thread") {
                onEnding(DictationEnding.failed(problem))
            }
        }
    }
    val accessibility = LocalAccessibilityManager.current
    LaunchedEffect(ending) {
        if (ending == null) return@LaunchedEffect
        val millis = if (ending.isProblem) 8_000L else 4_000L
        delay(accessibility?.calculateRecommendedTimeoutMillis(millis, containsText = true, containsControls = ending.opens) ?: millis)
        onEnding(null)
    }

    val travel = with(LocalDensity.current) { 16.dp.roundToPx() }
    val lift by animateDpAsState(
        (LocalFootRoom.current?.room ?: 0.dp) + 4.dp, Motion.finiteSpec(Motion.toastSpec(), reducedMotion), label = "dictation bar",
    )
    // What it said last, for as long as it takes to leave.
    val now = if (isRunning) null else ending
    var last by remember { mutableStateOf<DictationEnding?>(null) }
    val isShown = isAway && (isRunning || ending != null)
    LaunchedEffect(isShown, now) { if (isShown) last = now }
    AnimatedVisibility(
        visible = isShown,
        modifier = modifier.padding(bottom = lift).padding(horizontal = 16.dp),
        enter = if (reducedMotion) fadeIn(Motion.Standard)
        else slideInVertically(Motion.toastSpec<IntOffset>()) { travel } + fadeIn(Motion.Toast),
        exit = if (reducedMotion) fadeOut(Motion.Standard)
        else slideOutVertically(Motion.toastSpec<IntOffset>()) { travel } + fadeOut(Motion.Toast),
    ) {
        Box(Modifier.widthIn(max = 400.dp).clip(CircleShape).background(Brand.current.card)) {
            AnimatedContent(
                if (isShown) now else last,
                transitionSpec = {
                    (fadeIn(Motion.Standard) togetherWith fadeOut(Motion.Standard))
                        .using(SizeTransform { _, _ -> Motion.finiteSpec(Motion.toastSpec<IntSize>(), reducedMotion) })
                },
                contentAlignment = Alignment.Center,
                label = "dictation bar",
            ) { said -> if (said == null) Running(dictation, state, open) else Ended(said, open) }
        }
    }
}

@Composable
private fun Running(dictation: Dictation, state: Dictation.Snapshot, open: () -> Unit) {
    val brand = Brand.current
    val haptics = LocalHapticFeedback.current
    val isWriting = state.phase == Dictation.Phase.Writing
    val isListening = state.phase == Dictation.Phase.Listening || state.phase == Dictation.Phase.Starting
    Row(
        Modifier.fillMaxWidth().heightIn(min = 56.dp).padding(end = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Row(
            Modifier.weight(1f).heightIn(min = 56.dp)
                .clickable(onClickLabel = "Open Life’s chat", role = Role.Button, onClick = open)
                .semantics(mergeDescendants = true) {
                    contentDescription = "Dictating to Life"
                    stateDescription = state.heardSoFar.orEmpty()
                }
                .padding(start = 18.dp, end = 8.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            DictationLevels(state.levels, 8, Modifier.width(40.dp).alpha(if (isWriting) 0.35f else 1f))
            when {
                state.isSending -> BasicText("Sending…", style = small(brand.muted), maxLines = 1)
                isWriting -> ShimmerText("Writing…", style = small(brand.muted))
                else -> {
                    BasicText(dictationClock(dictation), style = small(brand.muted), maxLines = 1)
                    // Its end is what he said last.
                    BasicText(
                        state.heardSoFar ?: "Listening", Modifier.weight(1f), style = small(brand.muted),
                        maxLines = 1, overflow = TextOverflow.StartEllipsis,
                    )
                }
            }
        }
        // Sent: Send alone says so. Its room stays.
        Key(
            "Stop dictation", isOn = isListening,
            if (state.isSending) Modifier.alpha(0f).clearAndSetSemantics { /* gone for TalkBack too */ } else Modifier,
            background = brand.tint, isBusy = isWriting, ink = brand.ink, icon = R.drawable.ic_stop,
        ) {
            haptics.performHapticFeedback(HapticFeedbackType.Confirm)
            dictation.stop()
        }
        Key(
            "Send", isOn = isListening, background = if (isListening || state.isSending) brand.ink else brand.tint, isBusy = state.isSending,
            ink = if (isListening || state.isSending) brand.page else brand.muted, icon = R.drawable.ic_send,
        ) {
            haptics.performHapticFeedback(HapticFeedbackType.Confirm)
            dictation.send()
        }
    }
}

@Composable
private fun Key(
    says: String, isOn: Boolean, modifier: Modifier = Modifier, background: Color,
    isBusy: Boolean, ink: Color, icon: Int, onClick: () -> Unit,
) {
    Box(
        modifier.size(48.dp).clip(CircleShape)
            .clickable(enabled = isOn, role = Role.Button, onClick = onClick).semantics { contentDescription = says },
        contentAlignment = Alignment.Center,
    ) {
        Box(Modifier.size(40.dp).clip(CircleShape).background(background), contentAlignment = Alignment.Center) {
            if (isBusy) CircularProgressIndicator(Modifier.size(20.dp), color = ink, strokeWidth = 2.dp)
            else Icon(painterResource(icon), contentDescription = null, tint = ink)
        }
    }
}

@Composable
private fun Ended(ending: DictationEnding, open: () -> Unit) {
    val brand = Brand.current
    Row(
        Modifier.heightIn(min = 56.dp).padding(start = 18.dp, end = if (ending.opens) 8.dp else 18.dp)
            .semantics { liveRegion = LiveRegionMode.Polite },
        horizontalArrangement = Arrangement.spacedBy(10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        // A problem wears the toasts' dot.
        if (ending.isProblem) Box(Modifier.size(8.dp).background(brand.flag, CircleShape))
        else Icon(painterResource(R.drawable.ic_tick), contentDescription = null, Modifier.size(18.dp), tint = brand.ok)
        BasicText(ending.words, Modifier.weight(1f, fill = false).padding(vertical = 8.dp), style = heading(brand.ink))
        if (ending.opens) Pill("Open", primary = false, onClick = open)
    }
}
