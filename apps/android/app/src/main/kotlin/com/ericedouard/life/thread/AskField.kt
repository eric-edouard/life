package com.ericedouard.life.thread

import androidx.compose.animation.animateContentSize
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsFocusedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.input.TextFieldLineLimits
import androidx.compose.foundation.text.input.setTextAndPlaceCursorAtEnd
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.FilledIconButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.IconButtonDefaults
import androidx.compose.material3.SuggestionChip
import androidx.compose.material3.SuggestionChipDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.ericedouard.life.App
import com.ericedouard.life.R
import com.ericedouard.life.dictation.ComposerOwner
import com.ericedouard.life.dictation.Dictation
import com.ericedouard.life.dictation.DictationMicKey
import com.ericedouard.life.dictation.DictationStatusBar
import com.ericedouard.life.dictation.consumeDictationLanded
import com.ericedouard.life.files.AttachKey
import com.ericedouard.life.files.AttachmentTray
import com.ericedouard.life.settings.isOn
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.isLargeText
import com.ericedouard.life.ui.isReducedMotion
import com.ericedouard.life.ui.small

/** Ask Life, the one field under the thread and a card: his words, sent with the button or not at all. `prompt`
 * says what it speaks about, `matter` is the one Life reads them about; `sent` runs once they left the field. Its words are kept while he looks elsewhere; sent
 * while Life answers, they steer it. Each key has a place of its own, so a second tap never lands on another one. */
@Composable
fun AskField(
    app: App,
    from: AskedFrom,
    prompt: String = "Ask Life anything",
    matter: String? = null,
    isSendBlocked: Boolean = false,
    onOverrideSend: ((String) -> Boolean)? = null,
    sent: () -> Unit = {},
) {
    val brand = Brand.current
    val haptics = LocalHapticFeedback.current
    val thread = app.thread
    val isThreads = from.open == null
    val subject = from.open.orEmpty()
    val draft = app.draft(subject)
    val attached = app.tray.of(subject)
    val words = draft.text
    val answering = thread.answeringQuestion.takeIf { isThreads }
    val replying = thread.replyingTo.takeIf { isThreads && answering == null }
    val offered = if (isThreads && replying == null && answering == null) Composer.offered(thread.offeredSuggestion, words) else null
    val effectivePrompt = if (answering != null) "Your answer" else prompt
    val shownPrompt = if (onOverrideSend == null && isLargeText && answering == null) "Ask Life…" else effectivePrompt
    val owner = when {
        matter != null -> ComposerOwner.Matter(matter, resolved = !isSendBlocked)
        from.open != null && listOf("person:", "project:", "area:").any(from.open::startsWith) ->
            ComposerOwner.Profile(from.open, resolved = !isSendBlocked)
        from.open != null -> ComposerOwner.Ask(from.open, ref = from.open.takeIf { !isSendBlocked })
        else -> ComposerOwner.Thread
    }
    val dictation = app.dictationHost.dictation
    val dictationState by dictation.state.collectAsState()
    val isDictating = dictationState.phase == Dictation.Phase.Starting || dictationState.phase == Dictation.Phase.Listening
    val isWritingDictation = dictationState.phase == Dictation.Phase.Writing

    LaunchedEffect(owner, subject) {
        app.dictationHost.focus(owner, recoveryTarget = subject.ifEmpty { "thread" }, destination = subject.ifEmpty { "thread" })
    }

    fun sendNow() {
        val override = onOverrideSend
        if (override != null) {
            if (isSendBlocked) return
            haptics.performHapticFeedback(HapticFeedbackType.Confirm)
            if (override(draft.text.toString())) {
                app.sent(draft)
                sent()
            }
            return
        }
        haptics.performHapticFeedback(HapticFeedbackType.Confirm)
        val target = thread.answeringQuestion.takeIf { isThreads && attached.isEmpty() }
        if (target != null && thread.answerQuestion(target.question, target.entry, draft.text.toString())) {
            thread.answeringQuestion = null
            app.sent(draft)
            sent()
            return
        }
        if (thread.ask(draft.text.toString(), from, matter, files = attached.mapNotNull { it.sent }) != null) {
            app.tray.asked(subject)
            app.sent(draft)
            sent()
        }
    }

    fun queueNow() {
        haptics.performHapticFeedback(HapticFeedbackType.Confirm)
        if (thread.queueAsk(draft.text.toString(), from, matter, files = attached.mapNotNull { it.sent }) != null) {
            app.tray.asked(subject)
            app.sent(draft)
            sent()
        }
    }

    LaunchedEffect(dictationState.landed?.id) {
        val landed = dictationState.landed ?: return@LaunchedEffect
        consumeDictationLanded(dictation, landed, draft, expectedTarget = subject.ifEmpty { "thread" }, onAutoSend = ::sendNow)
    }

    val focus = remember { FocusRequester() }
    val interaction = remember { MutableInteractionSource() }
    val isFocused by interaction.collectIsFocusedAsState()
    LaunchedEffect(app.wantsField) {
        if (!app.wantsField || !isThreads) return@LaunchedEffect
        focus.requestFocus()
        app.wantsField = false
    }
    // He began to write: Life warms up. Sending never waits for it.
    val isWriting = isFocused && words.isNotEmpty()
    LaunchedEffect(isWriting, onOverrideSend == null) {
        if (onOverrideSend == null && isWriting && !thread.isWorking) thread.keepWarm()
    }

    val sizeMod = if (isReducedMotion) Modifier else Modifier.animateContentSize()
    Column(Modifier.composerInsets().then(sizeMod)) {
        // It fills the field and leaves the keyboard down: nothing moves under a second tap, and nothing is sent.
        if (offered != null) {
            SuggestionChip(
                { draft.setTextAndPlaceCursorAtEnd(offered) },
                { Text(offered, Modifier.padding(vertical = 8.dp), maxLines = 3, overflow = TextOverflow.Ellipsis) },
                Modifier.padding(bottom = 4.dp).semantics { onClick("Put it in the field", null) },
                // The brand draws no borders: filled and round, as `Pill` is.
                shape = RoundedCornerShape(50), border = null,
                colors = SuggestionChipDefaults.suggestionChipColors(containerColor = brand.tint, labelColor = brand.ink),
            )
        }
        Column(Modifier.fillMaxWidth().background(brand.tint, RoundedCornerShape(Brand.panel)).then(sizeMod)) {
            if (answering != null) {
                AnsweringBar(answering.quote) { thread.answeringQuestion = null }
            } else if (replying != null) {
                ReplyBar(replying) { thread.replyingTo = null }
            }
            DictationStatusBar(dictation)
            AttachmentTray(app.tray, subject)
            Row(Modifier.fillMaxWidth().padding(horizontal = 4.dp), Arrangement.spacedBy(4.dp), Alignment.Bottom) {
                if (onOverrideSend == null) {
                    AttachKey(
                        subject = subject,
                        canCaptureScreen = app.store.settingsModel.view?.setting("phone.composerScreenCapture")?.value?.isOn == true,
                        onAttach = app::attach,
                        onToast = app.toasts::say,
                    )
                }
                Box(Modifier.weight(1f).padding(start = if (onOverrideSend != null) 14.dp else 0.dp, top = 14.dp, bottom = 14.dp)) {
                    if (words.isEmpty()) BasicText(shownPrompt, style = body(brand.muted), maxLines = 1, overflow = TextOverflow.Ellipsis)
                    BasicTextField(
                        draft, Modifier.fillMaxWidth().focusRequester(focus).semantics { contentDescription = shownPrompt },
                        textStyle = body(brand.ink), lineLimits = TextFieldLineLimits.MultiLine(maxHeightInLines = 8),
                        cursorBrush = SolidColor(brand.ink), interactionSource = interaction,
                    )
                }
                DictationMicKey(dictation)
                if (onOverrideSend == null && thread.canStop) FieldKey(R.drawable.ic_stop, "Stop") {
                    haptics.performHapticFeedback(HapticFeedbackType.Confirm)
                    thread.stop()
                }
                val canSend = if (onOverrideSend != null) {
                    !isSendBlocked && !isWritingDictation && (isDictating || words.isNotBlank())
                } else {
                    !isSendBlocked && !isWritingDictation && (isDictating || ((words.isNotBlank() || attached.isNotEmpty()) && attached.all { it.sent != null }))
                }
                val canQueue = isThreads && onOverrideSend == null && thread.canStop &&
                    !isDictating && !isSendBlocked && !isWritingDictation &&
                    (words.isNotBlank() || attached.isNotEmpty()) && attached.all { it.sent != null }
                var isQueueMenuOpen by remember { mutableStateOf(false) }
                Box {
                    FieldKey(
                        R.drawable.ic_send,
                        "Send",
                        isOn = canSend,
                        onLongClick = if (canQueue) ({
                            haptics.performHapticFeedback(HapticFeedbackType.LongPress)
                            isQueueMenuOpen = true
                        }) else null,
                    ) {
                        if (isDictating) {
                            haptics.performHapticFeedback(HapticFeedbackType.Confirm)
                            dictation.send(subject.ifEmpty { "thread" })
                        } else {
                            sendNow()
                        }
                    }
                    DropdownMenu(expanded = isQueueMenuOpen, onDismissRequest = { isQueueMenuOpen = false }) {
                        DropdownMenuItem(
                            text = { Text("Queue") },
                            onClick = {
                                isQueueMenuOpen = false
                                queueNow()
                            },
                        )
                    }
                }
            }
        }
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun FieldKey(
    icon: Int,
    says: String,
    isOn: Boolean = true,
    onLongClick: (() -> Unit)? = null,
    onClick: () -> Unit,
) {
    if (onLongClick == null) {
        FilledIconButton(onClick, Modifier.padding(vertical = 2.dp), enabled = isOn) {
            Icon(painterResource(icon), contentDescription = says)
        }
        return
    }
    val colors = IconButtonDefaults.filledIconButtonColors()
    val container = if (isOn) colors.containerColor else colors.disabledContainerColor
    val content = if (isOn) colors.contentColor else colors.disabledContentColor
    Box(
        Modifier
            .padding(vertical = 2.dp)
            .size(48.dp)
            .semantics { contentDescription = says },
        contentAlignment = Alignment.Center,
    ) {
        Box(
            Modifier
                .size(40.dp)
                .clip(CircleShape)
                .background(container)
                .combinedClickable(
                    enabled = isOn,
                    role = Role.Button,
                    onClickLabel = says,
                    onLongClickLabel = "Queue message",
                    onClick = onClick,
                    onLongClick = onLongClick,
                ),
            contentAlignment = Alignment.Center,
        ) {
            Icon(painterResource(icon), contentDescription = null, tint = content)
        }
    }
}

/** The question his next words answer ("Something else"), with the way back to the options. */
@Composable
private fun AnsweringBar(quote: String, drop: () -> Unit) {
    val brand = Brand.current
    Row(Modifier.fillMaxWidth().padding(start = 18.dp, end = 4.dp, top = 4.dp), verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f).semantics(mergeDescendants = true) {}.padding(vertical = 6.dp)) {
            BasicText("Your answer", style = small(brand.ink))
            BasicText(
                quote.replace(BLANKS, " ").trim().ifEmpty { "Life’s question" },
                style = small(brand.muted),
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
            )
        }
        IconButton(drop) { Icon(painterResource(R.drawable.ic_close), contentDescription = "Back to the answers", tint = brand.muted) }
    }
}

/** What his next words answer, with the way out of it. */
@Composable
private fun ReplyBar(to: ThreadEntry, drop: () -> Unit) {
    val brand = Brand.current
    Row(Modifier.fillMaxWidth().padding(start = 18.dp, end = 4.dp, top = 4.dp), verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f).semantics(mergeDescendants = true) {}.padding(vertical = 6.dp)) {
            BasicText("Replying to Life", style = small(brand.ink))
            BasicText(
                to.answer.orEmpty().replace(BLANKS, " ").trim().ifEmpty { "Life’s answer" }, style = small(brand.muted),
                maxLines = 1, overflow = TextOverflow.Ellipsis,
            )
        }
        IconButton(drop) { Icon(painterResource(R.drawable.ic_close), contentDescription = "Don’t reply to it", tint = brand.muted) }
    }
}

private val BLANKS = Regex("\\s+")

/** The same bottom edge on all three tabs. */
internal fun Modifier.composerInsets() = fillMaxWidth().padding(horizontal = 16.dp, vertical = 10.dp)
