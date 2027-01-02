package com.ericedouard.life.thread

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.text.format.DateFormat
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.scaleIn
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.wrapContentWidth
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.onLongClick
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.ericedouard.life.App
import com.ericedouard.life.R
import com.ericedouard.life.blocks.AnswerPart
import com.ericedouard.life.blocks.AnswerParts
import com.ericedouard.life.blocks.AskedQuestion
import com.ericedouard.life.blocks.QuestionTurn
import com.ericedouard.life.blocks.QuestionWorkingState
import com.ericedouard.life.files.FilePage
import com.ericedouard.life.files.SentFiles
import com.ericedouard.life.files.ThreadFile
import java.io.File
import com.ericedouard.life.pageOf
import com.ericedouard.life.pendant.PendantKind
import com.ericedouard.life.pendant.PendantProblem
import com.ericedouard.life.pendant.RecordingState
import com.ericedouard.life.press.PressWording
import com.ericedouard.life.spokenask.HeyLifeCueRouter
import com.ericedouard.life.settings.SettingsArea
import com.ericedouard.life.settings.SettingsOpening
import com.ericedouard.life.settings.lives.DirectAnswer
import com.ericedouard.life.settings.livesScene
import kotlinx.coroutines.launch
import com.ericedouard.life.settings.OwnWordsPage
import com.ericedouard.life.settings.SettingsPath
import com.ericedouard.life.settings.WhileInFront
import com.ericedouard.life.settings.openSettings
import com.ericedouard.life.settings.phone.AiSignInSheet
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.CopyButton
import com.ericedouard.life.ui.DesignBasic
import com.ericedouard.life.ui.LocalDesign
import com.ericedouard.life.ui.LocalOpenLink
import com.ericedouard.life.ui.MarkdownWords
import com.ericedouard.life.ui.Motion
import com.ericedouard.life.ui.NewWords
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.QuietNote
import com.ericedouard.life.ui.ShimmerText
import com.ericedouard.life.ui.UnderWords
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.comesAfter
import com.ericedouard.life.ui.copier
import com.ericedouard.life.ui.heading
import com.ericedouard.life.ui.isReducedMotion
import com.ericedouard.life.ui.keepsRoomOnly
import com.ericedouard.life.ui.shimmer
import com.ericedouard.life.ui.sized
import com.ericedouard.life.ui.small
import com.ericedouard.life.voice.OwnerVoiceAddedLine
import com.ericedouard.life.voice.OwnerVoiceConfirmControl
import com.ericedouard.life.voice.OwnerVoiceRecovery
import com.ericedouard.life.voice.OwnerVoiceStatus
import com.ericedouard.life.voice.RecordVoicePage
import com.ericedouard.life.voice.VoiceClip
import com.ericedouard.life.voice.VoiceSampleMode
import java.time.Instant
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.util.Locale
import kotlinx.coroutines.delay

/** His words in a quiet bubble on the right, then what Life does and says. `isLatest`: his last ask, the one a failure
 * offers its way on. `isNewest`: the last turn, the only one whose people he can tap; a question takes a tap on any turn, while it waits. `drawn` runs each time it is drawn again, so a thread at its bottom stays there. */
@Composable
internal fun Turn(
    line: ThreadTimeline.Line.Turn,
    app: App,
    isLatest: Boolean,
    isNewest: Boolean,
    timeline: ThreadTimeline? = null,
    timelineIndex: Int = -1,
    voiceClip: VoiceClip? = null,
    voicePairingId: String? = null,
    isVoiceConfirmed: Boolean = false,
    onVoiceConfirmFinished: (OwnerVoiceRecovery.ConfirmState) -> Unit = {},
    onQuestionHeight: ((Int) -> Unit)? = null,
    drawn: () -> Unit,
) {
    SideEffect(drawn)
    val entry = line.entry
    val suppressesWorking = timeline != null && timelineIndex >= 0 &&
        suppressesWorkingLine(line, timeline, timelineIndex, app.thread)
    Column(verticalArrangement = Arrangement.spacedBy(LocalDesign.current[DesignBasic.SpeakerGap].dp)) {
        val liveReaction = app.thread.live[entry.id]?.reaction
        if (line.hasQuestion) {
            Question(entry, app, isLatest, liveReaction ?: entry.lifeReaction, showPressLine = line.hasPressLine, onHeight = onQuestionHeight)
        } else if (line.hasPressLine) {
            PressLine()
        }
        if (line.isLateReply) LateReply(line.origin, entry, app, isNewest, timeline, timelineIndex)
        else if (line.showsLife(app.thread.live[entry.id], app.thread.working?.id == entry.id || app.thread.isStopping(entry.id))) {
            Answer(
                entry, app, isLatest, isNewest, timeline, timelineIndex, suppressesWorking, line.hasPressStep,
                voiceClip, voicePairingId, isVoiceConfirmed, onVoiceConfirmFinished, drawn,
            )
        }
    }
}

private fun hasReplyDirectlyBelow(
    questions: List<AskedQuestion>,
    timeline: ThreadTimeline?,
    turnAt: Int,
): Boolean {
    if (timeline == null || turnAt < 0) return false
    val workingId = questions.lastOrNull {
        it.state is AskedQuestion.State.Answered && it.delivery is AskedQuestion.Delivery.Working
    }?.let { (it.delivery as? AskedQuestion.Delivery.Working)?.entryId } ?: return false
    return timeline.hasReplyDirectlyBelow(turnAt, workingId)
}

/** True while the question block directly above this reply turn still has an open question and draws this reply's
 * working line inline, so working progress never appears twice on screen. */
private fun suppressesWorkingLine(
    line: ThreadTimeline.Line.Turn,
    timeline: ThreadTimeline,
    replyAt: Int,
    thread: ThreadModel,
): Boolean {
    if (line.entry.phase != ThreadEntry.Phase.Sending) return false
    val above = timeline.questionTurnAbove(replyAt) ?: return false
    val questions = thread.questions(above.entry)
    if (questions.none { it.state == AskedQuestion.State.Open }) return false
    return questions.any {
        it.state is AskedQuestion.State.Answered &&
            (it.delivery as? AskedQuestion.Delivery.Working)?.entryId == line.entry.id
    }
}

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
    overlay: (@Composable androidx.compose.foundation.layout.BoxScope.() -> Unit)? = null,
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
private fun PressLine() {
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
private fun Question(
    entry: ThreadEntry,
    app: App,
    isLatest: Boolean,
    reaction: String?,
    showPressLine: Boolean = false,
    onHeight: ((Int) -> Unit)? = null,
) {
    val brand = Brand.current
    val haptics = LocalHapticFeedback.current
    val copy = copier()
    var isMenuOpen by remember { mutableStateOf(false) }
    fun openMenu() {
        haptics.performHapticFeedback(HapticFeedbackType.LongPress)
        isMenuOpen = true
    }
    val about = entry.about
    val words = about?.own(entry.words) ?: entry.words
    OwnerMessageBubble(
        text = words,
        header = if (about == null) null else { inset -> ReplyHeader(about, inset) { app.pages.open(pageOf(about.ref)) } },
        modifier = Modifier.reportHeight(onHeight),
        files = entry.files,
        loadFile = app.tray::onPhone,
        onOpenFile = { app.pages.open(FilePage(it)) },
        cacheFilePictures = true,
        bubbleModifier = Modifier
            .pointerInput(Unit) { detectTapGestures(onLongPress = { openMenu() }) }
            .semantics { onLongClick("Copy, or edit and ask again") { openMenu(); true } },
        overlay = {
            // Life's reaction badge on the bubble's top-start corner (row A079, `ThreadTurnQuestion.swift`).
            androidx.compose.animation.AnimatedVisibility(
                visible = reaction != null,
                modifier = Modifier.align(Alignment.TopStart).offset(x = (-10).dp, y = (-10).dp),
                enter = scaleIn(initialScale = 0.2f) + fadeIn(),
            ) {
                Box(
                    Modifier.size(26.dp).clip(CircleShape).background(brand.card),
                    contentAlignment = Alignment.Center,
                ) {
                    BasicText(reaction.orEmpty(), style = small(brand.ink))
                }
            }
            DropdownMenu(isMenuOpen, { isMenuOpen = false }) {
                fun item(run: () -> Unit) = { isMenuOpen = false; run() }
                DropdownMenuItem({ Text("Copy") }, item { copy(words) })
                DropdownMenuItem({ Text("Edit and ask again") }, item { app.write(entry.words) })
                if (entry.canAskAgain && !isLatest) DropdownMenuItem({ Text("Try again") }, item { app.thread.askAgain(entry.id) })
            }
        },
        above = { if (showPressLine) PressLine() },
        below = {
            if (entry.isFromPendant) Caption(R.drawable.ic_wave, "From the pendant")
            if (entry.phase == ThreadEntry.Phase.Waiting) {
                Caption(R.drawable.ic_clock, app.thread.waitsFor(entry))
                Pill("Don’t send", primary = false) { app.thread.drop(entry.id) }
            }
        },
    )
}

@Composable
private fun Caption(icon: Int, words: String) = Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
    val muted = Brand.current.muted
    Icon(painterResource(icon), contentDescription = null, Modifier.size(14.dp), tint = muted)
    BasicText(words, style = small(muted))
}

/** An agent's late reply: his ask as a quiet line, which takes him back to it, while this phone holds it, then the reply. */
@Composable
private fun LateReply(
    origin: ThreadEntry?,
    late: ThreadEntry,
    app: App,
    isNewest: Boolean,
    timeline: ThreadTimeline?,
    timelineIndex: Int,
) = Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
    if (origin?.isAsked == true) {
        BasicText(
            origin.words.ifEmpty { origin.files.joinToString { it.name } },
            Modifier.fillMaxWidth().clip(RoundedCornerShape(Brand.control))
                .clickable(onClickLabel = "Go to your question") { app.thread.go(Jump.Target.Row(origin.id)) }
                .heightIn(min = 48.dp).padding(vertical = 12.dp),
            style = small(Brand.current.muted), maxLines = 2, overflow = TextOverflow.Ellipsis,
        )
    }
    if (!late.answer.isNullOrBlank()) SettledWords(late, app, isNewest, timeline, timelineIndex) else if (late.phase == ThreadEntry.Phase.Failed) Failure(late.failure)
}

/** The answer whose words still come in: `live`, then for a moment what it ended with, so its last words fade in like the others. */
@Composable
private fun beingWritten(live: LiveAnswer?, entry: ThreadEntry): LiveAnswer? {
    var last by remember(entry.id) { mutableStateOf(live) }
    if (live != null && last !== live) last = live
    LaunchedEffect(live == null) {
        if (live != null) return@LaunchedEffect
        delay(NewWords.DURATION_MS)
        last = null
    }
    if (live != null || isReducedMotion) return live
    // Only when the words stand as they will: nothing moves as the settled answer takes their place.
    val answer = entry.answer.orEmpty().trimEnd()
    return last?.takeIf { ended -> ended.runs.isNotEmpty() && ended.loadingBlock == null && answer.endsWith(ended.runs.last().trim().takeLast(24)) }
}

/** What Life does and says for one ask: its words, the step it is at, the work it handed over, or how it ended. */
@Composable
private fun Answer(
    entry: ThreadEntry,
    app: App,
    isLatest: Boolean,
    isNewest: Boolean,
    timeline: ThreadTimeline?,
    timelineIndex: Int,
    suppressesWorking: Boolean,
    hasPressStep: Boolean,
    voiceClip: VoiceClip?,
    voicePairingId: String?,
    isVoiceConfirmed: Boolean,
    onVoiceConfirmFinished: (OwnerVoiceRecovery.ConfirmState) -> Unit,
    drawn: () -> Unit,
) {
    // Read here: a streamed word draws this answer alone again.
    val live = app.thread.live[entry.id]
    val written = beingWritten(live, entry)
    SideEffect(drawn)
    val isWorking = app.thread.working?.id == entry.id || hasPressStep
    val isStopping = entry.phase == ThreadEntry.Phase.Sending && app.thread.isStopping(entry.id)
    Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
        if (entry.isTimedOutPress && entry.answer.isNullOrBlank() && live == null) {
            QuietNote(PressWording.HEARD_NOTHING)
            return@Column
        }
        written?.runs?.forEach { MarkdownWords(it, isAnswer = true, isLive = true) }
        if (!isWorking && written?.runs?.isNotEmpty() == true) UnderWordsRoom()
        if (live != null) {
            live.loadingBlock?.let { kind ->
                Box(
                    Modifier.fillMaxWidth().heightIn(min = 96.dp)
                        .clip(RoundedCornerShape(Brand.block)).background(Brand.current.tint)
                        .padding(16.dp).semantics { liveRegion = LiveRegionMode.Polite },
                    contentAlignment = Alignment.CenterStart,
                ) {
                    QuietNote(if (kind == "visual") "Making picture…" else "Loading…")
                }
            }
            InlineFaceIDRow(live, { ref, version ->
                val check = live.faceID?.takeIf { it.ref == ref }
                app.store.answers.confirmInline(ref, version) { check?.refused(it) }
            })
        } else if (written == null && !entry.answer.isNullOrBlank()) {
            SettledWords(entry, app, isNewest, timeline, timelineIndex)
        } else if (written == null && entry.isPendantPaused && entry.phase != ThreadEntry.Phase.Failed && entry.phase != ThreadEntry.Phase.Stopped) {
            BasicText(PressWording.PAUSED_LINE, style = body(Brand.current.ink))
        }
        if (entry.isPendantPaused && entry.phase != ThreadEntry.Phase.Failed && entry.phase != ThreadEntry.Phase.Stopped) {
            PausedResumeControl(entry.id, app)
        }
        val showsWork = isWorking && !entry.isPendantPaused
        val hidesWorking = suppressesWorking && live?.hasStreamedContent != true
        if (isStopping) {
            ShimmerText("Stopping…", Modifier.semantics { liveRegion = LiveRegionMode.Polite })
        } else if ((showsWork || live?.isCutOff == true) && !hidesWorking) {
            if (showsCompactingLine(isWorking = showsWork, isCompacting = app.thread.isCompacting, live = live)) {
                CompactingLine()
            } else {
                WorkingStepLine(
                    text = live?.line ?: entry.progress?.let { stepLineText(it.verb, it.what) } ?: entry.pressStep ?: "Thinking…",
                    modifier = Modifier.comesAfter(words = live?.runs?.sumOf { it.length } ?: 0),
                )
            }
        }
        if (live == null) {
            if (entry.answer.isNullOrBlank()) {
                entry.memoryReceipt?.takeIf { !it.isEmpty }?.let {
                    WriteReceiptRow(
                        receipt = it,
                        instructions = app.store.instructions,
                        api = app.store::api,
                        isOutOfReach = app.thread.outOfReachSince != null,
                        onToast = app.toasts::say,
                        onOpenOwnWords = { id -> app.pages.open(OwnWordsPage(id)) },
                        onOpenHistory = { app.openSettings(SettingsOpening(listOf(SettingsPath.History))) },
                    )
                }
            }
            val shownReminders = entry.reminders.ifEmpty { listOfNotNull(entry.reminder) }
            if (shownReminders.isNotEmpty()) {
                ReminderRows(
                    reminders = shownReminders,
                    exactAlarmsAllowed = app.store.exactAlarmsAllowed,
                    onAnswer = app.thread::answerReminder,
                    onAnswered = app.store.told::answered,
                    isLatest = isLatest,
                )
            }
            Ending(entry, app, isLatest, voiceClip, voicePairingId, isVoiceConfirmed, onVoiceConfirmFinished)
            HandedRows(
                handed = entry.handed,
                canUndo = entry.entry != null,
                onUndo = { kind -> app.thread.stopHanded(entry.id, kind) },
            )
        }
    }
}

/** Nothing more is written over it: the marks' room is kept until they show, so his next message under it never moves. */
@Composable
private fun UnderWordsRoom() = UnderWords(Modifier.padding(top = 4.dp).alpha(0f).clearAndSetSemantics {}) {
    IconButton({}, enabled = false) {}
}

@Composable
private fun PausedResumeControl(entryId: String, app: App) {
    val pendantStatus by app.store.pendant.status.collectAsStateWithLifecycle()
    val chosen by app.store.pendant.chosen.collectAsStateWithLifecycle()
    val holdsHere = chosen != null &&
        app.store.pendant.kind == PendantKind.Limitless &&
        pendantStatus.link.isUp &&
        !app.store.isPendantElsewhere()
    if (!holdsHere) return
    var askedHere by remember(entryId) { mutableStateOf(false) }
    when (val recording = pendantStatus.recording) {
        RecordingState.Paused -> {
            Pill(PressWording.RESUME_RECORDING, primary = true) {
                askedHere = true
                app.store.pendant.recordingAsked.trySend(true)
            }
        }
        is RecordingState.Asked -> if (recording.toRecord) {
            BasicText(
                "Resuming…",
                Modifier.semantics { liveRegion = LiveRegionMode.Polite },
                style = body(Brand.current.muted),
            )
        }
        is RecordingState.Failed -> if (recording.toRecord) {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Failure(PendantProblem.RecordingUnconfirmed(isHere = true).means)
                Pill(PressWording.RESUME_RECORDING, primary = true) {
                    askedHere = true
                    app.store.pendant.recordingAsked.trySend(true)
                }
            }
        }
        RecordingState.Recording -> if (askedHere) {
            BasicText(
                PressWording.RECORDING_AGAIN,
                Modifier.semantics { liveRegion = LiveRegionMode.Polite },
                style = small(Brand.current.ok),
            )
        }
        RecordingState.Unknown -> Unit
    }
}

@Composable
private fun questionStyle() = LocalDesign.current.let {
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

/** An answer that ended, with its write receipt, owner reaction, Copy, Reply, Share and React under it (rows A078, A080, A259). */
@Composable
private fun SettledWords(
    entry: ThreadEntry,
    app: App,
    isNewest: Boolean,
    timeline: ThreadTimeline?,
    timelineIndex: Int,
) {
    val direct = remember(entry.peerDirect) { DirectAnswer.of(entry.peerDirect) }
    if (direct != null) return DirectAnswerRow(livesScene(app), direct, entry.at)
    entry.voiceExchange?.let { return VoiceExchangeRow(it, entry.answer.orEmpty()) }
    entry.hostUpdate?.let { return com.ericedouard.life.update.HostUpdateThreadRow(app, it.target) }
    val context = LocalContext.current
    val parts = remember(entry.answer) { AnswerPart.of(entry.answer.orEmpty()) }
    val words = remember(parts) { AnswerPart.plainText(parts) }
    val asked by remember(entry) { derivedStateOf { app.thread.questions(entry) } }
    val questionTurn = if (asked.isNotEmpty()) {
        QuestionTurn(
            asked = asked,
            workingState = { entryId ->
                val live = app.thread.live[entryId]
                val target = app.thread.entries.firstOrNull { it.id == entryId }
                val isWorking = app.thread.working?.id == entryId || live != null
                val line = if (showsCompactingLine(isWorking = isWorking, isCompacting = app.thread.isCompacting, live = live)) {
                    "Compacting…"
                } else {
                    live?.line ?: target?.progress?.let { stepLineText(it.verb, it.what) } ?: "Thinking…"
                }
                QuestionWorkingState(
                    line = line,
                    isCutOff = live?.isCutOff == true,
                    hasStreamedContent = live?.hasStreamedContent == true,
                )
            },
            hasReplyDirectlyBelow = hasReplyDirectlyBelow(asked, timeline, timelineIndex),
            onAnswer = { question, said -> app.thread.answerOpenQuestion(question, entry, said) },
            onReopen = { question -> app.thread.reopenQuestion(question, entry) },
            onWriteOwn = { question -> app.answerInOwnWords(entry, question) },
        )
    } else null
    var isReactOpen by remember { mutableStateOf(false) }
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        entry.memoryReceipt?.takeIf { !it.isEmpty }?.let { receipt ->
            WriteReceiptRow(
                receipt = receipt,
                instructions = app.store.instructions,
                api = app.store::api,
                isOutOfReach = app.thread.outOfReachSince != null,
                onToast = app.toasts::say,
                onOpenOwnWords = { id -> app.pages.open(OwnWordsPage(id)) },
                onOpenHistory = { app.openSettings(SettingsOpening(listOf(SettingsPath.History))) },
            )
        }
        AnswerParts(
            app, parts, say = if (isNewest) { said -> app.thread.ask(said, key = AskKey.tapped()) != null } else null,
            questions = questionTurn,
        )
        entry.ownerReaction?.let { mine ->
            BasicText(mine, style = body(Brand.current.ink))
        }
        UnderWords(Modifier.padding(top = 8.dp)) {
            if (words.isNotEmpty()) CopyButton(words, "Copy the answer")
            if (entry.entry != null) {
                IconButton({ app.reply(entry) }) {
                    Icon(painterResource(R.drawable.ic_reply), contentDescription = "Reply to this answer", modifier = Modifier.size(18.dp), tint = Brand.current.muted)
                }
            }
            if (words.isNotEmpty()) {
                IconButton({ shareAnswerText(context, words) }) {
                    Icon(painterResource(R.drawable.ic_share), contentDescription = "Share the answer", modifier = Modifier.size(18.dp), tint = Brand.current.muted)
                }
            }
            if (entry.entry != null) {
                Box {
                    IconButton({ isReactOpen = true }) {
                        Icon(painterResource(R.drawable.ic_react), contentDescription = "React to this answer", modifier = Modifier.size(18.dp), tint = Brand.current.muted)
                    }
                    DropdownMenu(isReactOpen, { isReactOpen = false }) {
                        Reaction.rating.forEach { reaction ->
                            DropdownMenuItem(
                                text = { Text(reaction.raw) },
                                onClick = {
                                    isReactOpen = false
                                    app.thread.react(entry.id, reaction.raw)
                                },
                            )
                        }
                    }
                }
            }
        }
    }
}

/** One exchange a live voice answered without asking Life: his heard words in his bubble, the voice's answer as Life's
 * ordinary text, and one quiet muted line beneath. No button, border, or color of its own; TalkBack reads the three in order. */
@Composable
private fun VoiceExchangeRow(exchange: VoiceExchange, answer: String) {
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
private fun CompactingLine() {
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

/** How an ask ended with no answer, and the way on: Life's own fix, Continue for one cut short, else the same words again. */
@Composable
private fun Ending(
    entry: ThreadEntry,
    app: App,
    isLatest: Boolean,
    voiceClip: VoiceClip? = null,
    voicePairingId: String? = null,
    isVoiceConfirmed: Boolean = false,
    onVoiceConfirmFinished: (OwnerVoiceRecovery.ConfirmState) -> Unit = {},
) {
    if (entry.phase == ThreadEntry.Phase.Stopped) return QuietNote("Stopped")
    if (entry.phase != ThreadEntry.Phase.Failed) return
    if (entry.words.isBlank() && HeyLifeCueRouter.isCalmWakeDismissal(entry.failure)) {
        return QuietNote(entry.failure)
    }
    Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
        val hasVoiceStep = entry.isVoiceUnverified && isLatest && !isVoiceConfirmed && (voiceClip == null || voicePairingId == null)
        if (hasVoiceStep) {
            VoiceForFailedAsk(app, entry)
        } else if (isVoiceConfirmed) {
            BasicText(entry.failure, style = body(Brand.current.ink))
            OwnerVoiceAddedLine()
        } else if (voiceClip != null && voicePairingId != null) {
            BasicText(entry.failure, style = body(Brand.current.ink))
            OwnerVoiceConfirmControl(
                clip = voiceClip,
                playback = app.store.playback,
                currentVoicePairingId = app.store::currentVoicePairingId,
                ownerVoiceFor = app.store::ownerVoiceFor,
                voicePairingId = voicePairingId,
                confirm = { app.thread.confirmVoice(entry.id, it.start, it.end) },
                onConfirmFinished = onVoiceConfirmFinished,
            )
        } else if (entry.spokenTurn != null || entry.isVoiceUnverified) {
            BasicText(entry.failure, style = body(Brand.current.ink))
        } else if (entry.action != FailureAction.SIGN_IN && !(isLatest && FailedAskSetupStep.isFor(entry, isLatest))) {
            Failure(entry.failure)
        }
        when {
            hasVoiceStep -> {}
            isVoiceConfirmed || (voiceClip != null && voicePairingId != null) || entry.spokenTurn != null -> {}
            FailedAskSetupStep.isFor(entry, isLatest) ->
                if (isLatest) SetupForFailedAsk(app.store.settingsModel, entry, app::openAskLifeSetup) { AskAgain(app, entry) }
            entry.action == FailureAction.AGENTS_SETTINGS -> Pill("Settings › AI usage", primary = false) {
                app.openSettings(SettingsOpening(listOf(SettingsPath.Area(SettingsArea.AiUsage))))
            }
            entry.action == FailureAction.AI_ACCOUNTS || entry.action == FailureAction.SIGN_IN -> AccountForFailedAsk(app, entry, isLatest)
            isLatest -> AskAgain(app, entry)
        }
    }
}

/** The way to the AI account a failed ask needs, then the same ask again, on his tap alone. */
@Composable
private fun AccountForFailedAsk(app: App, entry: ThreadEntry, isLatest: Boolean) {
    val settings = app.store.settingsModel
    val scope = rememberCoroutineScope()
    val status = settings.view?.macStep("agents")?.status
    var wasMissing by rememberSaveable(entry.id) { mutableStateOf(false) }
    var isSigningIn by remember(entry.id) { mutableStateOf(false) }
    val step = FailedAskAccountStep.of(entry, status, wasMissing, isLatest)
    val computer = if (entry.action == FailureAction.SIGN_IN) "Sign in on your computer" else "AI accounts on your computer"
    if (isLatest) WhileInFront { settings.refresh() }
    LaunchedEffect(step) { if (step == FailedAskAccountStep.SignInHere) wasMissing = true }
    if (entry.action == FailureAction.SIGN_IN) {
        StepWords(step.words, entry.failure, if (step == FailedAskAccountStep.Repaired) Brand.current.ink else Brand.current.flag)
    }
    Box {
        // The longest label holds the row's room, so a late read moves nothing at any text size.
        Pill(computer, primary = false, Modifier.keepsRoomOnly(true)) {}
        when (step) {
            FailedAskAccountStep.SignInHere -> Pill("Sign in", primary = false) { isSigningIn = true }
            FailedAskAccountStep.AtComputer -> Pill(computer, primary = false, onClick = app::openAccountsOnComputer)
            FailedAskAccountStep.Repaired -> AskAgain(app, entry)
        }
    }
    if (isSigningIn) {
        AiSignInSheet(app) {
            isSigningIn = false
            scope.launch { settings.refresh() }
        }
    }
}

/**
 * Why Life refused an ask it could not tell was his. Record your voice while his computer says it knows none, then his words
 * to read and ask again. Any other state, or a failed read, offers nothing.
 */
@Composable
private fun VoiceForFailedAsk(app: App, entry: ThreadEntry) {
    val pairing by app.store.voicePairingIdFlow.collectAsStateWithLifecycle()
    if (pairing != null) WhileInFront { app.voice.readStatus() }
    val status = app.voice.status.takeIf { pairing != null }
    var wasMissing by rememberSaveable(entry.id) { mutableStateOf(false) }
    val canRecord = OwnerVoiceRecovery.canRecordMissingVoice(entry.isVoiceUnverified, status)
    LaunchedEffect(canRecord) { if (canRecord) wasMissing = true }
    VoiceStepRoom(entry.failure, OwnerVoiceRecovery.missingVoiceMessage(entry.isVoiceUnverified, status, wasMissing)) {
        when {
            canRecord -> Pill("Record your voice", primary = false) { app.pages.open(RecordVoicePage(VoiceSampleMode.Phrase, pairing)) }
            // With a turn to confirm, "That was me" may still come in this place (`OwnerVoiceConfirmControl`).
            status?.state == OwnerVoiceStatus.State.Ready && (wasMissing || entry.spokenTurn == null) -> AskAgain(app, entry)
        }
    }
}

/**
 * Why Life refused (`why`), or what he can do `now`, and the `step` right under those words. The tallest words that can stand
 * here and a step under them keep their room, so a late read moves nothing below.
 */
@Composable
internal fun VoiceStepRoom(why: String, now: String?, step: @Composable () -> Unit) = Box {
    Column(Modifier.keepsRoomOnly(true), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Box {
            for (words in listOf(why, OwnerVoiceRecovery.RECORD_MESSAGE, OwnerVoiceRecovery.KNOWN_MESSAGE)) {
                BasicText(words, style = body(Brand.current.ink))
            }
        }
        Pill("Record your voice", primary = false) {}
    }
    Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
        BasicText(now ?: why, Modifier.semantics { liveRegion = LiveRegionMode.Polite }, style = body(Brand.current.ink))
        step()
    }
}

/** Continue for an ask cut short, else the same words again, or in the field to read first. */
@Composable
private fun AskAgain(app: App, entry: ThreadEntry) {
    when (entry.again) {
        ThreadEntry.Again.Continue -> Pill("Continue", primary = false) { app.thread.continueAsk(entry.id) }
        ThreadEntry.Again.TryAgain -> Pill("Try again", primary = false) { app.thread.askAgain(entry.id) }
        ThreadEntry.Again.Edit -> Pill("Edit and ask again", primary = false) { app.write(entry.words) }
        null -> {}
    }
}

/** What he can do now in place of why Life refused (`why`). Its room and that of any words to come `later` are kept: a
 * late read moves nothing. */
@Composable
internal fun StepWords(now: String?, why: String, color: Color, later: Set<String> = emptySet()) = Box {
    for (words in later + why) BasicText(words, Modifier.keepsRoomOnly(true), style = body(color))
    BasicText(now ?: why, Modifier.semantics { liveRegion = LiveRegionMode.Polite }, style = body(color))
}

@Composable
private fun Failure(why: String) = BasicText(why, Modifier.semantics { liveRegion = LiveRegionMode.Polite }, style = body(Brand.current.flag))

/** Work an agent took over: what it does, how far it is, and Undo while under way. A tap opens its matter. */
@Composable
private fun HandedRows(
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
