package com.ericedouard.life.cards

import androidx.compose.foundation.LocalIndication
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.ericedouard.life.answers.ActionState
import com.ericedouard.life.answers.AnswerRequest
import com.ericedouard.life.answers.AnswerResult
import com.ericedouard.life.answers.Answers
import com.ericedouard.life.answers.DraftAnswers
import com.ericedouard.life.answers.HisClock
import com.ericedouard.life.answers.RequestForOwner
import com.ericedouard.life.answers.RequestForOwner.Option
import com.ericedouard.life.answers.RequestThreadItem
import com.ericedouard.life.answers.answer
import com.ericedouard.life.answers.effect
import com.ericedouard.life.answers.isAboutWho
import com.ericedouard.life.answers.isProofBlocked
import com.ericedouard.life.answers.isSentInPart
import com.ericedouard.life.answers.laterEffect
import com.ericedouard.life.answers.takesSomethingElse
import com.ericedouard.life.answers.unavailableProofReason
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.ChoiceCheckbox
import com.ericedouard.life.ui.ConfirmPill
import com.ericedouard.life.ui.MIN_TOUCH_TARGET_DP
import com.ericedouard.life.ui.PICK_ONE_OR_MORE
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.heading
import com.ericedouard.life.ui.isLargeText
import com.ericedouard.life.ui.keepsRoomOnly
import com.ericedouard.life.ui.small
import com.ericedouard.life.ui.springPress
import java.time.Instant

@Composable
internal fun RequestCardMultiSelectOptions(
    ask: RequestThreadItem,
    card: RequestForOwner,
    answers: Answers,
    cardNow: () -> RequestForOwner?,
    state: ActionState?,
    offered: List<Option>,
    isOutOfReach: Boolean,
    failedReviewFileIDs: Set<String>,
    activeLoadedReviewIDs: Set<String>?,
    isAnyBusy: Boolean,
    isAnyConfirmed: Boolean,
    activeTappedId: String?,
    isStillWorking: Boolean,
    now: Instant,
    clock: HisClock,
    label: (Option) -> String,
    busyStatusFor: (Option) -> String?,
    confirmedLabelFor: (Option) -> String?,
    isHiddenOption: (String) -> Boolean,
    onTicksChanged: (Boolean) -> Unit,
    onTappedId: (String?) -> Unit,
    onSubmitted: (() -> Unit)?,
    tap: (Option) -> Unit,
    somethingElse: @Composable () -> Unit,
) {
    val brand = Brand.current
    val rows = card.multiSelectRows(isOutOfReach, failedReviewFileIDs, activeLoadedReviewIDs)
    var ticked by remember(ask.ref, card.cardVersion) { mutableStateOf(card.initialTicks(rows)) }
    LaunchedEffect(ticked) { onTicksChanged(ticked.isNotEmpty()) }
    val plainNos = offered.filter { it.plainNo }
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        BasicText(PICK_ONE_OR_MORE, style = small(brand.muted))
        rows.forEach { option ->
            val isOn = option.id in ticked
            val effect = card.effect(option, now, clock)
            val rowInteraction = remember(option.id) { MutableInteractionSource() }
            val rowEnabled = state?.isRunning != true
            Row(
                Modifier.fillMaxWidth()
                    .springPress(rowInteraction, enabled = rowEnabled, pressedScale = 0.98f)
                    .clip(RoundedCornerShape(Brand.block))
                    .background(if (isOn) brand.glass else brand.wash)
                    .clickable(
                        interactionSource = rowInteraction,
                        indication = LocalIndication.current,
                        enabled = rowEnabled,
                        role = Role.Checkbox,
                    ) {
                        ticked = if (isOn) ticked - option.id else ticked + option.id
                    }
                    .semantics { selected = isOn }
                    .heightIn(min = MIN_TOUCH_TARGET_DP.dp)
                    .padding(horizontal = 14.dp, vertical = 12.dp),
                horizontalArrangement = Arrangement.spacedBy(12.dp),
                verticalAlignment = Alignment.Top,
            ) {
                ChoiceCheckbox(isOn = isOn, modifier = Modifier.padding(top = 1.dp))
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                        BasicText(option.label, Modifier.weight(1f, fill = false), style = heading(brand.ink))
                        if (option.id == card.recommended) BasicText("Suggested", style = small(brand.ai))
                    }
                    effect?.let { BasicText(it, style = small(brand.muted)) }
                }
            }
        }
    }
    val isDoneBusy = isAnyBusy && activeTappedId == MULTI_SELECT_DONE_ID
    val isDoneConfirmed = isAnyConfirmed && activeTappedId == MULTI_SELECT_DONE_ID
    val doneEnabled = ticked.isNotEmpty() && state?.isRunning != true &&
        card.unavailableProofReason(ticked, failedReviewFileIDs) == null &&
        card.options.none { it.id in ticked && card.isProofBlocked(it, failedReviewFileIDs, activeLoadedReviewIDs) }
    ConfirmPill(
        count = ticked.size,
        enabled = doneEnabled,
        isBusy = isDoneBusy,
        busyStatus = if (isDoneBusy && isStillWorking) "Still working" else null,
        isConfirmed = isDoneConfirmed,
        modifier = Modifier.fillMaxWidth(),
    ) {
        if (doneEnabled) card.answer(ticked)?.let {
            onTappedId(MULTI_SELECT_DONE_ID)
            if (answers.answer(it, card, DRAWN_DRAFT_FIELDS, cardNow, failedReviewFileIDs, activeLoadedReviewIDs) != null) onSubmitted?.invoke()
            else onTappedId(null)
        }
    }
    if (plainNos.isNotEmpty() || card.takesSomethingElse) {
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            plainNos.forEach { option ->
                OptionWithEffect(
                    card, option, answers, label(option),
                    isBusy = isAnyBusy && activeTappedId == option.id,
                    busyStatus = busyStatusFor(option),
                    confirmedLabel = confirmedLabelFor(option),
                    isHidden = isHiddenOption(option.id),
                    now, clock,
                ) { tap(option) }
            }
            somethingElse()
        }
    }
}

@Composable
internal fun RequestCardSingleSelectOptions(
    ask: RequestThreadItem,
    card: RequestForOwner,
    answers: Answers,
    state: ActionState?,
    given: AnswerRequest?,
    mainOptions: List<Option>,
    failedReviewFileIDs: Set<String>,
    activeLoadedReviewIDs: Set<String>?,
    activeComposerOption: String?,
    isAnyBusy: Boolean,
    isAnyConfirmed: Boolean,
    activeTappedId: String?,
    now: Instant,
    clock: HisClock,
    label: (Option) -> String,
    busyStatusFor: (Option) -> String?,
    confirmedLabelFor: (Option) -> String?,
    isHiddenOption: (String) -> Boolean,
    optionAlpha: (Option) -> Float,
    tap: (Option) -> Unit,
    somethingElse: @Composable () -> Unit,
) {
    val brand = Brand.current
    val recommended = card.primaryOption(failedReviewFileIDs, activeLoadedReviewIDs)?.takeIf { it in mainOptions }
    val others = mainOptions.filter { it != recommended }
    if (card.isReplyToALife) {
        recommended?.let {
            OptionButton(
                label(it), isPrimary = true,
                isBusy = isAnyBusy && activeTappedId == it.id,
                busyStatus = busyStatusFor(it),
                confirmedLabel = confirmedLabelFor(it),
                isHidden = isHiddenOption(it.id),
                Modifier.fillMaxWidth().alpha(optionAlpha(it)),
            ) { tap(it) }
        }
        val back = card.laterEffect(now, clock)?.takeIf { card.remainderOf == null && !card.isSentInPart(state, given) }
        val rest = @Composable { width: Modifier ->
            others.forEach {
                OptionButton(
                    label(it), isPrimary = false,
                    isBusy = isAnyBusy && activeTappedId == it.id,
                    busyStatus = busyStatusFor(it),
                    confirmedLabel = confirmedLabelFor(it),
                    isHidden = isHiddenOption(it.id),
                    width,
                ) { tap(it) }
            }
            if (back != null) Pill("Later", primary = false, width.alpha(if (isAnyBusy || isAnyConfirmed) 0f else 1f)) {
                if (!isAnyBusy && !isAnyConfirmed) answers.tell(AnswerRequest.later(ask.ref))
            }
        }
        if (isLargeText) Column(verticalArrangement = Arrangement.spacedBy(8.dp)) { rest(Modifier.fillMaxWidth()) }
        else Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) { rest(Modifier.weight(1f)) }
        back?.let { BasicText(it, Modifier.alpha(if (isAnyBusy || isAnyConfirmed) 0f else 1f), style = small(brand.muted)) }
    } else if (!card.takesSomethingElse && isYesNoRow(mainOptions, card.multiSelect)) {
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            mainOptions.forEach { option ->
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    OptionButton(
                        label(option), isPrimary = if (activeComposerOption != null) activeComposerOption == option.id else option == recommended,
                        isBusy = isAnyBusy && activeTappedId == option.id,
                        busyStatus = busyStatusFor(option),
                        confirmedLabel = confirmedLabelFor(option),
                        isHidden = isHiddenOption(option.id),
                        Modifier.fillMaxWidth().alpha(optionAlpha(option)),
                    ) { tap(option) }
                    OptionEffect(card, option, answers, now, clock, isHidden = isAnyBusy || isAnyConfirmed)
                }
            }
        }
    } else {
        recommended?.let { option ->
            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                OptionButton(
                    label(option), isPrimary = activeComposerOption == null || activeComposerOption == option.id,
                    isBusy = isAnyBusy && activeTappedId == option.id,
                    busyStatus = busyStatusFor(option),
                    confirmedLabel = confirmedLabelFor(option),
                    isHidden = isHiddenOption(option.id),
                    Modifier.fillMaxWidth().alpha(optionAlpha(option)),
                ) { tap(option) }
                OptionEffect(card, option, answers, now, clock, isHidden = isAnyBusy || isAnyConfirmed)
            }
        }
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            others.forEach { option ->
                OptionWithEffect(
                    card, option, answers, label(option),
                    isBusy = isAnyBusy && activeTappedId == option.id,
                    busyStatus = busyStatusFor(option),
                    confirmedLabel = confirmedLabelFor(option),
                    isHidden = isHiddenOption(option.id),
                    now, clock, Modifier.alpha(optionAlpha(option)),
                    isPrimary = activeComposerOption == option.id,
                ) { tap(option) }
            }
            somethingElse()
        }
    }
}

@Composable
internal fun RequestCardFooterRow(
    ask: RequestThreadItem,
    card: RequestForOwner,
    draft: DraftAnswers?,
    answers: Answers,
    state: ActionState?,
    given: AnswerRequest?,
    hasCaptchaSite: Boolean,
    overflow: List<Option>,
    isAnswering: Boolean,
    now: Instant,
    clock: HisClock,
    moreOpen: Boolean,
    onMoreOpenChange: (Boolean) -> Unit,
    onSkip: (() -> Unit)?,
    tap: (Option) -> Unit,
) {
    val brand = Brand.current
    FlowRow(
        Modifier.keepsRoomOnly(isAnswering),
        horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        if (card.isAboutWho) {
            onSkip?.let { skip -> Pill("Skip", primary = false, onClick = skip) }
        } else {
            // Life names when it comes back, or there is no Later.
            (draft?.laterEffect(now, clock) ?: card.laterEffect(now, clock))
                ?.takeIf { card.remainderOf == null && !card.isReplyToALife && !hasCaptchaSite && !card.isSentInPart(state, given) }?.let { back ->
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                        Pill("Later", primary = false) { answers.tell(AnswerRequest.later(ask.ref)) }
                        BasicText(back, Modifier.weight(1f, fill = false), style = small(brand.muted))
                    }
                }
        }
        if (overflow.isNotEmpty()) {
            Box {
                Pill("More", primary = false) { onMoreOpenChange(true) }
                DropdownMenu(moreOpen, { onMoreOpenChange(false) }) {
                    overflow.forEach { option ->
                        val effect = card.effect(option, now, clock)
                        DropdownMenuItem(
                            text = {
                                Column {
                                    Text(option.label)
                                    effect?.let { BasicText(it, style = small(brand.muted)) }
                                }
                            },
                            onClick = {
                                onMoreOpenChange(false)
                                tap(option)
                            },
                        )
                    }
                }
            }
        }
    }
}

@Composable
internal fun RequestCardQuickEdits(
    ask: RequestThreadItem,
    card: RequestForOwner,
    edits: List<String>,
    isAnswering: Boolean,
    answers: Answers,
    draftEdits: com.ericedouard.life.answers.DraftEditStore?,
    cardNow: () -> RequestForOwner?,
    failedReviewFileIDs: Set<String>,
    activeLoadedReviewIDs: Set<String>?,
) {
    Column(Modifier.keepsRoomOnly(isAnswering), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        Line(CardLine("Ask Life to change it"))
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            edits.forEach { words ->
                Pill(words, primary = false) {
                    if (draftEdits?.isEditing(ask.ref) == true) draftEdits.cancel()
                    answers.answer(AnswerRequest.revising(ask.ref, words, card.cardVersion), card, DRAWN_DRAFT_FIELDS, cardNow, failedReviewFileIDs, activeLoadedReviewIDs)
                }
            }
        }
    }
}

@Composable
internal fun Line(line: CardLine) {
    val brand = Brand.current
    BasicText(line.words, style = small(if (line.isProblem) brand.flag else brand.muted))
}

/** Why nothing went, and the one button that lifts it (`label`; null: none known). */
@Composable
internal fun CardWayOutLine(words: String, isTrouble: Boolean, label: String?, onTap: () -> Unit) {
    val brand = Brand.current
    Row(
        Modifier.fillMaxWidth().heightIn(min = MIN_TOUCH_TARGET_DP.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        BasicText(words, Modifier.weight(1f), style = small(if (isTrouble) brand.flag else brand.muted))
        label?.let { Pill(it, primary = false, onClick = onTap) }
    }
}

/** Why his last tap failed, with what lifts it: the Google account to sign in to, else the Mac app to allow, and this phone's security settings. */
internal data class CardFailure(
    val line: CardLine,
    val googleAddress: String?,
    val automationTarget: AnswerResult.AutomationTarget?,
    val offersSettings: Boolean,
)

/** What his last tap came to, under the answers. Each line that stood keeps its room as he tries again, so nothing moves. */
@Composable
internal fun FailureRoom(
    shown: CardFailure?,
    onSignIn: (address: String) -> Unit,
    onAllow: (target: AnswerResult.AutomationTarget) -> Unit,
) {
    val stood = remember { mutableListOf<CardFailure>() }
    if (shown != null && shown !in stood) stood += shown
    if (stood.isEmpty()) return
    Box {
        stood.forEach { said ->
            Column(Modifier.keepsRoomOnly(said != shown), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                when {
                    said.googleAddress != null ->
                        CardWayOutLine(said.line.words, said.line.isProblem, label = "Sign in") { onSignIn(said.googleAddress) }
                    said.automationTarget != null ->
                        CardWayOutLine(said.line.words, said.line.isProblem, label = "Allow") { onAllow(said.automationTarget) }
                    else -> Line(said.line)
                }
                if (said.offersSettings) SecuritySettingsPill()
            }
        }
    }
}
