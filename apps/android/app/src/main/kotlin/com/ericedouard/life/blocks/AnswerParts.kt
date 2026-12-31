package com.ericedouard.life.blocks

import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.Uri
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.ericedouard.life.App
import com.ericedouard.life.R
import com.ericedouard.life.files.FilePage
import com.ericedouard.life.files.SentFiles
import com.ericedouard.life.people.PicturesBlock
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.ChoiceCheckbox
import com.ericedouard.life.ui.ConfirmPill
import com.ericedouard.life.ui.CopyButton
import com.ericedouard.life.ui.MIN_TOUCH_TARGET_DP
import com.ericedouard.life.ui.PICK_ONE_OR_MORE
import com.ericedouard.life.ui.Panel
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.heading
import com.ericedouard.life.ui.isLargeText
import com.ericedouard.life.ui.small
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** What Life says: its Markdown and, between, its own blocks. `say` sends what he taps as his words, true once it is an ask;
 * null anywhere but under the latest answer: its people still show. `questions` answers its question block; null once none wait. */
@Composable
fun AnswerParts(
    app: App,
    parts: List<AnswerPart>,
    say: ((String) -> Boolean)?,
    questions: QuestionTurn? = null,
) {
    if (parts.isEmpty()) return
    Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
        for (part in parts) when (part) {
            is AnswerPart.Words -> {
                AnswerWords(app, part.markdown)
                com.ericedouard.life.settings.InlineCodes(app.codes, app.codes.cited(part.markdown)) { app.openFromWords(it) }
            }
            is AnswerPart.Block -> when (val block = part.block) {
                is LifeBlock.Contact -> ContactBlock(block, app.toasts::say)
                is LifeBlock.Files -> Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    for (file in block.files) SentFiles(listOf(file), app.tray::onPhone, open = { app.pages.open(FilePage(it)) })
                }
                is LifeBlock.Links -> Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    for (link in block.links) LinkCard(link.url, title = link.title, keyFact = link.keyFact, line = link.line)
                }
                is LifeBlock.Place -> PlaceBlock(block, app.toasts::say)
                is LifeBlock.Question -> QuestionsBlock(block, questions)
                is LifeBlock.Visual -> SealedVisualBlock(app, block)
                is LifeBlock.Items -> ItemsBlock(app, block.refs)
                is LifeBlock.Pictures -> PicturesBlock(app, block.refs)
                is LifeBlock.Settings -> SettingsAnswerBlock(app, block)
            }
        }
    }
}

/** One or several phone contacts he can call or copy. */
@Composable
private fun ContactBlock(block: LifeBlock.Contact, tell: (String) -> Unit) {
    val context = LocalContext.current
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        for (contact in block.contacts) Panel {
            Column(Modifier.semantics(mergeDescendants = true) {}, Arrangement.spacedBy(4.dp)) {
                BasicText(contact.name, style = heading(Brand.current.ink))
                BasicText(contact.number, style = body(Brand.current.muted))
            }
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                Pill("Call", primary = false) {
                    try {
                        context.startActivity(Intent(Intent.ACTION_DIAL, Uri.parse("tel:" + Uri.encode(contact.number))))
                    } catch (_: ActivityNotFoundException) {
                        tell("No phone app on this phone.")
                    }
                }
                CopyButton(contact.number, "Copy the number")
            }
        }
    }
}

/** A place, opened in the maps app he picks: Android asks which. */
@Composable
private fun PlaceBlock(place: LifeBlock.Place, tell: (String) -> Unit) {
    val context = LocalContext.current
    Panel {
        Column(Modifier.semantics(mergeDescendants = true) {}, Arrangement.spacedBy(4.dp)) {
            BasicText(place.name, style = heading(Brand.current.ink))
            BasicText(place.address, style = body(Brand.current.muted))
        }
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
            Pill("Open in Maps", primary = false) {
                try {
                    context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse("geo:0,0?q=" + Uri.encode("${place.name}, ${place.address}"))))
                } catch (_: ActivityNotFoundException) {
                    tell("No maps app on this phone.")
                }
            }
            CopyButton("${place.name}\n${place.address}", "Copy the address")
        }
    }
}

/** Life's 1–4 interactive questions inside an answer (mirrors iOS `QuestionsBlock.swift`): one question open at a time,
 * advancing cleanly as each is answered, answered summary lines with per-question "Change", "Something else" handoff to
 * the composer, and live working state on tapped answers while Life is responding. */
@Composable
private fun QuestionsBlock(block: LifeBlock.Question, turn: QuestionTurn?) {
    if (turn == null || turn.asked.isEmpty()) {
        block.words?.let { BasicText(it, style = body(Brand.current.ink)) }
        return
    }
    val brand = Brand.current
    val haptics = LocalHapticFeedback.current
    val scope = rememberCoroutineScope()
    val currentTurn by rememberUpdatedState(turn)
    var state by remember { mutableStateOf(QuestionsViewState()) }
    var ticked by remember { mutableStateOf<Map<Int, Set<String>>>(emptyMap()) }
    var previousAsked by remember { mutableStateOf(turn.asked) }

    LaunchedEffect(turn.asked) {
        val newlyAnswered = turn.asked.firstOrNull { item ->
            item.state is AskedQuestion.State.Answered &&
                previousAsked.firstOrNull { it.id == item.id }?.state != item.state
        }
        previousAsked = turn.asked
        if (newlyAnswered != null && newlyAnswered.id != state.filled?.question) {
            if (turn.asked.none { it.state == AskedQuestion.State.Open }) {
                haptics.performHapticFeedback(HapticFeedbackType.Confirm)
            }
            ticked = ticked - newlyAnswered.id
            state = state.onAnswered(newlyAnswered.id)
        }
    }

    val waiting = turn.asked.filter { it.state == AskedQuestion.State.Open }
    val current = state.currentQuestion(turn.asked)
    val changeable = state.changeableQuestion(turn.asked)
    val inlineWorkingId = state.inlineWorkingQuestionId(
        turn.asked,
        hasWorkingState = turn.workingState != null,
        hasReplyDirectlyBelow = turn.hasReplyDirectlyBelow,
    )

    fun choose(answer: String, asked: AskedQuestion) {
        if (state.filled != null) return
        state = state.copy(filled = QuestionsViewState.Pick(asked.id, answer))
        if (waiting.size > 1) haptics.performHapticFeedback(HapticFeedbackType.SegmentTick)
        turn.onAnswer(asked.id, answer)
        scope.launch {
            delay(FOLD_AFTER_MS)
            if (currentTurn.asked.none { it.state == AskedQuestion.State.Open }) {
                haptics.performHapticFeedback(HapticFeedbackType.Confirm)
            }
            ticked = ticked - asked.id
            state = state.onAnswered(asked.id)
        }
    }

    Column(Modifier.fillMaxWidth()) {
        for (asked in turn.asked) {
            if (asked.id == current) {
                OpenQuestion(
                    asked = asked,
                    filled = state.filled,
                    ticked = ticked[asked.id] ?: asked.question.ticked(asked.picked.orEmpty()),
                    onToggleTick = { answer ->
                        val existing = ticked[asked.id] ?: asked.question.ticked(asked.picked.orEmpty())
                        ticked = ticked + (asked.id to if (answer in existing) existing - answer else existing + answer)
                        haptics.performHapticFeedback(HapticFeedbackType.SegmentTick)
                    },
                    onChoose = { answer -> choose(answer, asked) },
                    onPlainOrConfirm = { words -> turn.onAnswer(asked.id, words) },
                    onWriteOwn = { turn.onWriteOwn(asked.id) },
                )
            } else {
                when (val s = asked.state) {
                    AskedQuestion.State.Open -> ClosedQuestion(asked) { state = state.onOpen(asked.id) }
                    is AskedQuestion.State.Answered -> {
                        val isSummary = !asked.isAlone && waiting.isEmpty()
                        val leadingInset = if (isLargeText) 0.dp else (if (isSummary) 15.dp else 18.dp) + 10.dp
                        Column(Modifier.fillMaxWidth()) {
                            AnsweredLine(
                                asked = asked,
                                words = s.words,
                                act = "Change",
                                isActShown = asked.id == changeable,
                                isSummary = isSummary,
                                isAllAnswered = waiting.isEmpty(),
                                workingState = turn.workingState,
                                onClick = {
                                    turn.onReopen(asked.id)
                                    state = state.onOpen(asked.id)
                                },
                            )
                            val delivery = asked.delivery
                            if (asked.id == inlineWorkingId && delivery is AskedQuestion.Delivery.Working && turn.workingState != null) {
                                QuestionWorkingLine(
                                    entryId = delivery.entryId,
                                    workingState = turn.workingState,
                                    hidesOnStreamedContent = turn.hasReplyDirectlyBelow,
                                    leadingInset = leadingInset,
                                )
                            } else if (delivery == AskedQuestion.Delivery.Waiting && (waiting.isNotEmpty() || !turn.hasReplyDirectlyBelow)) {
                                BasicText(
                                    "Waiting for your computer",
                                    Modifier.padding(start = leadingInset, bottom = 6.dp),
                                    style = small(brand.muted),
                                )
                            }
                        }
                    }
                    is AskedQuestion.State.Settled -> {
                        val isSummary = !asked.isAlone && waiting.isEmpty()
                        AnsweredLine(
                            asked = asked,
                            words = s.how ?: "No longer needed",
                            act = "Not right?",
                            isActShown = true,
                            isSummary = isSummary,
                            isAllAnswered = waiting.isEmpty(),
                            workingState = turn.workingState,
                            onClick = {
                                turn.onReopen(asked.id)
                                state = state.onOpen(asked.id)
                            },
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun OpenQuestion(
    asked: AskedQuestion,
    filled: QuestionsViewState.Pick?,
    ticked: Set<String>,
    onToggleTick: (String) -> Unit,
    onChoose: (String) -> Unit,
    onPlainOrConfirm: (String) -> Unit,
    onWriteOwn: () -> Unit,
) {
    val brand = Brand.current
    val question = asked.question
    val (likelier, others) = question.answers.partition { it.answer == question.recommended }
    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        question.question?.let {
            BasicText(
                it,
                Modifier.padding(vertical = 4.dp).semantics { heading() },
                style = heading(brand.ink),
            )
        }
        if (question.isPlain) {
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                for (answer in others + likelier) {
                    Pill(answer.answer, primary = answer in likelier) { onPlainOrConfirm(answer.answer) }
                }
            }
        } else {
            val ordered = likelier + others
            if (question.isSeveral) {
                BasicText(PICK_ONE_OR_MORE, style = small(brand.muted))
                for (answer in ordered) {
                    val isOn = answer.answer in ticked
                    Row(
                        Modifier.fillMaxWidth().clip(RoundedCornerShape(Brand.block))
                            .background(if (isOn) brand.glass else brand.wash)
                            .clickable(role = Role.Checkbox) { onToggleTick(answer.answer) }
                            .semantics { selected = isOn }
                            .heightIn(min = MIN_TOUCH_TARGET_DP.dp)
                            .padding(horizontal = 14.dp, vertical = 12.dp),
                        horizontalArrangement = Arrangement.spacedBy(12.dp),
                        verticalAlignment = Alignment.Top,
                    ) {
                        ChoiceCheckbox(isOn = isOn, modifier = Modifier.padding(top = 1.dp))
                        AnswerOptionWords(answer, isRecommended = answer.answer == question.recommended, modifier = Modifier.weight(1f))
                    }
                }
            } else {
                for (answer in ordered) {
                    val isOn = filled?.let { it.question == asked.id && it.answer == answer.answer }
                        ?: (asked.picked == answer.answer)
                    SingleChoiceCard(
                        answer = answer,
                        isRecommended = answer.answer == question.recommended,
                        isOn = isOn,
                        onClick = { onChoose(answer.answer) },
                    )
                }
            }
            LastQuestionRow(
                isSeveral = question.isSeveral,
                ticked = ticked,
                onWriteOwn = onWriteOwn,
                onConfirm = { words -> onPlainOrConfirm(words) },
                formatTicked = question::words,
            )
        }
    }
}

/** One-tap single-choice card with optional explanation and trailing chevron that flashes a sage tick on tap. */
@Composable
private fun SingleChoiceCard(
    answer: LifeBlock.Question.Answer,
    isRecommended: Boolean,
    isOn: Boolean,
    onClick: () -> Unit,
) {
    val brand = Brand.current
    Row(
        Modifier.fillMaxWidth().clip(RoundedCornerShape(Brand.block))
            .background(if (isOn) brand.glass else brand.tint)
            .clickable(role = Role.Button, onClick = onClick)
            .semantics { selected = isOn }
            .heightIn(min = MIN_TOUCH_TARGET_DP.dp)
            .padding(horizontal = 14.dp, vertical = 12.dp),
        horizontalArrangement = Arrangement.spacedBy(12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        AnswerOptionWords(answer, isRecommended = isRecommended, modifier = Modifier.weight(1f))
        if (isOn) {
            Icon(
                painterResource(R.drawable.ic_tick),
                contentDescription = null,
                tint = brand.ok,
                modifier = Modifier.size(16.dp),
            )
        } else {
            Icon(
                painterResource(R.drawable.ic_back),
                contentDescription = null,
                tint = brand.muted,
                modifier = Modifier.size(14.dp).rotate(180f),
            )
        }
    }
}

@Composable
private fun AnswerOptionWords(
    answer: LifeBlock.Question.Answer,
    isRecommended: Boolean,
    modifier: Modifier = Modifier,
) {
    val brand = Brand.current
    Column(modifier, verticalArrangement = Arrangement.spacedBy(2.dp)) {
        if (isLargeText) {
            BasicText(answer.answer, style = heading(brand.ink))
            if (isRecommended) BasicText("Suggested", style = small(brand.ai))
        } else {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                BasicText(answer.answer, Modifier.weight(1f, fill = false), style = heading(brand.ink))
                if (isRecommended) BasicText("Suggested", style = small(brand.ai))
            }
        }
        answer.why?.let { BasicText(it, style = small(brand.muted)) }
    }
}

/** "Something else" handoff to composer, paired with None-of-these / Confirm for multi-choice questions. */
@Composable
private fun LastQuestionRow(
    isSeveral: Boolean,
    ticked: Set<String>,
    onWriteOwn: () -> Unit,
    onConfirm: (String) -> Unit,
    formatTicked: (Set<String>) -> String,
) {
    val brand = Brand.current
    val writeOwnButton = @Composable {
        Row(
            Modifier.clip(RoundedCornerShape(Brand.control))
                .clickable(role = Role.Button, onClick = onWriteOwn)
                .heightIn(min = MIN_TOUCH_TARGET_DP.dp)
                .padding(horizontal = 14.dp),
            horizontalArrangement = Arrangement.spacedBy(10.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Icon(painterResource(R.drawable.ic_pencil), contentDescription = null, tint = brand.muted, modifier = Modifier.size(16.dp))
            BasicText("Something else", style = body(brand.muted))
        }
    }
    val confirmButton = @Composable {
        if (ticked.isEmpty()) {
            Pill("None of these", primary = false) { onConfirm("None of these") }
        } else {
            ConfirmPill(count = ticked.size) { onConfirm(formatTicked(ticked)) }
        }
    }
    if (isLargeText) {
        Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            writeOwnButton()
            if (isSeveral) confirmButton()
        }
    } else {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            writeOwnButton()
            if (isSeveral) {
                Spacer(Modifier.weight(1f))
                confirmButton()
            }
        }
    }
}

/** A waiting question not currently open: tapping opens it. */
@Composable
private fun ClosedQuestion(asked: AskedQuestion, onOpen: () -> Unit) {
    val brand = Brand.current
    Row(
        Modifier.fillMaxWidth().clip(RoundedCornerShape(Brand.control))
            .clickable(role = Role.Button, onClickLabel = "Open this question", onClick = onOpen)
            .heightIn(min = MIN_TOUCH_TARGET_DP.dp)
            .padding(vertical = 8.dp),
        horizontalArrangement = Arrangement.spacedBy(10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        BasicText(asked.question.question.orEmpty(), Modifier.weight(1f), style = body(brand.muted))
        Icon(painterResource(R.drawable.ic_chevron_down), contentDescription = null, tint = brand.muted, modifier = Modifier.size(16.dp))
    }
}

/** An answered or settled question line: delivery mark, optional question name, answer words, and "Change" / "Not right?". */
@Composable
private fun AnsweredLine(
    asked: AskedQuestion,
    words: String,
    act: String,
    isActShown: Boolean,
    isSummary: Boolean,
    isAllAnswered: Boolean,
    workingState: ((String) -> QuestionWorkingState)?,
    onClick: () -> Unit,
) {
    val brand = Brand.current
    val spokenLabel = listOfNotNull(asked.question.name, words).joinToString(", ")
    val actionLabel = if (act != "Change") "Open again" else "Change your answer"
    val rowModifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(Brand.control))
        .clickable(role = Role.Button, onClickLabel = actionLabel, onClick = onClick)
        .semantics(mergeDescendants = true) { contentDescription = spokenLabel }
        .then(if (isSummary) Modifier else Modifier.heightIn(min = MIN_TOUCH_TARGET_DP.dp))
        .padding(vertical = if (isSummary) 4.dp else 10.dp)

    if (isLargeText) {
        Column(rowModifier, verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Row(horizontalArrangement = Arrangement.spacedBy(10.dp), verticalAlignment = Alignment.CenterVertically) {
                QuestionDeliveryMark(asked.delivery, isSummary, workingState)
                if (!asked.isAlone) asked.question.name?.let { BasicText(it, style = small(brand.muted)) }
            }
            BasicText(words, style = if (isSummary) body(brand.ink) else heading(brand.ink))
            if (isActShown) BasicText(act, style = small(brand.muted))
        }
    } else {
        Row(rowModifier, horizontalArrangement = Arrangement.spacedBy(10.dp), verticalAlignment = Alignment.CenterVertically) {
            QuestionDeliveryMark(asked.delivery, isSummary, workingState)
            if (!asked.isAlone) {
                asked.question.name?.let { name ->
                    BasicText(
                        name,
                        Modifier.width(72.dp),
                        style = if (isAllAnswered) small(brand.muted) else body(brand.muted),
                    )
                }
            }
            BasicText(words, Modifier.weight(1f), style = if (isSummary) body(brand.ink) else heading(brand.ink))
            if (isActShown) BasicText(act, style = small(brand.muted))
        }
    }
}

@Composable
private fun QuestionDeliveryMark(
    delivery: AskedQuestion.Delivery,
    isSummary: Boolean,
    workingState: ((String) -> QuestionWorkingState)?,
) {
    val brand = Brand.current
    val boxSize = if (isSummary) 15.dp else 18.dp
    val statusSize = if (isSummary) 14.dp else 16.dp
    Box(Modifier.size(boxSize), contentAlignment = Alignment.Center) {
        when (delivery) {
            AskedQuestion.Delivery.Settled ->
                Icon(painterResource(R.drawable.ic_tick), contentDescription = null, tint = brand.ok, modifier = Modifier.size(boxSize))
            is AskedQuestion.Delivery.Working -> {
                if (workingState?.invoke(delivery.entryId)?.isCutOff == true) {
                    Icon(painterResource(R.drawable.ic_clock), contentDescription = null, tint = brand.muted, modifier = Modifier.size(statusSize))
                } else {
                    CircularProgressIndicator(Modifier.size(statusSize), color = brand.muted, strokeWidth = 2.dp)
                }
            }
            AskedQuestion.Delivery.Waiting ->
                Icon(painterResource(R.drawable.ic_clock), contentDescription = null, tint = brand.muted, modifier = Modifier.size(statusSize))
            AskedQuestion.Delivery.Failed ->
                Icon(painterResource(R.drawable.ic_close), contentDescription = null, tint = brand.muted, modifier = Modifier.size(statusSize))
        }
    }
}

/** Inline live working step directly under a tapped question answer while another question stays open
 * or when the reply turn sits further down the thread. */
@Composable
private fun QuestionWorkingLine(
    entryId: String,
    workingState: (String) -> QuestionWorkingState,
    hidesOnStreamedContent: Boolean,
    leadingInset: Dp,
) {
    val status = workingState(entryId)
    if (hidesOnStreamedContent && status.hasStreamedContent) return
    BasicText(
        status.line,
        Modifier.padding(start = leadingInset, bottom = 6.dp).semantics { liveRegion = LiveRegionMode.Polite },
        style = small(Brand.current.muted),
    )
}

private const val FOLD_AFTER_MS = 340L
