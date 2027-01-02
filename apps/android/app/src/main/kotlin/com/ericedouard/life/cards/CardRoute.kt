package com.ericedouard.life.cards

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.ericedouard.life.App
import com.ericedouard.life.R
import com.ericedouard.life.answers.ActionState
import com.ericedouard.life.answers.AnswerRequest
import com.ericedouard.life.answers.Answers
import com.ericedouard.life.answers.CardNotification
import com.ericedouard.life.answers.Draft
import com.ericedouard.life.answers.DraftDelivery
import com.ericedouard.life.answers.HisClock
import com.ericedouard.life.answers.NetworkName
import com.ericedouard.life.answers.RatingMark
import com.ericedouard.life.answers.RequestForOwner
import com.ericedouard.life.answers.RequestThreadItem
import com.ericedouard.life.answers.UnsureSend
import com.ericedouard.life.answers.isDiscarded
import com.ericedouard.life.blocks.AnswerPart
import com.ericedouard.life.blocks.AnswerParts
import com.ericedouard.life.connector.OutOfReachReason
import com.ericedouard.life.evidence.Evidence
import com.ericedouard.life.matters.MatterPage
import com.ericedouard.life.messaging.ChatComposer
import com.ericedouard.life.messaging.ChatPage
import com.ericedouard.life.messaging.ChatTarget
import com.ericedouard.life.messaging.Chats
import com.ericedouard.life.messaging.DraftLandingPage
import com.ericedouard.life.messaging.NotifiedDraft
import com.ericedouard.life.messaging.SendRecovery
import com.ericedouard.life.messaging.heldSendOf
import com.ericedouard.life.messaging.isRemovedByHisOwn
import com.ericedouard.life.messaging.openRecovery
import com.ericedouard.life.messaging.ownInPlaceOf
import com.ericedouard.life.messaging.replacing
import com.ericedouard.life.messaging.target
import com.ericedouard.life.messaging.toPageTarget
import com.ericedouard.life.people.NetworkIdentityRow
import com.ericedouard.life.screen.BrowserTurnPage
import com.ericedouard.life.screen.ComputerScreenPage
import com.ericedouard.life.settings.SettingsOpening
import com.ericedouard.life.settings.SettingsPath
import com.ericedouard.life.settings.openSettings
import com.ericedouard.life.settings.phone.AUTOMATION_STEP
import com.ericedouard.life.settings.phone.ComputerStepSheet
import com.ericedouard.life.settings.privacy.GoogleSignIn
import com.ericedouard.life.shell.Page
import com.ericedouard.life.shell.PageFrame
import com.ericedouard.life.shell.ScrollingColumn
import com.ericedouard.life.thread.AskField
import com.ericedouard.life.thread.AskedFrom
import com.ericedouard.life.thread.ThreadRequestPresentation
import com.ericedouard.life.thread.ThreadRequestVerbPill
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.QuietNote
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.heading
import com.ericedouard.life.ui.small
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.map

/** One card, whole, with its answers; follows any replacing card (`replacedBy`), asked about in its own field. */
class CardPage(
    val ref: String,
    /** True when opened from a cold-start or unloaded ref that may upgrade straight into [ComputerScreenPage] once loaded. */
    val allowDirectComputerLaunch: Boolean = false,
) : Page {
    override fun equals(other: Any?): Boolean = this === other || (other is CardPage && ref == other.ref)
    override fun hashCode(): Int = ref.hashCode()
    override fun toString(): String = "CardPage(ref=$ref)"

    @Composable override fun Content(app: App) {
        val localRemainders by app.store.answers.localRemainders.collectAsStateWithLifecycle()
        val page = app.thread.page?.withLocalRemainders(localRemainders)?.let(app.thread::asHeLooks)
        val activeRef = page?.latestRef(ref) ?: ref
        val ask = page?.card(activeRef) ?: app.matters.askOnAMatter(activeRef) ?: app.matters.askOnAMatter(ref)
        val gone by app.discards.gone.collectAsStateWithLifecycle()
        val answersOutOfReach by app.store.answers.isOutOfReach.collectAsStateWithLifecycle()
        val states by app.store.answers.states.collectAsStateWithLifecycle()
        val isOutOfReach = app.thread.outOfReachSince != null || answersOutOfReach
        val isDiscarded = ask?.isDiscarded(gone) == true
        val failureReason = app.thread.problem.takeIf { page == null && !isOutOfReach }
        val rawPhase = cardLoadPhase(ask, isOutOfReach, isDiscarded, hasLoadedThread = page != null, failureReason = failureReason)
        // On cold start from a push notification or unloaded ref, hand off straight to VoicesPage or ComputerScreenPage once the card loads.
        var checkedDirectLaunch by remember(activeRef) { mutableStateOf(false) }
        LaunchedEffect(allowDirectComputerLaunch, ask, isOutOfReach) {
            if (ask?.card?.group == com.ericedouard.life.answers.RequestForOwnerGroup.VOICE && app.pages.top.page === this@CardPage) {
                app.pages.back()
                app.pages.open(app.voicesPageFor(ask.ref))
                return@LaunchedEffect
            }
            if (!allowDirectComputerLaunch || checkedDirectLaunch || ask == null) return@LaunchedEffect
            checkedDirectLaunch = true
            val state = states[ask.ref]
            val isAnswered = state?.isRunning == true || state is ActionState.Succeeded ||
                app.store.answers.queued.value.any { it.request.ref == ask.ref }
            val launch = ask.directComputerLaunch(isOutOfReach).takeIf { !isAnswered }
            if (launch != null && app.pages.top.page === this@CardPage) {
                app.pages.back()
                app.pages.open(ComputerScreenPage(launch))
            }
        }
        val cardAnswers by app.store.answers.cardAnswers.collectAsStateWithLifecycle()
        val cardAnswer = cardAnswers[activeRef]?.takeIf {
            ask?.card?.cardVersion == null || it.rootVersion == null || it.rootVersion == ask.card.cardVersion
        }
        val runGiven = cardAnswer?.request ?: app.store.answers.answerGiven(activeRef, ask?.card?.cardVersion)
        // Held at page level so a thread refresh settling the card (and Answers.saw clearing state/given) never cancels auto-return.
        var submittedLocally by remember(activeRef) { mutableStateOf(false) }
        var lastSubmittedCard by remember(activeRef) { mutableStateOf<RequestForOwner?>(null) }
        val onSubmitted = {
            lastSubmittedCard = ask?.card
            submittedLocally = true
        }
        var confirmedTick by remember(activeRef) { mutableStateOf<String?>(null) }
        var pickedRating by remember(activeRef) { mutableStateOf<RatingMark?>(null) }
        var ratingDismissed by remember(activeRef) { mutableStateOf(false) }
        val haptics = LocalHapticFeedback.current
        var didConfirmCompletion by remember(activeRef) { mutableStateOf(false) }
        val autoReturnTick = pageAutoReturnTick(
            submittedLocally = submittedLocally,
            state = states[activeRef],
            given = runGiven,
            card = ask?.card ?: ask?.asked ?: lastSubmittedCard,
            latchedTick = confirmedTick,
        )
        if (confirmedTick == null && autoReturnTick != null) confirmedTick = autoReturnTick
        // Keep the Ask page in place during the running action and the 1 s confirmed settle so it never flips to "Already handled".
        val phase = if (rawPhase == CardLoadPhase.AlreadyHandled && ask != null && (confirmedTick != null || states[activeRef]?.isRunning == true)) {
            CardLoadPhase.Ask(ask.ref)
        } else {
            rawPhase
        }
        LaunchedEffect(activeRef) {
            // As his answer moves on, never for where it already stood when he opened the card.
            app.store.answers.states
                .map { it[activeRef]?.let { state -> Triple(state.isRunning, state is ActionState.Succeeded, state is ActionState.Failed) } }
                .distinctUntilChanged().drop(1).collect { stands ->
                    val (isRunning, hasSucceeded, hasFailed) = stands ?: return@collect
                    when {
                        isRunning -> haptics.performHapticFeedback(HapticFeedbackType.Confirm)
                        hasSucceeded -> if (!didConfirmCompletion) {
                            didConfirmCompletion = true
                            haptics.performHapticFeedback(HapticFeedbackType.Confirm)
                        }
                        hasFailed -> haptics.performHapticFeedback(HapticFeedbackType.Reject)
                    }
                }
        }
        LaunchedEffect(confirmedTick) {
            if (confirmedTick != null) {
                if (!didConfirmCompletion) {
                    didConfirmCompletion = true
                    haptics.performHapticFeedback(HapticFeedbackType.Confirm)
                }
                delay(CARD_AUTO_RETURN_MILLIS)
                app.pages.back()
            }
        }
        // Auto-retry when Life comes back after an out-of-reach card load.
        var wasOutOfReach by remember { mutableStateOf(isOutOfReach) }
        LaunchedEffect(isOutOfReach, phase) {
            if (wasOutOfReach && !isOutOfReach && ask == null) app.refresh()
            wasOutOfReach = isOutOfReach
        }
        // A chat draft's own page has that chat's composer: what he writes there goes to them, and its pencil and sparkle open
        // in it. An answer to the card that needs his words is still said to Life.
        val draftCard = ask?.let { it.card ?: it.asked }
        val chatOfDraft = draftCard?.let(NotifiedDraft::chatOf)?.let { ChatTarget(chat = it.ref) }?.takeIf { it.toPageTarget() != null }
        val chatPage = remember(chatOfDraft) { chatOfDraft?.let { app.chats.page(it) } }
        if (chatOfDraft != null) LaunchedEffect(chatOfDraft, isOutOfReach) {
            while (!isOutOfReach) {
                app.chats.prepareToSend(chatOfDraft)
                if (chatPage?.chat != null && app.chats.list.newest != null) break
                delay(Chats.RETRY_MILLIS)
            }
        }
        // His own message takes its place, on its way or gone.
        val replacing = app.replacing(activeRef)
        val isDraftFaded = ask?.isAnswerable == true && states[activeRef]?.isRunning != true && confirmedTick == null && (
            replacing != null || chatPage != null && app.draftEdits.activeEdit() == null && app.draftEdits.changingRef == null &&
                app.isRemovedByHisOwn(draftCard?.draft, chatPage.effectiveTarget)
            )
        PageFrame(app, "From Life", field = { if (chatPage != null && app.draftEdits.answer?.ref != activeRef) ChatComposer(
            app, chatPage, app.chats.run { list.rows + archived.rows }.firstOrNull { it.target == chatPage.effectiveTarget }, ask,
        ) else AskField(
            app, AskedFrom(open = activeRef, title = ask?.title?.take(500)),
            prompt = if (ask?.card?.draft != null) "Ask Life to change this draft…" else "Ask Life about this…",
            isSendBlocked = phase == CardLoadPhase.Loading,
            onAnswerSubmitted = onSubmitted,
        )
    }) { padding ->
            ScrollingColumn(padding) {
                val matterLine: (@Composable () -> Unit)? = ask?.matterRef?.let { matter ->
                    {
                        MatterPartLine(matter.name) {
                            app.pages.open(MatterPage(matter.id, matter.name.trim().ifEmpty { "Matter" }))
                        }
                    }
                }
                when (phase) {
                    CardLoadPhase.Loading -> QuietNote("Reading…")
                    CardLoadPhase.DraftDiscarded -> if (matterLine != null) {
                        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            QuietNote("Draft discarded")
                            matterLine()
                        }
                    } else {
                        QuietNote("Draft discarded")
                    }
                    CardLoadPhase.AlreadyHandled -> Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                        val own = ask?.ownMessage
                        if (own != null) {
                            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                QuietNote(ask.ownMessageLine.orEmpty())
                                matterLine?.invoke()
                            }
                            // His words as they went, or the way to them.
                            val words = own.words
                            val draft = draftCard?.draft
                            if (words != null && draft != null) {
                                DraftBlock(
                                    Draft(to = draft.to, channel = draft.channel, bubbles = words, people = draft.people, formatting = draft.formatting),
                                    draftCard.copy(replaces = null), hisClock(),
                                    if (own.isSent) DraftDelivery.Sent else DraftDelivery.MayHaveGone(),
                                )
                            } else if (chatOfDraft != null) {
                                Pill("See full chat", primary = false) { app.pages.open(ChatPage(chatOfDraft, draftCard?.head?.name)) }
                            }
                        } else if (autoReturnTick != null) {
                            if (matterLine != null) {
                                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                    QuietNote(autoReturnTick)
                                    matterLine()
                                }
                            } else {
                                QuietNote(autoReturnTick)
                            }
                        } else {
                            if (matterLine != null) {
                                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                    QuietNote("Already handled")
                                    matterLine()
                                }
                            } else {
                                QuietNote("Already handled")
                            }
                            ask?.let {
                                val summary = closedLine(it, states[activeRef], app.store.answers.answerGiven(activeRef), hisClock())
                                QuietNote(summary.words)
                            }
                        }
                        if (shouldRenderUndoSection(ask)) {
                            UndoSection(
                                undoLine = ask!!.undoLine,
                                isRunning = states[activeRef]?.isRunning == true,
                                onUndo = { app.store.answers.tell(AnswerRequest.undoing(activeRef)) },
                            )
                        }
                        if (ask != null && canShowRating(ask, pickedRating, ratingDismissed)) {
                            RatingRow(
                                picked = pickedRating,
                                onPick = { mark ->
                                    val next = applyRatingPick(pickedRating, mark) {
                                        app.store.answers.tell(AnswerRequest.rating(activeRef, mark)) != null
                                    }
                                    if (next != null) pickedRating = next
                                    else app.toasts.say("Rating needs your computer.")
                                },
                                onClose = { ratingDismissed = true },
                            )
                        }
                    }
                    CardLoadPhase.OutOfReach -> Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                        androidx.compose.runtime.LaunchedEffect(Unit) { app.store.reportUiFailure("card_action", "shown") }
                        QuietNote(
                            if (app.hostUpdates.isUpdatingComputer) "Your computer is updating right now."
                            else (app.thread.outOfReachReason ?: OutOfReachReason.NotAnswering).pageLoadLine
                        )
                        Pill("Try again", primary = false) {
                            app.store.reportUiFailure("card_action", "retry")
                            app.refresh()
                        }
                    }
                    is CardLoadPhase.Failed -> Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                        androidx.compose.runtime.LaunchedEffect(phase.reason) { app.store.reportUiFailure("card_action", "shown") }
                        QuietNote(phase.reason)
                        Pill("Try again", primary = false) {
                            app.store.reportUiFailure("card_action", "retry")
                            app.refresh()
                        }
                    }
                    CardLoadPhase.NotFound -> Evidence(app, activeRef)
                    is CardLoadPhase.Ask -> {
                        androidx.compose.runtime.LaunchedEffect(activeRef) { app.store.uiFailures.clear("card_action") }
                        val shown = ask ?: return@ScrollingColumn
                        shown.card?.let { RechecksCalendar(it, app.pages, app.store.settingsModel, app.thread, app.matters, app::refresh) }
                        shown.card?.networkIdentity?.let { NetworkIdentityRow(app, it) }
                        RequestCard(
                            shown, app.store.answers,
                            cardNow = { app.cardToAnswerWithMatter(activeRef, fallbackRef = ref) },
                            check = { app.check(activeRef) },
                            discard = { option -> shown.card?.let { app.discard(option, it) } },
                            signIns = app.store.signIns, refresh = app::refresh,
                            onSkip = { app.pages.back() },
                            everyone = app.people.directory.orEmpty(),
                            onLoadPeople = { app.people.loadDirectory() },
                            onSubmitted = onSubmitted,
                            contextContent = { context -> AnswerParts(app, AnswerPart.of(context), say = null) },
                            remainderChain = page?.remainderChain(shown.ref),
                            visualContent = { visual -> AnswerParts(app, listOf(AnswerPart.Block(visual)), say = null) },
                            api = app.store::api,
                            onOpenMedia = { items, idx -> app.pages.open(RequestMediaPagerPage(items, idx)) },
                            adminRuns = app.store.adminRuns,
                            onOpenComputerScreen = { app.pages.open(ComputerScreenPage(it)) },
                            onOpenBrowserTurn = { app.pages.open(BrowserTurnPage(it)) },
                            onOpenEncryption = { app.pages.open(com.ericedouard.life.settings.EncryptionPage) },
                            onChooseCalendar = { app.openSettings(CALENDAR_SETTING) },
                            onSignInNetwork = { net ->
                                app.openSettings(SettingsOpening(listOf(SettingsPath.ReconnectNetwork(net, NetworkName.of(net)))))
                            },
                            draftEdits = app.draftEdits,
                            onCommitEdit = { app.commitDraftEdit() },
                            editsInComposer = chatPage != null,
                            isFaded = isDraftFaded,
                            replacing = replacing,
                            own = app.ownInPlaceOf(activeRef),
                            onCheckWho = { app.pages.open(CardPage(it)) },
                            held = app.heldSendOf(shown.card)
                                // His chat's composer stands on this page, with its own Pair again.
                                ?.let { if (chatPage != null && it.recovery == SendRecovery.Pair) it.copy(recovery = null) else it },
                            onRecover = app::openRecovery,
                            googleSignIn = { address, close -> GoogleSignIn(app, address, isForDraft = true, close = close) },
                            allowAutomation = { target, close -> ComputerStepSheet(app, AUTOMATION_STEP, automationTarget = target, close = close) },
                            dictationHost = app.dictationHost,
                            partyPicture = { party ->
                                val id = party.picture?.id
                                if (id != null) LaunchedEffect(id) { app.chats.pictures.want(listOf(id)) }
                                id?.let(app.chats.pictures::get)
                            },
                            matterLine = matterLine,
                        )
                        if (shouldRenderUndoSection(shown)) {
                            UndoSection(
                                undoLine = shown.undoLine,
                                isRunning = states[activeRef]?.isRunning == true,
                                onUndo = { app.store.answers.tell(AnswerRequest.undoing(activeRef)) },
                            )
                        }
                    }
                }
            }
        }
    }
}

/** Resolves an answerable card with thread precedence so a closed card on `thread.page` never falls back to a stale `matterChecks` copy. */
internal fun App.cardToAnswerWithMatter(ref: String, fallbackRef: String = ref): RequestForOwner? {
    val threadItem = thread.knownPage?.card(ref)
    if (threadItem != null) return threadItem.takeIf { it.isAnswerable }?.card
    return (matters.askOnAMatter(ref) ?: matters.askOnAMatter(fallbackRef))?.takeIf { it.isAnswerable }?.card
}

/** Where a tap on the card `ref`, or its notification, leads: straight to his computer's screen when that is all it asks,
 * to [DraftLandingPage] for an open plain chat draft with a known chat, else the card. */
internal fun App.cardPage(ref: String): Page {
    val page = thread.knownPage
    val answers = store.answers
    val ask = page?.card(page.latestRef(ref))
        ?: matters.askOnAMatter(ref)
        ?: return CardPage(ref, allowDirectComputerLaunch = true)
    // Individual voice cards always route into the direct-to-deck VoicesPage (matching iOS `RootView.swift:1090-1091`).
    if (ask.card?.group == com.ericedouard.life.answers.RequestForOwnerGroup.VOICE) return voicesPageFor(ask.ref)
    // An answer of his on its way or given is told on the card.
    val state = answers.states.value[ask.ref]
    val isAnswered = state?.isRunning == true || state is ActionState.Succeeded || answers.queued.value.any { it.request.ref == ask.ref }
    val isOutOfReach = thread.outOfReachSince != null || answers.isOutOfReach.value
    ask.directComputerLaunch(isOutOfReach).takeIf { !isAnswered }?.let { return ComputerScreenPage(it) }
    val card = ask.card
    if (!isAnswered && ask.isAnswerable && card != null && CardNotification.isDraftReady(card) && NotifiedDraft.of(card) is NotifiedDraft.Chat) {
        return DraftLandingPage(ask.ref, card.draft?.to)
    }
    return CardPage(ref)
}

private const val CARD_AUTO_RETURN_MILLIS = 1_000L

/** "Part of <matter> ↗" directly under a request's title (or notice when no title is shown). */
@Composable
internal fun MatterPartLine(name: String, onOpen: () -> Unit) {
    val brand = Brand.current
    val displayName = name.trim().ifEmpty { "a matter" }
    val isAccessibilitySize = LocalDensity.current.fontScale >= 1.3f
    val text = buildAnnotatedString {
        withStyle(SpanStyle(color = brand.muted)) { append("Part of ") }
        withStyle(SpanStyle(color = brand.ai)) { append(displayName); append("\u00A0\u202F↗") }
    }
    BasicText(
        text = text,
        style = TextStyle(fontFamily = Brand.sans, fontSize = 15.sp, lineHeight = 20.sp),
        maxLines = if (isAccessibilitySize) Int.MAX_VALUE else 2,
        overflow = TextOverflow.Ellipsis,
        modifier = Modifier
            .fillMaxWidth()
            .clickable(role = Role.Button, onClick = onOpen)
            .semantics { contentDescription = "Part of $displayName" },
    )
}

/** A card in a list: its title, what it asks or what became of it. A tap opens it whole; optional long-press menu offers Later / Copy title. */
@OptIn(ExperimentalFoundationApi::class)
@Composable
fun CardRow(
    ask: RequestThreadItem,
    answers: Answers,
    isDiscarded: Boolean = false,
    laterEffect: String? = null,
    onLater: (() -> Unit)? = null,
    onCopyTitle: ((String) -> Unit)? = null,
    onHide: (() -> Unit)? = null,
    verb: ThreadRequestPresentation.Verb? = null,
    isSoloOpen: Boolean = false,
    onClick: () -> Unit,
) {
    val brand = Brand.current
    val states by answers.states.collectAsStateWithLifecycle()
    val unsure by answers.unsureSends.collectAsStateWithLifecycle()
    val queued by answers.queued.collectAsStateWithLifecycle()
    val plugin = ask.pluginCard
    val title = plugin?.name ?: ask.title ?: ask.question ?: ask.ref
    val isQueued = queued.any { it.request.ref == ask.ref }
    val isSettled = !isQueued && !isDiscarded && ask.state == RequestThreadItem.State.SETTLED
    var menuOpen by remember(ask.ref) { mutableStateOf(false) }
    val hasMenu = (laterEffect != null && onLater != null) || onCopyTitle != null || onHide != null
    Box {
        if (plugin != null) {
            val statusLine = when {
                isDiscarded -> CardLine("Draft discarded")
                isQueued -> CardLine("Goes when your computer is back.")
                !ask.isAnswerable -> closedLine(ask, states[ask.ref], answers.answerGiven(ask.ref), hisClock())
                else -> openLine(states[ask.ref], answers.answerGiven(ask.ref), ask.card, unsure, hisClock())
            }
            Box(
                Modifier.fillMaxWidth().clip(RoundedCornerShape(Brand.block)).background(brand.card)
                    .combinedClickable(
                        onClickLabel = verb?.label ?: "Open",
                        onClick = onClick,
                        onLongClick = if (hasMenu) ({ menuOpen = true }) else null,
                    )
                    .padding(14.dp),
            ) {
                PluginCardRowContent(
                    ask = ask,
                    plugin = plugin,
                    statusLine = statusLine,
                    isSettled = isSettled,
                    verb = verb,
                    isSoloOpen = isSoloOpen,
                )
            }
        } else {
        Row(
            Modifier.fillMaxWidth().clip(RoundedCornerShape(Brand.block)).background(brand.card)
                .combinedClickable(
                    onClickLabel = verb?.label ?: "Open",
                    onClick = onClick,
                    onLongClick = if (hasMenu) ({ menuOpen = true }) else null,
                )
                .padding(16.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            if (isSettled) {
                Icon(
                    painter = painterResource(R.drawable.ic_tick),
                    contentDescription = null,
                    modifier = Modifier.size(16.dp),
                    tint = if (ask.closed?.sent != null) brand.ok else brand.muted,
                )
            }
            Column(
                Modifier.weight(1f),
                verticalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                BasicText(
                    title,
                    style = if (isSettled) body(brand.muted) else heading(brand.ink),
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
                rowLine(ask, states[ask.ref], answers.answerGiven(ask.ref), isQueued, unsure, hisClock(), isDiscarded)?.let {
                    BasicText(
                        it.words,
                        style = small(if (it.isProblem) brand.flag else brand.muted),
                        maxLines = if (isSettled) 1 else 3,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
            if (verb != null && ask.isAnswerable) {
                ThreadRequestVerbPill(verb = verb, isPrimary = isSoloOpen)
            }
        }
        }
        if (hasMenu) {
            CardRowMenu(
                expanded = menuOpen,
                onDismissRequest = { menuOpen = false },
                title = title,
                laterEffect = laterEffect,
                onHide = onHide,
                onLater = onLater,
                onCopyTitle = onCopyTitle,
            )
        }
    }
}

/** Shared long-press menu for thread/card rows (`Hide from thread` / `Later` / `Copy title`, `#5489`). */
@Composable
internal fun CardRowMenu(
    expanded: Boolean,
    onDismissRequest: () -> Unit,
    title: String,
    laterEffect: String?,
    onHide: (() -> Unit)?,
    onLater: (() -> Unit)?,
    onCopyTitle: ((String) -> Unit)? = null,
) {
    val brand = Brand.current
    DropdownMenu(expanded = expanded, onDismissRequest = onDismissRequest) {
        if (onHide != null) {
            DropdownMenuItem(
                text = { Text("Hide from thread") },
                onClick = {
                    onDismissRequest()
                    onHide()
                },
            )
        }
        if (laterEffect != null && onLater != null) {
            DropdownMenuItem(
                text = {
                    Column {
                        Text("Later")
                        BasicText(laterEffect, style = small(brand.muted))
                    }
                },
                onClick = {
                    onDismissRequest()
                    onLater()
                },
            )
        }
        if (onCopyTitle != null) {
            DropdownMenuItem(
                text = { Text("Copy title") },
                onClick = {
                    onDismissRequest()
                    onCopyTitle(title)
                },
            )
        }
    }
}

internal fun copyCardTitle(context: Context, title: String, onCopied: () -> Unit) {
    context.getSystemService(ClipboardManager::class.java)
        ?.setPrimaryClip(ClipData.newPlainText("Title", title))
    onCopied()
}

/** An open card's row says how his answer goes, else what the card asks; a closed one, what became of it. */
internal fun rowLine(
    ask: RequestThreadItem, state: ActionState?, given: AnswerRequest?, isQueued: Boolean, unsureSends: Map<String, UnsureSend>, clock: HisClock,
    isDiscarded: Boolean = false,
): CardLine? = when {
    isDiscarded -> CardLine("Draft discarded")
    !ask.isAnswerable -> closedLine(ask, state, given, clock)
    isQueued -> CardLine("Goes when your computer is back.")
    else -> openLine(state, given, ask.card, unsureSends, clock) ?: ask.question?.takeIf { ask.title != null && it != ask.title }?.let { CardLine(it) }
}
