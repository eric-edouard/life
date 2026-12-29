package com.ericedouard.life.thread

import android.Manifest
import android.content.pm.PackageManager
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.ContentTransform
import androidx.compose.animation.animateContentSize
import androidx.compose.animation.expandHorizontally
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.scaleOut
import androidx.compose.animation.shrinkHorizontally
import androidx.compose.animation.togetherWith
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
import androidx.compose.foundation.text.input.TextFieldState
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
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import com.ericedouard.life.App
import com.ericedouard.life.R
import com.ericedouard.life.dictation.ComposerOwner
import com.ericedouard.life.dictation.Dictation
import com.ericedouard.life.dictation.DictationMicKey
import com.ericedouard.life.dictation.DictationStatusBar
import com.ericedouard.life.dictation.consumeDictationLanded
import com.ericedouard.life.files.AttachKey
import com.ericedouard.life.files.AttachmentTray
import com.ericedouard.life.livevoice.LiveVoiceBar
import com.ericedouard.life.livevoice.LiveVoiceStatusBar
import com.ericedouard.life.answers.AnswerRequest
import com.ericedouard.life.answers.DraftEdit
import com.ericedouard.life.answers.Naming
import com.ericedouard.life.answers.answer
import com.ericedouard.life.cards.DRAWN_DRAFT_FIELDS
import com.ericedouard.life.settings.isOn
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.LandedWords
import com.ericedouard.life.ui.Motion
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.isLargeText
import com.ericedouard.life.ui.isReducedMotion
import com.ericedouard.life.ui.rememberLandedWords
import com.ericedouard.life.ui.shows
import com.ericedouard.life.ui.small

/** Pure enablement and slot rules for [ComposerField], shared by Life's thread (`AskField`) and the side chat. */
internal object ComposerFieldRules {
    fun canSend(
        words: CharSequence,
        hasFiles: Boolean,
        allFilesReady: Boolean,
        isBlocked: Boolean,
        isDictating: Boolean,
        isWritingDictation: Boolean,
        isLiveVoice: Boolean = false,
        allowsFiles: Boolean = true,
    ): Boolean = when {
        !allowsFiles -> !isBlocked && !isWritingDictation && (isDictating || words.isNotBlank())
        isLiveVoice -> !isBlocked && (words.isNotBlank() || (hasFiles && allFilesReady))
        else -> !isBlocked && !isWritingDictation && (isDictating || ((words.isNotBlank() || hasFiles) && allFilesReady))
    }

    fun canQueue(
        allowQueue: Boolean,
        canStop: Boolean,
        isLiveVoice: Boolean,
        isDictating: Boolean,
        isBlocked: Boolean,
        isWritingDictation: Boolean,
        words: CharSequence,
        hasFiles: Boolean,
        allFilesReady: Boolean,
    ): Boolean = allowQueue && canStop && !isLiveVoice && !isDictating && !isBlocked && !isWritingDictation &&
        (words.isNotBlank() || hasFiles) && allFilesReady

    fun needsSendOrStop(
        words: CharSequence,
        hasFiles: Boolean,
        isDictating: Boolean,
        canStop: Boolean,
    ): Boolean = words.isNotBlank() || hasFiles || isDictating || canStop
}

/**
 * Shared composer field: words, optional attach key, tray, dictation, Stop and Send.
 * Knows neither `app.thread` nor the side chat; callers pass values and callbacks. `landedWords` is of `draft`, told by its caller what a dictation put there.
 * Each key keeps its own place so nothing moves under a second tap.
 */
@Composable
internal fun ComposerField(
    draft: TextFieldState,
    landedWords: LandedWords,
    placeholder: String,
    modifier: Modifier = Modifier,
    dictation: Dictation? = null,
    dictationDestination: String = "",
    hasFiles: Boolean = false,
    allFilesReady: Boolean = true,
    allowsFiles: Boolean = true,
    canStop: Boolean = false,
    isStopEnabled: Boolean = true,
    isSendBlocked: Boolean = false,
    allowQueue: Boolean = false,
    hasLiveVoice: Boolean = false,
    isLiveVoice: Boolean = false,
    focusRequester: FocusRequester = remember { FocusRequester() },
    interactionSource: MutableInteractionSource = remember { MutableInteractionSource() },
    abovePill: (@Composable () -> Unit)? = null,
    header: (@Composable () -> Unit)? = null,
    tray: (@Composable () -> Unit)? = null,
    attachKey: (@Composable () -> Unit)? = null,
    onSend: () -> Unit,
    onStop: () -> Unit = {},
    onQueue: () -> Unit = {},
    onStartLiveVoice: () -> Unit = {},
) {
    val brand = Brand.current
    val haptics = LocalHapticFeedback.current
    val words = draft.text
    val dictationState = dictation?.state?.collectAsState()?.value
    val isDictating = dictationState?.phase == Dictation.Phase.Starting || dictationState?.phase == Dictation.Phase.Listening
    val isWritingDictation = dictationState?.phase == Dictation.Phase.Writing
    val sizeMod = if (isReducedMotion) Modifier else Modifier.animateContentSize()
    val useLiveVoiceControls = hasLiveVoice || isLiveVoice
    // When live voice is active or available, `LiveVoiceBar`'s `expandVertically` drives pill height directly so the pill never resizes twice.
    val pillSizeMod = if (useLiveVoiceControls) Modifier else sizeMod

    Column(modifier.then(pillSizeMod)) {
        abovePill?.invoke()
        Column(Modifier.fillMaxWidth().background(brand.tint, RoundedCornerShape(Brand.panel)).then(pillSizeMod)) {
            header?.invoke()
            if (dictation != null) DictationStatusBar(dictation)
            tray?.invoke()
            Row(Modifier.fillMaxWidth().padding(horizontal = 4.dp), Arrangement.spacedBy(4.dp), Alignment.Bottom) {
                attachKey?.invoke()
                Box(Modifier.weight(1f).padding(start = if (attachKey == null) 14.dp else 0.dp, top = 14.dp, bottom = 14.dp)) {
                    if (words.isEmpty()) BasicText(placeholder, style = body(brand.muted), maxLines = 1, overflow = TextOverflow.Ellipsis)
                    BasicTextField(
                        draft, Modifier.fillMaxWidth().shows(landedWords).focusRequester(focusRequester).semantics { contentDescription = placeholder },
                        textStyle = body(brand.ink), lineLimits = TextFieldLineLimits.MultiLine(maxHeightInLines = 8),
                        cursorBrush = SolidColor(brand.ink), interactionSource = interactionSource,
                        onTextLayout = { landedWords.layout = it }, scrollState = landedWords.scroll,
                    )
                }
                val reducedMotion = isReducedMotion
                val keyEnter = if (reducedMotion) {
                    fadeIn(Motion.standardSpec())
                } else {
                    expandHorizontally(Motion.riseSpec(), expandFrom = Alignment.End, clip = false) +
                        scaleIn(Motion.riseSpec(), initialScale = 0.78f) +
                        fadeIn(Motion.standardSpec())
                }
                val keyExit = if (reducedMotion) {
                    fadeOut(Motion.standardSpec())
                } else {
                    shrinkHorizontally(Motion.riseSpec(), shrinkTowards = Alignment.End, clip = false) +
                        scaleOut(Motion.riseSpec(), targetScale = 0.78f) +
                        fadeOut(Motion.standardSpec())
                }
                val needsSendOrStop = ComposerFieldRules.needsSendOrStop(words, hasFiles, isDictating, canStop)
                val showLeftVoiceKey = hasLiveVoice && !isLiveVoice && !isDictating && needsSendOrStop
                val voiceInSlot = hasLiveVoice && !isLiveVoice && !needsSendOrStop

                if (useLiveVoiceControls) {
                    AnimatedVisibility(visible = showLeftVoiceKey, enter = keyEnter, exit = keyExit) {
                        FilledIconButton(
                            onClick = onStartLiveVoice,
                            modifier = Modifier.padding(vertical = 2.dp),
                            colors = IconButtonDefaults.filledIconButtonColors(
                                containerColor = brand.card,
                                contentColor = brand.ink,
                            ),
                        ) {
                            Icon(painterResource(R.drawable.ic_wave), contentDescription = "Talk with Life")
                        }
                    }
                    if (dictation != null) {
                        AnimatedVisibility(visible = !isLiveVoice, enter = keyEnter, exit = keyExit) {
                            DictationMicKey(dictation)
                        }
                    }
                } else if (dictation != null) {
                    DictationMicKey(dictation)
                }

                if (canStop && !isLiveVoice) FieldKey(R.drawable.ic_stop, "Stop", isOn = isStopEnabled) {
                    haptics.performHapticFeedback(HapticFeedbackType.Confirm)
                    onStop()
                }
                val canSend = ComposerFieldRules.canSend(
                    words = words,
                    hasFiles = hasFiles,
                    allFilesReady = allFilesReady,
                    isBlocked = isSendBlocked,
                    isDictating = isDictating,
                    isWritingDictation = isWritingDictation,
                    isLiveVoice = isLiveVoice,
                    allowsFiles = allowsFiles,
                )
                val canQueue = ComposerFieldRules.canQueue(
                    allowQueue = allowQueue,
                    canStop = canStop,
                    isLiveVoice = isLiveVoice,
                    isDictating = isDictating,
                    isBlocked = isSendBlocked,
                    isWritingDictation = isWritingDictation,
                    words = words,
                    hasFiles = hasFiles,
                    allFilesReady = allFilesReady,
                )
                var isQueueMenuOpen by remember { mutableStateOf(false) }
                val showSlotKey = !isLiveVoice || words.isNotBlank() || hasFiles
                // Keep the wave icon and active cream fill while the slot exits into live voice (no grey flash or icon flip).
                val slotShowsVoice = voiceInSlot || (hasLiveVoice && !showSlotKey)
                if (useLiveVoiceControls) {
                    AnimatedVisibility(visible = showSlotKey, enter = keyEnter, exit = keyExit) {
                        Box {
                            LiveVoiceSlotKey(
                                isOn = slotShowsVoice || canSend,
                                says = if (slotShowsVoice) "Talk with Life" else "Send",
                                onLongClick = if (!slotShowsVoice && canQueue) ({
                                    haptics.performHapticFeedback(HapticFeedbackType.LongPress)
                                    isQueueMenuOpen = true
                                }) else null,
                                onClick = {
                                    if (!showSlotKey) return@LiveVoiceSlotKey
                                    when {
                                        voiceInSlot -> onStartLiveVoice()
                                        isDictating && dictation != null -> {
                                            haptics.performHapticFeedback(HapticFeedbackType.Confirm)
                                            dictation.send(dictationDestination)
                                        }
                                        else -> onSend()
                                    }
                                },
                            ) { contentColor ->
                                AnimatedContent(
                                    targetState = slotShowsVoice,
                                    transitionSpec = {
                                        if (reducedMotion) {
                                            ContentTransform(fadeIn(Motion.standardSpec()), fadeOut(Motion.standardSpec()))
                                        } else {
                                            (fadeIn(Motion.standardSpec()) + scaleIn(Motion.riseSpec(), initialScale = 0.6f))
                                                .togetherWith(fadeOut(Motion.standardSpec()) + scaleOut(Motion.riseSpec(), targetScale = 0.6f))
                                        }
                                    },
                                    label = "sendOrVoiceSlot",
                                ) { isVoice ->
                                    Icon(
                                        painterResource(if (isVoice) R.drawable.ic_wave else R.drawable.ic_send),
                                        contentDescription = null,
                                        tint = contentColor,
                                    )
                                }
                            }
                            DropdownMenu(expanded = isQueueMenuOpen, onDismissRequest = { isQueueMenuOpen = false }) {
                                DropdownMenuItem(
                                    text = { Text("Queue") },
                                    onClick = {
                                        isQueueMenuOpen = false
                                        onQueue()
                                    },
                                )
                            }
                        }
                    }
                } else {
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
                            if (isDictating && dictation != null) {
                                haptics.performHapticFeedback(HapticFeedbackType.Confirm)
                                dictation.send(dictationDestination)
                            } else {
                                onSend()
                            }
                        }
                        DropdownMenu(expanded = isQueueMenuOpen, onDismissRequest = { isQueueMenuOpen = false }) {
                            DropdownMenuItem(
                                text = { Text("Queue") },
                                onClick = {
                                    isQueueMenuOpen = false
                                    onQueue()
                                },
                            )
                        }
                    }
                }
            }
        }
    }
}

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
    val context = LocalContext.current
    val haptics = LocalHapticFeedback.current
    val thread = app.thread
    val isThreads = from.open == null
    val subject = from.open.orEmpty()
    val plainDraft = app.draft(subject)
    val attached = app.tray.of(subject)
    fun liveCardFor(ref: String) = (app.thread.page?.card(ref) ?: app.matters.askOnAMatter(ref))?.takeIf { it.isAnswerable }?.card
    val activeEdit = app.draftEdits.activeEdit()?.takeIf { edit ->
        val matchesPage = if (isThreads) {
            app.thread.page?.card(edit.ref)?.isAnswerable == true
        } else {
            from.open == edit.ref || app.matters.askOnAMatter(edit.ref)?.ref == edit.ref
        }
        if (!matchesPage) return@takeIf false
        if (edit.isAnsweringCard) {
            val liveCard = liveCardFor(edit.ref)
            liveCard != null && (edit.cardVersion == null || liveCard.cardVersion == edit.cardVersion)
        } else {
            edit.isByHand || edit.kind is DraftEdit.Kind.NamingPerson
        }
    }
    val editDraft = remember(activeEdit) {
        androidx.compose.foundation.text.input.TextFieldState(
            if (activeEdit != null) app.draftEdits.activeWords() else "",
        )
    }
    LaunchedEffect(activeEdit, editDraft.text) {
        if (activeEdit != null && app.draftEdits.activeEdit() == activeEdit) {
            val current = editDraft.text.toString()
            if (current != app.draftEdits.activeWords()) app.draftEdits.setWords(current)
        }
    }
    val draft = if (activeEdit != null) editDraft else plainDraft
    val words = draft.text
    val liveVoice = app.store.liveVoice
    val liveVoiceState by liveVoice.state.collectAsState()
    val supportsLiveVoice = isThreads && onOverrideSend == null && activeEdit == null
    val isLiveVoice = supportsLiveVoice && liveVoiceState.isLive
    val hasLiveVoice = supportsLiveVoice && liveVoiceState.isAvailable
    val answering = thread.answeringQuestion.takeIf { isThreads && activeEdit == null }
    val replying = thread.replyingTo.takeIf { isThreads && answering == null && activeEdit == null }
    val offered = if (isThreads && !isLiveVoice && replying == null && answering == null && activeEdit == null) Composer.offered(thread.offeredSuggestion, words) else null
    val effectivePrompt = when {
        activeEdit?.kind is DraftEdit.Kind.AnsweringCard -> "What should Life know?"
        activeEdit?.isByHand == true -> "Your message"
        activeEdit?.kind is DraftEdit.Kind.NamingPerson -> "Type or say their name"
        isLiveVoice -> "Type while you talk"
        answering != null -> "Your answer"
        else -> prompt
    }
    val shownPrompt = if (onOverrideSend == null && isLargeText && answering == null && !isLiveVoice && activeEdit == null) "Ask Life…" else effectivePrompt
    LaunchedEffect(liveVoiceState.returnedDraft) {
        val returned = liveVoiceState.returnedDraft ?: return@LaunchedEffect
        if (supportsLiveVoice) {
            if (draft.text.isEmpty()) {
                draft.setTextAndPlaceCursorAtEnd(returned)
            } else {
                draft.setTextAndPlaceCursorAtEnd("${draft.text}\n$returned")
            }
            liveVoice.consumeReturnedDraft()
        }
    }
    var awaitingMicPermission by remember { mutableStateOf(false) }
    val askLiveVoiceMicPermission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { _ ->
        if (!awaitingMicPermission) return@rememberLauncherForActivityResult
        awaitingMicPermission = false
        liveVoice.start(greets = false)
    }
    fun startLiveVoice() {
        val granted = app.store.hasLiveVoiceAudioOverride ||
            ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED
        if (!granted) {
            awaitingMicPermission = true
            askLiveVoiceMicPermission.launch(Manifest.permission.RECORD_AUDIO)
        } else {
            haptics.performHapticFeedback(HapticFeedbackType.Confirm)
            liveVoice.start(greets = false)
        }
    }
    val owner = when {
        matter != null -> ComposerOwner.Matter(matter, resolved = !isSendBlocked)
        from.open != null && listOf("person:", "project:", "area:").any(from.open::startsWith) ->
            ComposerOwner.Profile(from.open, resolved = !isSendBlocked)
        from.open != null -> ComposerOwner.Ask(from.open, ref = from.open.takeIf { !isSendBlocked })
        else -> ComposerOwner.Thread
    }
    val dictation = app.dictationHost.dictation
    val dictationState by dictation.state.collectAsState()

    LaunchedEffect(owner, subject) {
        app.dictationHost.focus(owner, recoveryTarget = subject.ifEmpty { "thread" }, destination = subject.ifEmpty { "thread" })
    }

    fun sendNow() {
        if (activeEdit != null) {
            val trimmed = draft.text.toString().trim()
            when (val kind = activeEdit.kind) {
                is DraftEdit.Kind.AnsweringCard -> {
                    if (trimmed.isEmpty()) return
                    val liveCard = liveCardFor(activeEdit.ref)
                    if (liveCard == null || (activeEdit.cardVersion != null && liveCard.cardVersion != activeEdit.cardVersion)) {
                        app.draftEdits.cancel()
                        return
                    }
                    haptics.performHapticFeedback(HapticFeedbackType.Confirm)
                    val req = AnswerRequest(
                        ref = activeEdit.ref,
                        options = listOfNotNull(kind.option),
                        cardVersion = activeEdit.cardVersion,
                        note = trimmed,
                    )
                    app.draftEdits.finishCardAnswer(activeEdit.ref)
                    app.store.answers.answer(req, liveCard, DRAWN_DRAFT_FIELDS, cardNow = { liveCardFor(activeEdit.ref) })
                    sent()
                    return
                }
                is DraftEdit.Kind.ByHand -> {
                    if (app.thread.outOfReachSince != null) return
                    val submission = app.draftEdits.captureSubmission() ?: return
                    if (!submission.isComplete) return
                    haptics.performHapticFeedback(HapticFeedbackType.Confirm)
                    app.commitDraftEdit { app.refresh() }
                    sent()
                    return
                }
                is DraftEdit.Kind.NamingPerson -> {
                    if (trimmed.isEmpty()) return
                    val liveCard = liveCardFor(activeEdit.ref) ?: return
                    haptics.performHapticFeedback(HapticFeedbackType.Confirm)
                    app.draftEdits.cancel()
                    liveCard.answer(Naming.Name(trimmed))?.let { req ->
                        app.store.answers.answer(req, liveCard, DRAWN_DRAFT_FIELDS, cardNow = { liveCardFor(activeEdit.ref) })
                    }
                    sent()
                    return
                }
                is DraftEdit.Kind.ByWords -> return
            }
        }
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
        if (isLiveVoice && !liveVoiceState.isDrainingGoodbye && attached.isEmpty()) {
            if (liveVoice.sendText(draft.text.toString())) {
                app.sent(draft)
                sent()
            }
            return
        }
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
        if (activeEdit != null || thread.answeringQuestion != null) return
        haptics.performHapticFeedback(HapticFeedbackType.Confirm)
        if (thread.queueAsk(draft.text.toString(), from, matter, files = attached.mapNotNull { it.sent }) != null) {
            app.tray.asked(subject)
            app.sent(draft)
            sent()
        }
    }

    val landedWords = rememberLandedWords(words.toString())
    val fadesWords = !isReducedMotion
    LaunchedEffect(dictationState.landed?.id) {
        val landed = dictationState.landed ?: return@LaunchedEffect
        consumeDictationLanded(
            dictation, landed, draft, expectedTarget = subject.ifEmpty { "thread" },
            onInserted = { landedWords.land(it, draft.text.toString(), fadesWords) }, onAutoSend = ::sendNow,
        )
    }

    val focus = remember { FocusRequester() }
    val interaction = remember { MutableInteractionSource() }
    val isFocused by interaction.collectIsFocusedAsState()
    LaunchedEffect(app.wantsField) {
        if (!app.wantsField || !isThreads) return@LaunchedEffect
        focus.requestFocus()
        app.wantsField = false
    }
    LaunchedEffect(activeEdit?.ref, activeEdit?.kind, activeEdit?.bubble) {
        if (activeEdit != null) runCatching { focus.requestFocus() }
    }
    // He began to write: Life warms up. Sending never waits for it.
    val isWriting = isFocused && words.isNotEmpty()
    LaunchedEffect(isWriting, onOverrideSend == null) {
        if (onOverrideSend == null && isWriting && !thread.isWorking) thread.keepWarm()
    }

    ComposerField(
        draft = draft,
        landedWords = landedWords,
        placeholder = shownPrompt,
        modifier = Modifier.composerInsets(),
        dictation = dictation,
        dictationDestination = subject.ifEmpty { "thread" },
        hasFiles = activeEdit == null && attached.isNotEmpty(),
        allFilesReady = attached.all { it.sent != null },
        allowsFiles = onOverrideSend == null && activeEdit == null,
        canStop = onOverrideSend == null && activeEdit == null && thread.canStop,
        isSendBlocked = isSendBlocked || (activeEdit?.isByHand == true &&
            (thread.outOfReachSince != null || app.draftEdits.captureSubmission()?.isComplete != true)),
        allowQueue = isThreads && onOverrideSend == null && activeEdit == null && answering == null,
        hasLiveVoice = hasLiveVoice,
        isLiveVoice = isLiveVoice,
        focusRequester = focus,
        interactionSource = interaction,
        abovePill = if (offered != null) {
            {
                // It fills the field and leaves the keyboard down: nothing moves under a second tap, and nothing is sent.
                SuggestionChip(
                    { draft.setTextAndPlaceCursorAtEnd(offered) },
                    { Text(offered, Modifier.padding(vertical = 8.dp), maxLines = 3, overflow = TextOverflow.Ellipsis) },
                    Modifier.padding(bottom = 4.dp).semantics { onClick("Put it in the field", null) },
                    // The brand draws no borders: filled and round, as `Pill` is.
                    shape = RoundedCornerShape(50), border = null,
                    colors = SuggestionChipDefaults.suggestionChipColors(containerColor = brand.tint, labelColor = brand.ink),
                )
            }
        } else null,
        header = {
            if (supportsLiveVoice) {
                LiveVoiceBar(
                    state = liveVoiceState,
                    onToggleMute = liveVoice::toggleMute,
                    onEnd = { liveVoice.end() },
                )
            }
            if (activeEdit != null) {
                when (val kind = activeEdit.kind) {
                    is DraftEdit.Kind.AnsweringCard -> AnsweringBar(
                        heading = kind.label,
                        quote = kind.title,
                        closeDescription = "Back to the answers",
                    ) { app.draftEdits.cancel() }
                    is DraftEdit.Kind.ByHand -> AnsweringBar(
                        heading = if (activeEdit.bubbleCount > 1) "Editing message ${activeEdit.bubble + 1} of ${activeEdit.bubbleCount}" else "Editing draft",
                        quote = null,
                        closeDescription = "Undo this message",
                    ) { app.draftEdits.undoBubble() }
                    is DraftEdit.Kind.NamingPerson -> AnsweringBar(
                        heading = "Who is this?",
                        quote = kind.title,
                        closeDescription = "Cancel",
                    ) { app.draftEdits.cancel() }
                    is DraftEdit.Kind.ByWords -> Unit
                }
            } else if (answering != null) {
                AnsweringBar(quote = answering.quote) { thread.answeringQuestion = null }
            } else if (replying != null) {
                ReplyBar(replying) { thread.replyingTo = null }
            }
        },
        tray = {
            if (supportsLiveVoice) {
                LiveVoiceStatusBar(liveVoiceState, onDismiss = liveVoice::dismissNotice)
            }
            if (activeEdit == null) AttachmentTray(app.tray, subject)
        },
        attachKey = if (onOverrideSend == null && activeEdit == null) {
            {
                AttachKey(
                    subject = subject,
                    canCaptureScreen = app.store.settingsModel.view?.setting("phone.composerScreenCapture")?.value?.isOn == true,
                    onAttach = app::attach,
                    onToast = app.toasts::say,
                )
            }
        } else null,
        onSend = ::sendNow,
        onStop = thread::stop,
        onQueue = ::queueNow,
        onStartLiveVoice = ::startLiveVoice,
    )
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun LiveVoiceSlotKey(
    isOn: Boolean,
    says: String,
    onLongClick: (() -> Unit)?,
    onClick: () -> Unit,
    content: @Composable (androidx.compose.ui.graphics.Color) -> Unit,
) {
    val colors = IconButtonDefaults.filledIconButtonColors()
    val container = if (isOn) colors.containerColor else colors.disabledContainerColor
    val contentColor = if (isOn) colors.contentColor else colors.disabledContentColor
    Box(
        Modifier
            .padding(vertical = 2.dp)
            .size(48.dp)
            .clip(CircleShape)
            .semantics { contentDescription = says }
            .combinedClickable(
                enabled = isOn,
                role = Role.Button,
                onClickLabel = says,
                onLongClickLabel = if (onLongClick != null) "Queue message" else null,
                onClick = onClick,
                onLongClick = onLongClick,
            ),
        contentAlignment = Alignment.Center,
    ) {
        Box(
            Modifier
                .size(40.dp)
                .clip(CircleShape)
                .background(container),
            contentAlignment = Alignment.Center,
        ) {
            content(contentColor)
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
            .clip(CircleShape)
            .semantics { contentDescription = says }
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
        Box(
            Modifier
                .size(40.dp)
                .clip(CircleShape)
                .background(container),
            contentAlignment = Alignment.Center,
        ) {
            Icon(painterResource(icon), contentDescription = null, tint = content)
        }
    }
}

/** The card answer, draft edit, or question his next words address, with ✕ to return. */
@Composable
private fun AnsweringBar(
    quote: String?,
    heading: String = "Your answer",
    closeDescription: String = "Back to the answers",
    drop: () -> Unit,
) {
    val brand = Brand.current
    Row(Modifier.fillMaxWidth().padding(start = 18.dp, end = 4.dp, top = 4.dp), verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f).semantics(mergeDescendants = true) {}.padding(vertical = 6.dp)) {
            BasicText(heading, style = small(brand.ink))
            if (quote != null) {
                BasicText(
                    quote.replace(BLANKS, " ").trim().ifEmpty { "Life’s question" },
                    style = small(brand.muted),
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
        IconButton(drop) { Icon(painterResource(R.drawable.ic_close), contentDescription = closeDescription, tint = brand.muted) }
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
