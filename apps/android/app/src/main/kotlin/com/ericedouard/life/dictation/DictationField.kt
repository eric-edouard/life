package com.ericedouard.life.dictation

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.SystemClock
import android.provider.Settings
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.disabled
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import androidx.lifecycle.compose.LifecycleResumeEffect
import com.ericedouard.life.R
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.QuietNote
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.small
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/**
 * Reusable microphone button for Ask Life's composer (A067, `#5208`, `#5340`).
 * - Asks `RECORD_AUDIO` ONLY on the first mic tap (zero settings/consent page).
 * - Uses [DictationPress]: tap starts/stops, hold talks while down and stops on release, system cancel drops/stops.
 * - Zero slide-to-send (`#5340`).
 */
@Composable
fun DictationMicKey(
    dictation: Dictation,
    modifier: Modifier = Modifier,
) {
    val context = LocalContext.current
    val haptics = LocalHapticFeedback.current
    val scope = rememberCoroutineScope()
    val state by dictation.state.collectAsState()
    val press = remember(dictation) { DictationPress() }

    val askPermission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { _ ->
        dictation.start() // Records Problem.Refused cleanly when denied.
    }

    fun apply(act: DictationPress.Act?) {
        when (act) {
            DictationPress.Act.Start -> {
                val granted = ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) ==
                    PackageManager.PERMISSION_GRANTED
                if (!granted) {
                    askPermission.launch(Manifest.permission.RECORD_AUDIO)
                } else {
                    haptics.performHapticFeedback(HapticFeedbackType.Confirm)
                    dictation.start()
                }
            }
            DictationPress.Act.Stop -> {
                haptics.performHapticFeedback(HapticFeedbackType.Confirm)
                dictation.stop()
            }
            DictationPress.Act.Cancel -> dictation.abortInterruptedStart()
            null -> Unit
        }
    }

    val isActive = state.phase == Dictation.Phase.Starting || state.phase == Dictation.Phase.Listening
    val isWriting = state.phase == Dictation.Phase.Writing
    val micSemantics = dictationMicSemantics(state.phase)
    val brand = Brand.current
    val containerColor = when {
        isWriting -> brand.card.copy(alpha = 0.38f)
        isActive -> brand.ink
        else -> brand.card
    }
    val contentColor = when {
        isWriting -> brand.muted.copy(alpha = 0.38f)
        isActive -> brand.page
        else -> brand.ink
    }
    // Single touch owner (`pointerInput`): `FilledIconButton`'s inner `clickable` runs before outer `pointerInput` on
    // `Main` pass, which fired `onClick` on release of a short tap and stopped the dictation started on down.
    Box(
        contentAlignment = Alignment.Center,
        modifier = modifier
            .padding(vertical = 2.dp)
            .size(48.dp)
            .semantics {
                role = Role.Button
                contentDescription = micSemantics.contentDescription
                if (micSemantics.isDisabled) {
                    disabled()
                } else {
                    onClick {
                        apply(if (isActive) DictationPress.Act.Stop else DictationPress.Act.Start)
                        true
                    }
                }
            }
            .then(
                if (isWriting) Modifier else Modifier.pointerInput(dictation) {
                    awaitEachGesture {
                        val down = awaitFirstDown(requireUnconsumed = false)
                        down.consume()
                        val at = SystemClock.elapsedRealtime() / 1000.0
                        val running = dictation.state.value.phase.let {
                            it == Dictation.Phase.Starting || it == Dictation.Phase.Listening
                        }
                        apply(press.press(at, isRunning = running))
                        val holdJob = scope.launch {
                            delay((DictationPress.HOLD_AFTER_SECONDS * 1000).toLong())
                            press.held(at)
                        }
                        try {
                            while (true) {
                                val event = awaitPointerEvent()
                                val pointer = event.changes.firstOrNull { it.id == down.id }
                                if (pointer == null || !pointer.pressed) {
                                    pointer?.consume()
                                    holdJob.cancel()
                                    apply(press.release(SystemClock.elapsedRealtime() / 1000.0))
                                    break
                                }
                                if (pointer.isConsumed) {
                                    holdJob.cancel()
                                    apply(press.takenAway())
                                    break
                                }
                            }
                        } catch (_: Throwable) {
                            holdJob.cancel()
                            apply(press.takenAway())
                        }
                    }
                },
            ),
    ) {
        Box(
            contentAlignment = Alignment.Center,
            modifier = Modifier
                .size(40.dp)
                .clip(CircleShape)
                .background(containerColor),
        ) {
            Icon(
                painterResource(if (isActive) R.drawable.ic_stop else R.drawable.ic_mic),
                contentDescription = null,
                tint = contentColor,
            )
        }
    }
}

/** Listening meter, elapsed timer, Cancel, and problem/retry strip above the composer field (A068, A073). */
@Composable
fun DictationStatusBar(
    dictation: Dictation,
    modifier: Modifier = Modifier,
) {
    val context = LocalContext.current
    val haptics = LocalHapticFeedback.current
    val state by dictation.state.collectAsState()
    val brand = Brand.current

    LifecycleResumeEffect(dictation) {
        dictation.recheckPermission()
        onPauseOrDispose { }
    }
    LaunchedEffect(state.problem) {
        if (state.problem != null) haptics.performHapticFeedback(HapticFeedbackType.Reject)
    }

    when {
        state.phase == Dictation.Phase.Listening || state.phase == Dictation.Phase.Starting -> {
            Row(
                modifier.fillMaxWidth().padding(start = 16.dp, end = 8.dp, top = 8.dp, bottom = 2.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                DictationLevels(state.levels, 16, Modifier.weight(1f))
                BasicText(dictationClock(dictation), style = small(brand.muted))
                Pill("Cancel", primary = false) { dictation.cancel() }
            }
        }
        state.phase == Dictation.Phase.Writing -> {
            Row(modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 6.dp)) {
                QuietNote("Writing…")
            }
        }
        state.problem != null -> {
            val problem = state.problem!!
            val setup = LocalSpeechSetup.current
            val isSetupLeft = setup?.isLeft
            var isSettingUp by remember { mutableStateOf(false) }
            if (setup != null && problem is Dictation.Problem.HostOff) {
                setup.KeepRead()
                if (isSettingUp) setup.Sheet { isSettingUp = false }
            }
            Column(
                modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    problem.shownLine(isSetupLeft).split("\n").forEachIndexed { index, line ->
                        BasicText(line, style = small(if (index == 0) brand.ink else brand.muted))
                    }
                }
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    if (problem.offersSetup(isSetupLeft)) Pill("Set up", primary = false) { isSettingUp = true }
                    else problem.fixLabel?.let { label ->
                        Pill(label, primary = false) {
                            dictation.fix {
                                context.startActivity(
                                    Intent(
                                        Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                                        Uri.parse("package:${context.packageName}"),
                                    ),
                                )
                            }
                        }
                    }
                    if (problem.hasSavedAudio) {
                        Pill("Discard", primary = false) { dictation.cancel() }
                    }
                }
            }
        }
    }
}

/** What his computer hears while he speaks, after the words the field already holds, until the final ones are in it. */
internal val Dictation.Snapshot.liveWords: String?
    get() = heardSoFar?.takeIf { phase == Dictation.Phase.Listening || phase == Dictation.Phase.Writing }

/** [Dictation.Snapshot.liveWords] where the field's own words stand, its newest line in sight. */
@Composable
internal fun LiveWords(draft: String, heard: String, maxLines: Int, modifier: Modifier = Modifier) {
    val style = body(Brand.current.ink)
    val scroll = rememberScrollState()
    LaunchedEffect(scroll.maxValue) { scroll.scrollTo(scroll.maxValue) }
    val combined = when {
        draft.isBlank() -> heard
        draft.last().isWhitespace() -> "$draft$heard"
        else -> "$draft $heard"
    }
    val inset = 2.dp
    val height = with(LocalDensity.current) { style.lineHeight.toDp() * maxLines } + inset * 2
    Box(modifier.fillMaxWidth().heightIn(max = height).clipToBounds().verticalScroll(scroll)) {
        BasicText(combined, modifier = Modifier.padding(vertical = inset), style = style)
    }
}

/** His voice's last [count] levels. */
@Composable
internal fun DictationLevels(levels: List<Double>, count: Int, modifier: Modifier = Modifier) {
    val ink = Brand.current.ink
    Row(modifier, Arrangement.spacedBy(2.dp), Alignment.CenterVertically) {
        for (level in levels.takeLast(count).ifEmpty { List(8) { 0.08 } }) {
            Box(Modifier.width(3.dp).height((4 + level * 18).dp).clip(CircleShape).background(ink))
        }
    }
}

/** How long he has spoken, wherever he sees it from. */
@Composable
internal fun dictationClock(dictation: Dictation): String {
    val started = dictation.runStartedMs
    var seconds by remember(started) { mutableLongStateOf((dictation.currentTimeMs() - started) / 1000L) }
    LaunchedEffect(started) {
        while (true) {
            seconds = (dictation.currentTimeMs() - started) / 1000L
            delay(500L)
        }
    }
    return "%d:%02d".format(seconds / 60, seconds % 60)
}

/** Accessibility label and disabled state for [DictationMicKey]: disabled while writing so TalkBack announces it. */
internal data class DictationMicSemantics(
    val contentDescription: String,
    val isDisabled: Boolean,
)

internal fun dictationMicSemantics(phase: Dictation.Phase): DictationMicSemantics = DictationMicSemantics(
    contentDescription = if (phase == Dictation.Phase.Starting || phase == Dictation.Phase.Listening) {
        "Stop dictation"
    } else {
        "Dictate"
    },
    isDisabled = phase == Dictation.Phase.Writing,
)

/** Focus-driven dictation binding for a single text field. Attach [modifier] to the field's input. */
internal data class FieldDictation(
    val isOwnerActive: Boolean,
    val modifier: Modifier,
    /** What his computer hears for this field while he speaks, for [LiveWords]. */
    val liveWords: String? = null,
)

/**
 * Binds a field's lifecycle to the shared [DictationHost] using a [ComposerOwner.Naming] entry on the focus stack.
 * Claims dictation ownership only when the field actually gains focus (`onFocusChanged`), never unconditionally on
 * composition, so multi-field screens don't steal ownership from the first field.
 */
@Composable
internal fun bindFieldDictation(
    dictationHost: DictationHost?,
    dictationTarget: String?,
    isActive: Boolean = true,
    onLanded: (Dictation, Dictation.Landed, String) -> Unit,
): FieldDictation {
    if (dictationHost == null || dictationTarget == null) {
        return FieldDictation(isOwnerActive = false, modifier = Modifier)
    }
    val fieldOwner = remember(dictationTarget) { ComposerOwner.Naming(dictationTarget) }
    val activeOwner by dictationHost.ownerFlow.collectAsState()
    val isOwnerActive = isActive && activeOwner == fieldOwner
    val dictationState by dictationHost.dictation.state.collectAsState()
    val currentOnLanded by rememberUpdatedState(onLanded)
    var isFocused by remember(fieldOwner) { mutableStateOf(false) }

    LaunchedEffect(fieldOwner, dictationTarget, isActive, isFocused) {
        if (isActive && isFocused) {
            dictationHost.focus(fieldOwner, recoveryTarget = dictationTarget, destination = dictationTarget)
        } else if (!isActive && dictationHost.owner == fieldOwner) {
            dictationHost.leave(fieldOwner)
        }
    }
    DisposableEffect(fieldOwner) {
        onDispose { dictationHost.leave(fieldOwner) }
    }
    LaunchedEffect(dictationState.landed?.id) {
        val landed = dictationState.landed ?: return@LaunchedEffect
        if (dictationHost.owner != fieldOwner) return@LaunchedEffect
        currentOnLanded(dictationHost.dictation, landed, dictationTarget)
    }
    val focusModifier = Modifier.onFocusChanged { state ->
        isFocused = state.isFocused
        if (state.isFocused && isActive) {
            dictationHost.focus(fieldOwner, recoveryTarget = dictationTarget, destination = dictationTarget)
        }
    }
    return FieldDictation(isOwnerActive, focusModifier, dictationState.liveWords.takeIf { isOwnerActive })
}

/** Inserts newly landed words at the draft's caret, confirms recovery deletion, and triggers auto-send only when allowed.
 * `onInserted` hears where they stand, unless they are sent at once. */
internal fun consumeDictationLanded(
    dictation: Dictation,
    landed: Dictation.Landed,
    draft: TextFieldState,
    expectedTarget: String? = null,
    onInserted: (TextRange) -> Unit = {},
    onAutoSend: () -> Unit = {},
): Boolean {
    if (expectedTarget != null && (landed.recoveryTarget ?: dictation.recoveryTarget) != expectedTarget) return false
    if (!dictation.claimLanded(landed)) return false
    val current = draft.text.toString()
    val sel = draft.selection
    val caret = DictatedText.Caret(current, sel.start, sel.end)
    val sends = dictation.shouldSend(landed, Dictation.Target.Composer)
    DictatedText.inserting(landed.words, into = current, caret = caret)?.let { inserted ->
        draft.edit {
            replace(0, length, inserted.text)
            selection = TextRange(inserted.caretOffset.coerceIn(0, length))
        }
        if (!sends) onInserted(TextRange(inserted.caretOffset - landed.words.trim().length, inserted.caretOffset))
    }
    dictation.confirmLanded(landed.recoveryId)
    if (sends) onAutoSend()
    return true
}

/**
 * Pure helper for String-backed fields (`ChatComposer`, `HandEditDraftBar`, `ReviseInlineBar`):
 * rejects mismatched targets, claims once, inserts trimmed words, confirms recovery only after `onApply`,
 * and auto-sends only when `dictation.shouldSend` approves (never when unsure).
 */
internal fun applyLandedText(
    dictation: Dictation,
    landed: Dictation.Landed,
    expectedTarget: String,
    currentText: String,
    onApply: (String) -> Unit,
    onAutoSend: () -> Unit = {},
    onInserted: (range: TextRange, text: String) -> Unit = { _, _ -> },
    /** Whether his Send still stands for what it did; not so, the words wait in the field. */
    isStillMeant: () -> Boolean = { true },
): Boolean {
    if ((landed.recoveryTarget ?: dictation.recoveryTarget) != expectedTarget) return false
    if (!dictation.claimLanded(landed)) return false
    // Asked before the words go in: they change what the field holds.
    val sends = dictation.shouldSend(landed, Dictation.Target.Composer) && isStillMeant()
    DictatedText.inserting(landed.words, into = currentText)?.let { inserted ->
        onApply(inserted.text)
        onInserted(TextRange(currentText.length, inserted.caretOffset), inserted.text)
    }
    dictation.confirmLanded(landed.recoveryId)
    if (sends) onAutoSend()
    return true
}
