package com.ericedouard.life.thread

import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.EnterExitState
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.focusProperties
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.ericedouard.life.App
import com.ericedouard.life.R
import com.ericedouard.life.answers.AnswerRequest
import com.ericedouard.life.answers.NetworkName
import com.ericedouard.life.answers.RequestForOwner
import com.ericedouard.life.answers.RequestThreadItem
import com.ericedouard.life.answers.isAboutWho
import com.ericedouard.life.blocks.AnswerPart
import com.ericedouard.life.blocks.AnswerParts
import com.ericedouard.life.cards.CardPage
import com.ericedouard.life.cards.CardRowMenu
import com.ericedouard.life.cards.RequestCard
import com.ericedouard.life.cards.RequestMediaPagerPage
import com.ericedouard.life.cards.cardPage
import com.ericedouard.life.cards.cardToAnswer
import com.ericedouard.life.cards.copyCardTitle
import com.ericedouard.life.cards.hisClock
import com.ericedouard.life.cards.holdsStill
import com.ericedouard.life.cards.notSentLine
import com.ericedouard.life.messaging.AsideLine
import com.ericedouard.life.messaging.ClippedWords
import com.ericedouard.life.messaging.heldSendOf
import com.ericedouard.life.messaging.openRecovery
import com.ericedouard.life.messaging.ownInPlaceOf
import com.ericedouard.life.messaging.replacing
import com.ericedouard.life.screen.BrowserTurnPage
import com.ericedouard.life.screen.ComputerScreenPage
import com.ericedouard.life.settings.SettingsOpening
import com.ericedouard.life.settings.SettingsPath
import com.ericedouard.life.settings.openSettings
import com.ericedouard.life.settings.phone.AUTOMATION_STEP
import com.ericedouard.life.settings.phone.ComputerStepSheet
import com.ericedouard.life.settings.privacy.GoogleSignIn
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Motion
import com.ericedouard.life.ui.NetworkMarkIcon
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.QuietNote
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.heading
import com.ericedouard.life.ui.holdsHeight
import com.ericedouard.life.ui.isReducedMotion
import com.ericedouard.life.ui.small

/** Calm header drawn once over a standalone request or the first item of a grouped contiguous run (`#5466`). */
@Composable
internal fun ThreadRequestGroupHeader(header: ThreadRequestVolume.Header) {
    val label = when (header) {
        ThreadRequestVolume.Header.Omitted -> return
        ThreadRequestVolume.Header.Individual -> "From Life"
        is ThreadRequestVolume.Header.SharedLead ->
            if (header.label.isNullOrBlank()) "From Life" else "From Life · ${header.label}"
    }
    BasicText(
        text = label,
        style = small(Brand.current.muted),
        modifier = Modifier.padding(bottom = 4.dp),
    )
}

/** Action verb pill drawn inside a collapsed or non-inline thread request row (`2026-12-25-thread-requests-vs-inline`, Variant A). */
@Composable
internal fun ThreadRequestVerbPill(
    verb: ThreadRequestPresentation.Verb,
    isPrimary: Boolean = false,
) {
    val brand = Brand.current
    val fill = if (isPrimary) brand.ink else brand.tint
    val textColor = if (isPrimary) brand.page else brand.ink
    Box(
        modifier = Modifier
            .defaultMinSize(minWidth = 64.dp, minHeight = 32.dp)
            .clip(CircleShape)
            .background(fill)
            .padding(horizontal = 14.dp, vertical = 6.dp),
        contentAlignment = Alignment.Center,
    ) {
        BasicText(
            text = verb.label,
            style = small(textColor),
            maxLines = 1,
        )
    }
}

/** Seen, but neither tapped nor read aloud. */
private fun Modifier.inert(): Modifier = clearAndSetSemantics {}.focusProperties { canFocus = false }.pointerInput(Unit) {
    awaitPointerEventScope {
        while (true) awaitPointerEvent(PointerEventPass.Initial).changes.forEach { it.consume() }
    }
}

/** Drawn as its open card, not as one row. */
internal fun RequestThreadItem.isDrawnInline(planned: ThreadRequestVolume.Entry?): Boolean =
    planned != null && planned.presentation != ThreadRequestPresentation.Row && card != null

/** A request's open card and the row it settles to, wherever requests are listed: the card fades out, then its row fades
 * in where it stood, the room following in one glide. */
@Composable
internal fun <T> RequestSettles(shown: T, isInline: (T) -> Boolean, content: @Composable (T) -> Unit) {
    val reducedMotion = isReducedMotion
    AnimatedContent(
        targetState = shown,
        contentKey = isInline,
        transitionSpec = { Motion.replaces(reducedMotion) },
        label = "requestSettles",
    ) {
        // What fades out can no longer be answered.
        val isLeaving = transition.targetState != EnterExitState.Visible
        Box(if (isLeaving) Modifier.inert() else Modifier, propagateMinConstraints = true) { content(it) }
    }
}

/**
 * Inline or compact expandable thread row for safe drafts and everyday non-draft decisions (`#5466`, `#5489`).
 * Reuses [RequestCard] directly so send checks, proof gates, and confirmation rules stay single-sourced.
 */
@OptIn(ExperimentalFoundationApi::class)
@Composable
internal fun GroupedThreadRequestRow(
    app: App,
    ask: RequestThreadItem,
    presentation: ThreadRequestPresentation,
    plannedMode: ThreadRequestVolume.Mode,
    isBusy: Boolean,
    laterEffect: String?,
    onDismiss: (() -> Unit)?,
    isSoloOpen: Boolean = false,
    isSentOnRecord: Boolean = false,
) {
    val card = ask.card ?: return
    val context = LocalContext.current
    val clock = hisClock()
    val brand = Brand.current
    var rowState by remember(ask.ref) { mutableStateOf(ThreadRequestRowState()) }
    var hasLocalState by remember(ask.ref, card.cardVersion) { mutableStateOf(false) }
    var menuOpen by remember(ask.ref) { mutableStateOf(false) }

    LaunchedEffect(card.cardVersion) {
        rowState = rowState.onCardVersionChanged()
    }
    LaunchedEffect(plannedMode, isBusy, hasLocalState) {
        rowState = rowState.syncLocalPin(plannedMode, isBusy, hasLocalState)
    }

    val isExpanded = rowState.isExpanded(plannedMode, isBusy, hasLocalState)
    val showsCompactHeader = rowState.showsCompactHeader(plannedMode, isBusy, hasLocalState)
    val defaultGate = when (presentation) {
        is ThreadRequestPresentation.InlineDraft -> presentation.needsExpansionBeforeApproval
        is ThreadRequestPresentation.InlineAction -> presentation.needsExpansionBeforeApproval
        ThreadRequestPresentation.Row -> false
    }
    val requiresExpandGate = rowState.requiresExpandGate(plannedMode, defaultGate)
    val title = when (presentation) {
        is ThreadRequestPresentation.InlineDraft -> presentation.title.ifEmpty { card.title.ifEmpty { ask.ref } }
        is ThreadRequestPresentation.InlineAction -> presentation.title.ifEmpty { card.title.ifEmpty { ask.ref } }
        ThreadRequestPresentation.Row -> ask.title ?: ask.question ?: ask.ref
    }
    val deadline = card.deadline
    val states by app.store.answers.states.collectAsStateWithLifecycle()
    val unsure by app.store.answers.unsureSends.collectAsStateWithLifecycle()
    val notSent = card.notSentLine(states[ask.ref], app.store.answers.answerGiven(ask.ref), unsure)
    val subtitle = when {
        // What went wrong comes before when it is due.
        notSent != null -> notSent
        deadline != null -> "Due ${clock.deadline(deadline)}"
        presentation is ThreadRequestPresentation.InlineDraft ->
            presentation.reason?.let(ThreadNotification::plainPreview) ?: "To ${presentation.recipientName} on ${presentation.channelName}"
        presentation is ThreadRequestPresentation.InlineAction ->
            presentation.question ?: presentation.context?.let(ThreadNotification::plainPreview) ?: card.matter?.name
        else -> card.matter?.name
    }
    val preview = when (presentation) {
        is ThreadRequestPresentation.InlineDraft -> presentation.collapsedPreview
        is ThreadRequestPresentation.InlineAction -> presentation.collapsedPreview
        ThreadRequestPresentation.Row -> ""
    }

    val verb = ThreadRequestPresentation.verb(ask, presentation)
    // His own message, on its way or gone, took its place.
    val replacing = app.replacing(ask.ref).takeIf { ask.isAnswerable }
    // Folded, its second line says so, with nothing left to review.
    val rowGivesWay by animateFloatAsState(
        if (replacing == null) 1f else 0f, Motion.finiteSpec(Motion.Standard, isReducedMotion), label = "requestRowReplaced",
    )
    val isHeld = holdsStill(states[ask.ref], app.store.answers.answerGiven(ask.ref), card)
    val reducedMotion = isReducedMotion
    val expandProgress by animateFloatAsState(
        targetValue = if (isExpanded) 1f else 0f,
        animationSpec = Motion.finiteSpec(Motion.Standard, reducedMotion),
        label = "requestRowExpand",
    )

    // One card for the row and what it opens to: the owner's pick of 27 Dec 2026, on both phones.
    Column(
        if (showsCompactHeader) Modifier.fillMaxWidth().clip(RoundedCornerShape(Brand.block)).background(brand.card) else Modifier.fillMaxWidth(),
    ) {
        if (showsCompactHeader) {
            Box {
                Row(
                    Modifier
                        .fillMaxWidth()
                        .heightIn(min = 48.dp)
                        .combinedClickable(
                            role = Role.Button,
                            onClickLabel = if (isExpanded) "Collapse" else verb.label,
                            onClick = {
                                rowState = rowState.toggleCompact(plannedMode, isBusy, hasLocalState)
                            },
                            onLongClick = { menuOpen = true },
                        )
                        .padding(horizontal = 16.dp, vertical = 12.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    RequestRowLeadingIcon(card = card, presentation = presentation)
                    Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                        BasicText(title, style = heading(brand.ink), maxLines = 2, overflow = TextOverflow.Ellipsis)
                        if (!subtitle.isNullOrBlank()) {
                            Box {
                                BasicText(
                                    subtitle, if (replacing == null || isExpanded) Modifier else Modifier.graphicsLayer { alpha = rowGivesWay }.clearAndSetSemantics {},
                                    style = small(if (notSent != null) brand.flag else brand.muted), maxLines = 2, overflow = TextOverflow.Ellipsis,
                                )
                                if (replacing != null && !isExpanded) AsideLine(replacing, Modifier.graphicsLayer { alpha = 1f - rowGivesWay }, TextAlign.Start)
                            }
                        }
                    }
                    Box(contentAlignment = Alignment.CenterEnd) {
                        Box(
                            Modifier.graphicsLayer {
                                alpha = (1f - expandProgress) * rowGivesWay
                                val s = if (reducedMotion) 1f else 1f - 0.1f * expandProgress
                                scaleX = s
                                scaleY = s
                            },
                        ) {
                            ThreadRequestVerbPill(verb = verb, isPrimary = isSoloOpen)
                        }
                        Icon(
                            painter = painterResource(R.drawable.ic_chevron_down),
                            contentDescription = null,
                            modifier = Modifier
                                .size(16.dp)
                                .graphicsLayer {
                                    alpha = expandProgress
                                    rotationZ = if (reducedMotion) 180f else 180f * expandProgress
                                },
                            tint = brand.muted,
                        )
                    }
                }
                CardRowMenu(
                    expanded = menuOpen,
                    onDismissRequest = { menuOpen = false },
                    title = title,
                    laterEffect = laterEffect.takeIf { replacing == null },
                    onHide = onDismiss,
                    onLater = if (laterEffect != null) ({ app.thread.answers.tell(AnswerRequest.later(ask.ref)) }) else null,
                    onCopyTitle = { copyCardTitle(context, it) { app.toasts.say("Copied") } },
                )
            }
        }

        AnimatedVisibility(
            visible = isExpanded,
            enter = fadeIn(Motion.finiteSpec(Motion.standardSpec(), reducedMotion)) +
                expandVertically(Motion.finiteSpec(Motion.standardSpec(), reducedMotion)),
            exit = fadeOut(Motion.finiteSpec(Motion.standardSpec(), reducedMotion)) +
                shrinkVertically(Motion.finiteSpec(Motion.standardSpec(), reducedMotion)),
        ) {
            val inCard = if (showsCompactHeader) Modifier.padding(start = 16.dp, end = 16.dp, bottom = 16.dp) else Modifier
            // Hide leaves while his answer runs, its room does not.
            Column(inCard.fillMaxWidth().holdsHeight(isHeld || replacing != null), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            if (requiresExpandGate) {
                Column(
                    if (showsCompactHeader) Modifier.fillMaxWidth()
                    else Modifier.fillMaxWidth().clip(RoundedCornerShape(Brand.block)).background(brand.card).padding(16.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    if (!showsCompactHeader) BasicText(title, style = heading(brand.ink))
                    if (preview.isNotBlank()) {
                        ClippedWords(preview, own = replacing?.let { app.ownInPlaceOf(ask.ref) })
                    } else {
                        QuietNote("Long content collapsed until opened.")
                    }
                    if (replacing != null) AsideLine(replacing, textAlign = TextAlign.Start) else Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Pill(
                            text = if (presentation is ThreadRequestPresentation.InlineDraft) "Show full draft" else "Show details",
                            primary = false,
                        ) { rowState = rowState.expandFullContent() }
                        if (onDismiss != null && !showsCompactHeader) {
                            Pill("Hide", primary = false, onClick = onDismiss)
                        }
                    }
                }
            } else {
                val shortCall = (presentation as? ThreadRequestPresentation.InlineAction)?.takeIf { it.kind == ThreadRequestPresentation.InlineAction.Kind.CALL }
                val shownAsk = shortCall?.let { ask.copy(card = card.copy(question = it.question.orEmpty(), context = null)) } ?: ask
                RequestCard(
                    ask = shownAsk,
                    answers = app.store.answers,
                    cardNow = { app.thread.knownPage.cardToAnswer(ask.ref) },
                    check = { app.check(ask.ref) },
                    discard = { option -> app.discard(option, card) },
                    signIns = app.store.signIns,
                    refresh = app::refresh,
                    everyone = app.people.directory.orEmpty(),
                    onLoadPeople = { app.people.loadDirectory() },
                    contextContent = { ctx -> AnswerParts(app, AnswerPart.of(ctx), say = null) },
                    visualContent = { visual -> AnswerParts(app, listOf(AnswerPart.Block(visual)), say = null) },
                    api = app.store::api,
                    onOpenMedia = { items, idx -> app.pages.open(RequestMediaPagerPage(items, idx)) },
                    adminRuns = app.store.adminRuns,
                    onOpenComputerScreen = { app.pages.open(ComputerScreenPage(it)) },
                    onOpenBrowserTurn = { app.pages.open(BrowserTurnPage(it)) },
                    onOpenEncryption = { app.pages.open(com.ericedouard.life.settings.EncryptionPage) },
                    onToast = app.toasts::say,
                    onSignInNetwork = { net ->
                        app.openSettings(SettingsOpening(listOf(SettingsPath.ReconnectNetwork(net, NetworkName.of(net)))))
                    },
                    draftEdits = app.draftEdits,
                    remainderChain = app.thread.shownPage?.remainderChain(ask.ref),
                    onCommitEdit = { app.commitDraftEdit() },
                    dictationHost = app.dictationHost,
                    onLocalActivityChanged = { active -> hasLocalState = active },
                    showHeader = !showsCompactHeader,
                    framed = !showsCompactHeader,
                    isSentOnRecord = isSentOnRecord,
                    isFaded = replacing != null,
                    replacing = replacing,
                    own = app.ownInPlaceOf(ask.ref),
                    onCheckWho = { app.pages.open(CardPage(it)) },
                    held = app.heldSendOf(card),
                    onRecover = app::openRecovery,
                    googleSignIn = { address, close -> GoogleSignIn(app, address, isForDraft = true, close = close) },
                    allowAutomation = { target, close -> ComputerStepSheet(app, AUTOMATION_STEP, automationTarget = target, close = close) },
                    openRequest = shortCall?.let { { app.pages.open(app.cardPage(ask.ref)) } },
                )
                if (onDismiss != null && !showsCompactHeader && !isBusy && replacing == null) {
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                        Pill("Hide", primary = false, onClick = onDismiss)
                    }
                }
            }
            }
        }
    }
}

/** Leading icon matching iOS `ThreadRequestCompactHeader` / `ItemDisc`: real network mark for drafts, calm glyph otherwise. */
@Composable
private fun RequestRowLeadingIcon(
    card: RequestForOwner,
    presentation: ThreadRequestPresentation,
) {
    val brand = Brand.current
    if (presentation is ThreadRequestPresentation.InlineDraft) {
        if (presentation.isMail) {
            Icon(painterResource(R.drawable.ic_mail), contentDescription = null, modifier = Modifier.size(18.dp), tint = brand.muted)
            return
        }
        val channel = card.draft?.channel
        if (!channel.isNullOrBlank()) {
            NetworkMarkIcon(channel, size = 18.dp)
            return
        }
    }
    val drawable = when {
        card.isAboutWho -> R.drawable.ic_person
        presentation is ThreadRequestPresentation.InlineAction -> when (presentation.kind) {
            ThreadRequestPresentation.InlineAction.Kind.CALL -> R.drawable.ic_phone
            ThreadRequestPresentation.InlineAction.Kind.EVENT -> R.drawable.ic_clock
            else -> R.drawable.ic_chat
        }
        else -> R.drawable.ic_chat
    }
    Icon(painterResource(drawable), contentDescription = null, modifier = Modifier.size(18.dp), tint = brand.muted)
}
