package com.ericedouard.life.dictation

import android.Manifest
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.os.SystemClock
import android.provider.Settings
import android.view.View
import androidx.activity.compose.LocalActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts.RequestPermission
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.scale
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.LifecycleStartEffect
import com.ericedouard.life.App
import com.ericedouard.life.R
import com.ericedouard.life.dictation.Dictation.Phase
import com.ericedouard.life.dictation.DictationPress.Act
import com.ericedouard.life.onboarding.openAppSettings
import com.ericedouard.life.settings.SettingDetailPage
import com.ericedouard.life.toasts.Toast
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.small
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** A text field as dictation needs it: its text and his caret, and how the words get in. */
class DictatedField(val caret: () -> DictatedText.Caret, val put: (DictatedText.Landing) -> Unit)

fun TextFieldState.dictated() = DictatedField({ DictatedText.Caret(text.toString(), selection.min, selection.max) }) {
    edit {
        replace(0, length, it.text)
        selection = TextRange(it.caret)
    }
}

/** Dictation in one text field: what its microphone and its top line share. `canSend`: the field has one submit, which Send does. */
class DictationInField(internal val app: App, private val target: String, internal val canSend: Boolean, private val field: () -> DictatedField) {
    val run = app.store.dictations.of(target)
    private var caret: DictatedText.Caret? = null

    /** Listening, or about to: Send ends it and sends what he said. */
    val isListening get() = run.phase == Phase.Starting || run.phase == Phase.Listening

    /** His words are on their way to the field: they land before anything is sent. */
    val isWriting get() = run.phase == Phase.Writing

    fun start() {
        caret = field().caret()
        app.store.dictations.start(target)
    }

    /** His words go where the caret was; the recording only then, and in Ask Life once the field's words are on disk. */
    internal fun land(landed: LandedWords) {
        val field = field()
        DictatedText.inserting(landed.words, field.caret().text, caret)?.let {
            field.put(it)
            app.keepWords()
        }
        run.confirm(landed)
    }
}

/** `target` names the field on this phone, for good (`FieldDictations`). `send` submits it, as its own button does: only for
 * words he let go by a Send of his; null where it has no single submit. */
@Composable
fun rememberDictation(app: App, target: String, field: DictatedField, send: (() -> Unit)?): DictationInField {
    val now by rememberUpdatedState(field)
    val dictation = remember(app, target, send != null) { DictationInField(app, target, canSend = send != null) { now } }
    val sends by rememberUpdatedState(send)
    val haptics = LocalHapticFeedback.current
    val view = LocalView.current
    LaunchedEffect(dictation, dictation.run.landed) {
        val landed = dictation.run.landed ?: return@LaunchedEffect
        dictation.land(landed)
        view.readOut(landed.words)
        val submit = sends?.takeIf { landed.shouldSend }
        if (submit != null) submit() else haptics.performHapticFeedback(HapticFeedbackType.Confirm)
    }
    LaunchedEffect(dictation, dictation.run.problem) {
        if (dictation.run.problem != null) haptics.performHapticFeedback(HapticFeedbackType.Reject)
    }
    // Only on screen: as he leaves, the microphone closes.
    LifecycleStartEffect(dictation) {
        app.store.dictations.shown(target)
        app.store.dictations.remind { detail, about ->
            app.toasts.stand(Toast("Something you dictated was never written. It goes tomorrow.", detail, tone = Toast.Tone.Problem), about)
        }
        onStopOrDispose { app.store.dictations.left(target) }
    }
    return dictation
}

/** TalkBack reads what was written for him: the field changes without him typing. No part of the screen could say it for longer than a moment. */
@Suppress("DEPRECATION")
private fun View.readOut(words: String) = announceForAccessibility(words)

/** `start`, once Android has asked him for the microphone if it must. Refused, `start` says so, and where to allow it. */
@Composable
internal fun rememberMicrophoneAsked(app: App, start: () -> Unit): () -> Unit {
    val haptics = LocalHapticFeedback.current
    val activity = LocalActivity.current
    fun isExplained() = activity?.shouldShowRequestPermissionRationale(Manifest.permission.RECORD_AUDIO) == true
    val ask = rememberLauncherForActivityResult(RequestPermission()) { isGranted ->
        app.store.refusals.isForGood(Manifest.permission.RECORD_AUDIO, isGranted, isExplained())
        app.setup.refresh()
        start()
    }
    return {
        if (app.store.dictations.isAllowed) {
            start()
            haptics.performHapticFeedback(HapticFeedbackType.LongPress)
        } else {
            app.store.refusals.asking(Manifest.permission.RECORD_AUDIO, isExplained())
            ask.launch(Manifest.permission.RECORD_AUDIO)
        }
    }
}

/** The microphone: a tap talks until the next one, a hold while it is held, a hold slid up sends. */
@Composable
fun DictationKey(app: App, dictation: DictationInField) {
    val brand = Brand.current
    val haptics = LocalHapticFeedback.current
    val scope = rememberCoroutineScope()
    val run = dictation.run
    val press = remember(dictation) { DictationPress(dictation.canSend) }
    val start = rememberMicrophoneAsked(app, dictation::start)

    fun act(act: Act?) = when (act) {
        Act.Start -> start()
        Act.Stop -> run.stop()
        Act.Send -> run.send()
        // Only the run it started: at rest, cancelling would drop the recording he may still try.
        Act.Cancel -> if (dictation.isListening) run.cancel() else Unit
        null -> Unit
    }

    val isOn = dictation.isListening || press.isArmed
    Box(
        Modifier.padding(vertical = 2.dp).size(48.dp)
            .pointerInput(dictation) {
                awaitEachGesture {
                    val down = awaitFirstDown()
                    down.consume()
                    val at = SystemClock.uptimeMillis()
                    act(press.press(at, isRunning = run.phase != Phase.Rest))
                    val holding = scope.launch {
                        delay(DictationPress.HOLD_AFTER)
                        if (dictation.isListening) press.held(since = at)
                    }
                    try {
                        while (true) {
                            val change = awaitPointerEvent().changes.firstOrNull { it.id == down.id }
                            if (change == null || change.isConsumed) {
                                act(press.takenAway())
                                break
                            }
                            if (!change.pressed) {
                                act(press.release(SystemClock.uptimeMillis()))
                                break
                            }
                            val wasArmed = press.isArmed
                            press.move((down.position.y - change.position.y).toDp().value)
                            if (press.isArmed != wasArmed) haptics.performHapticFeedback(HapticFeedbackType.GestureThresholdActivate)
                            change.consume()
                        }
                    } finally {
                        holding.cancel()
                        // Still down here: the system took the touch, or the field went.
                        if (press.isDown) act(press.takenAway())
                    }
                }
            }
            .semantics {
                role = Role.Button
                contentDescription = when {
                    dictation.isListening -> "Stop dictating"
                    run.phase == Phase.Writing -> "Writing what you said"
                    else -> "Dictate"
                }
                onClick {
                    if (run.phase == Phase.Rest) start() else run.tap()
                    true
                }
                if (dictation.isListening && dictation.canSend) customActions = listOf(CustomAccessibilityAction("Send") { run.send(); true })
            }
            .offset(y = -press.lift.dp).scale(if (press.isHolding) 1.2f else 1f).padding(4.dp)
            .background(if (isOn) brand.ink else brand.tint, CircleShape),
        Alignment.Center,
    ) {
        if (run.phase == Phase.Writing) CircularProgressIndicator(Modifier.size(18.dp), color = brand.ink, strokeWidth = 2.dp)
        else Icon(
            painterResource(if (press.isArmed) R.drawable.ic_send else if (dictation.isListening) R.drawable.ic_stop else R.drawable.ic_mic),
            contentDescription = null, tint = if (isOn) brand.page else brand.ink,
        )
    }
}

/** Over the field's words: that it listens and for how long still, or why nothing was written and what to do. Nothing at rest. */
@Composable
fun DictationLine(app: App, dictation: DictationInField) {
    val run = dictation.run
    if (run.phase != Phase.Rest) Listening(dictation) else run.problem?.let { Problem(app, dictation, it) }
}

/** While he speaks: a dark screen would end it. */
@Composable
internal fun KeepScreenOn(isOn: Boolean) {
    val view = LocalView.current
    DisposableEffect(view, isOn) {
        view.keepScreenOn = isOn
        onDispose { view.keepScreenOn = false }
    }
}

@Composable
private fun Listening(dictation: DictationInField) {
    val brand = Brand.current
    val run = dictation.run
    KeepScreenOn(dictation.isListening)
    var left by remember { mutableLongStateOf(PhoneMicrophone.LONGEST) }
    LaunchedEffect(run.startedAt) {
        while (true) {
            left = (PhoneMicrophone.LONGEST - (SystemClock.elapsedRealtime() - run.startedAt)).coerceAtLeast(0)
            delay(250)
        }
    }
    if (run.live.isNotEmpty()) {
        // The newest words stay in sight.
        Box(Modifier.fillMaxWidth().heightIn(max = 192.dp).verticalScroll(rememberScrollState(), reverseScrolling = true).padding(horizontal = 18.dp).padding(top = 14.dp)) {
            BasicText(run.live, style = body(brand.ink))
        }
    }
    Row(Modifier.fillMaxWidth().padding(start = 6.dp, end = 18.dp, top = 4.dp), Arrangement.spacedBy(8.dp), Alignment.CenterVertically) {
        IconButton(run::cancel) { Icon(painterResource(R.drawable.ic_close), contentDescription = "Discard what you said", tint = brand.muted) }
        BasicText(
            if (run.phase != Phase.Writing) "${wordsOf(left)} left" else if (run.isSending) "Sending…" else "Writing…",
            Modifier.semantics {
                // The time isn't read out again each second.
                if (run.phase == Phase.Writing) liveRegion = LiveRegionMode.Polite
            },
            style = small(brand.muted),
        )
        val isWriting = run.phase == Phase.Writing
        Levels(run.levels, Modifier.weight(1f), alpha = if (isWriting) 0.35f else 1f)
    }
}

/** How loud he is, one bar per `Dictation.SAMPLE_EVERY`, the newest at the end. */
@Composable
internal fun Levels(levels: List<Float>, modifier: Modifier, alpha: Float = 1f) {
    val ink = Brand.current.ink
    Canvas(modifier.height(24.dp)) {
        val step = 5.dp.toPx()
        val bar = 2.5.dp.toPx()
        levels.takeLast((size.width / step).toInt()).asReversed().forEachIndexed { index, level ->
            val height = maxOf(bar, size.height * level)
            drawRoundRect(ink, Offset(size.width - bar - index * step, (size.height - height) / 2), Size(bar, height), CornerRadius(bar / 2), alpha = alpha)
        }
    }
}

/** 9:58, and 0:07. */
internal fun wordsOf(millis: Long): String = (millis + 999).div(1_000).let { "${it / 60}:${(it % 60).toString().padStart(2, '0')}" }

@Composable
private fun Problem(app: App, dictation: DictationInField, problem: DictationProblem) {
    val brand = Brand.current
    val context = LocalContext.current
    val run = dictation.run
    Column(Modifier.fillMaxWidth().padding(start = 18.dp, end = 4.dp, top = 4.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            BasicText(problem.line, Modifier.weight(1f).padding(vertical = 6.dp).semantics { liveRegion = LiveRegionMode.Polite }, style = small(brand.ink))
            IconButton(run::cancel) {
                Icon(painterResource(R.drawable.ic_close), contentDescription = if (run.hasRecording) "Discard the recording" else "Dismiss", tint = brand.muted)
            }
        }
        FlowRow {
            if (run.hasRecording) Fix("Try again", run::tryAgain)
            for (fix in problem.fixes) Fix(fix.says) {
                when (fix) {
                    DictationProblem.Fix.SpeakAgain -> dictation.start()
                    DictationProblem.Fix.OpenSettings -> context.openAppSettings()
                    DictationProblem.Fix.UseComputer -> app.pages.open(SettingDetailPage("Dictation", listOf(DictationConsent.SETTING)))
                    DictationProblem.Fix.LanguageSettings -> context.openLanguages()
                }
            }
        }
    }
}

@Composable
private fun Fix(says: String, run: () -> Unit) = TextButton(run) { Text(says, color = Brand.current.ink) }

/** Android's own page for its speech and its languages; its Settings where the phone has none. */
private fun Context.openLanguages() = try {
    startActivity(Intent(Settings.ACTION_VOICE_INPUT_SETTINGS))
} catch (_: ActivityNotFoundException) {
    startActivity(Intent(Settings.ACTION_SETTINGS))
}
