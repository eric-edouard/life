package com.ericedouard.life.cards

import android.text.format.DateFormat
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.sp
import com.ericedouard.life.R
import com.ericedouard.life.answers.MacSilence
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.ericedouard.life.answers.ActionState
import com.ericedouard.life.answers.isPurchase
import com.ericedouard.life.answers.AnswerRequest
import com.ericedouard.life.answers.AnswerResult
import com.ericedouard.life.answers.Answers
import com.ericedouard.life.answers.CHECK_WHO_FIRST
import com.ericedouard.life.answers.CardWord
import com.ericedouard.life.answers.DraftAnswers
import com.ericedouard.life.answers.DraftChange
import com.ericedouard.life.answers.CardAnswer
import com.ericedouard.life.answers.DraftEdit
import com.ericedouard.life.dictation.DictationHost
import com.ericedouard.life.answers.DraftEditStore
import com.ericedouard.life.answers.HisClock
import com.ericedouard.life.answers.canHandEdit
import com.ericedouard.life.answers.Naming
import com.ericedouard.life.answers.NetworkName
import com.ericedouard.life.answers.Party
import com.ericedouard.life.answers.RequestForOwner
import com.ericedouard.life.answers.RequestForOwner.Option
import com.ericedouard.life.answers.RequestThreadItem
import com.ericedouard.life.answers.SendTap
import com.ericedouard.life.answers.answer
import com.ericedouard.life.answers.canRevise
import com.ericedouard.life.answers.canSend
import com.ericedouard.life.answers.cardWords
import com.ericedouard.life.answers.change
import com.ericedouard.life.answers.deadlineLine
import com.ericedouard.life.answers.draftChangedLine
import com.ericedouard.life.answers.effect
import com.ericedouard.life.answers.hasCalendar
import com.ericedouard.life.answers.isAboutWho
import com.ericedouard.life.answers.isHandOver
import com.ericedouard.life.answers.isMissingCalendar
import com.ericedouard.life.answers.isPayment
import com.ericedouard.life.answers.isProofBlocked
import com.ericedouard.life.answers.isRecipientGuessed
import com.ericedouard.life.answers.isSend
import com.ericedouard.life.answers.isSentInPart
import com.ericedouard.life.answers.captchaSite
import com.ericedouard.life.answers.laterEffect
import com.ericedouard.life.answers.line
import com.ericedouard.life.answers.needsCalendar
import com.ericedouard.life.answers.needsFoot
import com.ericedouard.life.answers.phoneSignInNetwork
import com.ericedouard.life.answers.recipientName
import com.ericedouard.life.answers.takesSomethingElse
import com.ericedouard.life.answers.unavailableProofReason
import com.ericedouard.life.answers.whyNotSend
import com.ericedouard.life.blocks.LifeBlock
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.answers.browserPageSite
import com.ericedouard.life.connector.continueRuntimeApproval
import com.ericedouard.life.browserturn.BrowserTurnSnapshot
import com.ericedouard.life.browserturn.PageBrowserTurn
import com.ericedouard.life.browserturn.browserTurnCaption
import com.ericedouard.life.screen.BrowserTurnLaunch
import com.ericedouard.life.screen.ComputerScreenLaunch
import com.ericedouard.life.signin.AdminPart
import com.ericedouard.life.signin.AdminRuns
import com.ericedouard.life.signin.SignInPart
import com.ericedouard.life.signin.SiteSignIns
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.ChoiceCheckbox
import com.ericedouard.life.ui.ConfirmPill
import com.ericedouard.life.ui.LocalOpenLink
import com.ericedouard.life.ui.MIN_TOUCH_TARGET_DP
import com.ericedouard.life.ui.MarkdownWords
import com.ericedouard.life.ui.PICK_ONE_OR_MORE
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.heading
import com.ericedouard.life.ui.holdsHeight
import com.ericedouard.life.ui.ifItFits
import com.ericedouard.life.ui.keepsRoomOnly
import com.ericedouard.life.ui.overItsLabel
import com.ericedouard.life.ui.isLargeText
import com.ericedouard.life.ui.small
import com.ericedouard.life.ui.springPress
import java.time.Instant
import java.time.ZoneId
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/**
 * A card Life asks him: its title, why, the draft exactly as it would go (in its dashed outline), and its one-tap
 * answers, the recommended one full width. Answers that need words open the composer. `check` asks Life what became of an answer that may have gone; `cardNow` is
 * `Answers.answer`'s; `discard` takes a draft away with its Undo.
 */
@Composable
fun RequestCard(
    ask: RequestThreadItem, answers: Answers, cardNow: () -> RequestForOwner?, check: () -> Unit, discard: (Option) -> Unit,
    signIns: SiteSignIns, refresh: () -> Unit, onSkip: (() -> Unit)? = null,
    onDone: (() -> Unit)? = null, contextContent: (@Composable (String) -> Unit)? = null,
    onSubmitted: (() -> Unit)? = null, visualContent: (@Composable (LifeBlock.Visual) -> Unit)? = null,
    onToast: ((String) -> Unit)? = null,
    everyone: List<Party> = emptyList(),
    onLoadPeople: (suspend () -> Unit)? = null,
    api: () -> LifeAPI? = { null },
    onOpenMedia: ((List<RequestMediaItem>, Int) -> Unit)? = null,
    adminRuns: AdminRuns? = null,
    onOpenEncryption: (() -> Unit)? = null,
    onChooseCalendar: (() -> Unit)? = null,
    onOpenComputerScreen: ((ComputerScreenLaunch) -> Unit)? = null,
    onOpenBrowserTurn: ((BrowserTurnLaunch) -> Unit)? = null,
    onLocalActivityChanged: ((Boolean) -> Unit)? = null,
    onSignInNetwork: ((String) -> Unit)? = null,
    draftEdits: DraftEditStore? = null,
    onCommitEdit: (() -> Unit)? = null,
    dictationHost: DictationHost? = null,
    partyPicture: (@Composable (Party) -> ImageBitmap?)? = null,
    showHeader: Boolean = true,
    framed: Boolean = true,
    showDeadlineLine: Boolean = true,
    /** Life's record says it went, while this card gives way to its row. */
    isSentOnRecord: Boolean = false,
    matterLine: (@Composable () -> Unit)? = null,
    /** Opens the whole request, for a card in the thread that leaves some of it out. */
    openRequest: (() -> Unit)? = null,
    /** Confirmed bubbles and stop reason from closed `remainderOf` ancestors, when this card is a remainder. */
    remainderChain: com.ericedouard.life.answers.RemainderChain? = null,
    /** The page's composer changes the draft (a chat's, on its own page): the card has its pencil and sparkle, no field. */
    editsInComposer: Boolean = false,
    /** He writes a message of his own, which takes this draft's place: its answers give way to that. */
    isFaded: Boolean = false,
    /** His own message is on its way, or went, in the draft's place: what its row says, and his words. */
    replacing: DraftAside? = null,
    own: OwnInPlace? = null,
    /** Opens the question of who its draft goes to, a card of its own. */
    onCheckWho: ((String) -> Unit)? = null,
    /** What holds its Send that he can lift: this phone's pairing, or its network's sign-in. */
    heldSendLine: (@Composable () -> Unit)? = null,
    /** Signs in to the Google account that refused its Send, over the page; Send still waits for his tap. */
    googleSignIn: (@Composable (address: String, close: () -> Unit) -> Unit)? = null,
    /** Opens the computer's Automation settings for the app that refused its Send, over the page; Send still waits for his tap. */
    allowAutomation: (@Composable (target: AnswerResult.AutomationTarget, close: () -> Unit) -> Unit)? = null,
) {
    val brand = Brand.current
    val card = ask.card
    val states by answers.states.collectAsStateWithLifecycle()
    val cardAnswers by answers.cardAnswers.collectAsStateWithLifecycle()
    val queued by answers.queued.collectAsStateWithLifecycle()
    val saving by answers.savingRefs.collectAsStateWithLifecycle()
    val isOutOfReach by answers.isOutOfReach.collectAsStateWithLifecycle()
    val unsure by answers.unsureSends.collectAsStateWithLifecycle()
    val flows by signIns.flows.collectAsStateWithLifecycle()
    val adminFlows = adminRuns?.flows?.collectAsStateWithLifecycle()?.value.orEmpty()
    val cardAnswer = cardAnswers[ask.ref]?.takeIf { card?.cardVersion == null || it.rootVersion == null || it.rootVersion == card.cardVersion }
    val state = if (cardAnswer != null || card == null) states[ask.ref] else null
    val given = cardAnswer?.request ?: answers.answerGiven(ask.ref, card?.cardVersion)?.takeIf { card == null || it.cardVersion == null || it.cardVersion == card.cardVersion }
    val clock = hisClock()
    val openLink = LocalOpenLink.current
    val now = Instant.now()
    var tappedId by remember(ask.ref, card?.cardVersion) { mutableStateOf<String?>(null) }
    var moreOpen by remember(ask.ref, card?.cardVersion) { mutableStateOf(false) }
    var hasMultiSelectTicks by remember(ask.ref, card?.cardVersion) { mutableStateOf(false) }
    var signingInTo by remember(ask.ref) { mutableStateOf<String?>(null) }
    var allowing by remember(ask.ref) { mutableStateOf<AnswerResult.AutomationTarget?>(null) }
    val active = draftEdits?.answer?.takeIf { it.ref == ask.ref && it.cardVersion == card?.cardVersion }
    val activeComposerOption = active?.let { it.option ?: SOMETHING_ELSE_ID }
    val isPickingPerson = active?.naming == true
    LaunchedEffect(ask.ref, card?.cardVersion, ask.takesHandEdit) {
        draftEdits?.cardVersionChanged(ask.ref, card?.cardVersion.takeIf { ask.takesHandEdit }, card?.hasCalendar == true)
    }
    var earlierDraftState by remember { mutableStateOf(EarlierDraftState()) }
    val draftWordsKey = (ask.draft ?: card?.draft)?.bubbleWords
    LaunchedEffect(ask.ref, card?.replaces, card?.remainderOf, draftWordsKey) {
        if (card?.remainderOf == null) {
            earlierDraftState = earlierDraftState.advance(
                currentRef = ask.ref,
                replacesRef = card?.replaces,
                currentWords = draftWordsKey,
            )
        }
    }
    val isSavingEdit = draftEdits?.isSavingEdit(ask.ref, (card ?: ask.asked)?.cardVersion) == true
    val isEditingDraft = draftEdits?.isEditing(ask.ref) == true
    /** The card whose Send Life refused because its draft had changed, until he taps again. */
    var refusedCard by remember(ask.ref) { mutableStateOf<RequestForOwner?>(null) }
    LaunchedEffect(state) {
        if (state is ActionState.Failed) tappedId = null
        if ((state as? ActionState.Failed)?.failure?.isDraftChanged == true) refusedCard = card else if (state != null) refusedCard = null
    }
    LaunchedEffect(isPickingPerson, moreOpen, tappedId, hasMultiSelectTicks, isEditingDraft, isSavingEdit, activeComposerOption, signingInTo, allowing) {
        onLocalActivityChanged?.invoke(
            isPickingPerson || moreOpen || tappedId != null || hasMultiSelectTicks || isEditingDraft || isSavingEdit || activeComposerOption != null ||
                signingInTo != null || allowing != null,
        )
    }
    signingInTo?.let { address -> googleSignIn?.invoke(address) { signingInTo = null } }
    allowing?.let { target -> allowAutomation?.invoke(target) { allowing = null } }
    val pairingId = api()?.pairingId
    var failedReviewFileIDs by remember(ask.ref, card?.cardVersion, pairingId) { mutableStateOf(emptySet<String>()) }
    var loadedReviewFileIDs by remember(ask.ref, card?.cardVersion, pairingId) { mutableStateOf(emptySet<String>()) }
    var reviewReloadAttempt by remember(ask.ref) { mutableStateOf(0) }
    val activeLoadedReviewIDs: Set<String> = if (card?.reviewFiles.isNullOrEmpty()) emptySet() else loadedReviewFileIDs
    val containerModifier = if (framed) {
        Modifier.fillMaxWidth().background(brand.card, RoundedCornerShape(Brand.block)).padding(16.dp)
    } else {
        Modifier.fillMaxWidth()
    }
    // A sent card says so until its row takes its place: the read that closes it forgets this phone's own run.
    val doneTick = doneTickLabel(state, given, card) ?: "✓ Sent".takeIf { isSentOnRecord }
    val isHeld = doneTick != null || holdsStill(state, given, card)
    val activeRequest = cardAnswer?.request ?: answers.runningAnswer(ask.ref)
    val isRelaunchBusy = ask.state == RequestThreadItem.State.UNDER_WAY && state?.isRunning != true && activeRequest == null && tappedId == null && !isSentOnRecord
    val activeTappedId = when {
        activeRequest != null && card?.multiSelect == true && activeRequest.options.size > 1 -> MULTI_SELECT_DONE_ID
        activeRequest != null && activeRequest.options.isEmpty() && activeRequest.note != null -> SOMETHING_ELSE_ID
        activeRequest != null -> activeRequest.options.firstOrNull() ?: tappedId
        isRelaunchBusy && !isOutOfReach -> card?.options?.firstOrNull { it.outgoing }?.id ?: tappedId
        else -> tappedId
    }
    var isStillWorking by remember(ask.ref) { mutableStateOf(false) }
    val heardAt = answers.heardAt(ask.ref)
    LaunchedEffect(heardAt) {
        isStillWorking = false
        if (heardAt != null) {
            val elapsedMs = java.time.Duration.between(heardAt, Instant.now()).toMillis()
            delay((MacSilence.STILL_WORKING_AFTER.toMillis() - elapsedMs).coerceAtLeast(0L))
            if (answers.heardAt(ask.ref) == heardAt) isStillWorking = true
        }
    }
    if (doneTick != null && activeTappedId != null && onDone != null) {
        LaunchedEffect(doneTick) {
            delay(AUTO_RETURN_MILLIS)
            onDone()
        }
    }
    val purchaseCard = card ?: ask.asked
    if (purchaseCard?.isPurchase == true || ask.closed?.purchaseResult != null) {
        androidx.compose.runtime.key(ask.ref, purchaseCard?.cardVersion, pairingId) {
            PurchaseCard(
                ask, purchaseCard, answers, signIns.saved, api, cardNow, refresh,
                openBrowserTurn = { onOpenBrowserTurn?.invoke(it) },
                busy = state?.isRunning == true || state is ActionState.Succeeded || queued.any { it.request.ref == ask.ref },
                offline = isOutOfReach, modifier = containerModifier,
            )
        }
        return
    }
    val pluginCard = ask.pluginCard
    if (pluginCard != null && !ask.isAnswerable && doneTick == null) {
        Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(28.dp)) {
            PluginCardSummary(pluginCard, question = listOfNotNull(ask.question, ask.title).firstOrNull { it.isNotBlank() } ?: pluginCard.name)
            Line(closedLine(ask, state, given, clock))
        }
        return
    }
    if (pluginCard != null && card != null) {
        Column(
            Modifier.holdsHeight(isHeld).fillMaxWidth(),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            if (queued.any { it.request.ref == ask.ref }) {
                if (ask.ref in saving) return@Column Line(CardLine("Saving…"))
                Line(CardLine("Goes when your computer is back. If anything changed by then, Life shows you again before closing."))
                Pill("Cancel", primary = false) { answers.cancelQueued(ask.ref) }
                return@Column
            }
            val offered = card.offered(state, given, unsure, isOutOfReach, failedReviewFileIDs, activeLoadedReviewIDs)
            val isAnyBusy = (state?.isRunning == true || (isRelaunchBusy && !isOutOfReach)) && activeTappedId != null
            val isAnyConfirmed = doneTick != null && activeTappedId != null
            val isSaidOnButton = isHeld && state?.isRunning == true && offered.any { it.id == activeTappedId }
            val failureLine = openLine(state, given, card, unsure, clock)?.takeUnless { doneTick != null || isSaidOnButton }
            PluginCardFullContent(
                card = card,
                plugin = pluginCard,
                options = offered,
                primaryOption = card.primaryOption(failedReviewFileIDs, activeLoadedReviewIDs)?.takeIf { it in offered },
                isAnyBusy = isAnyBusy,
                activeTappedId = activeTappedId,
                busyStatusFor = { option ->
                    if (isAnyBusy && activeTappedId == option.id && isStillWorking) "Still working" else null
                },
                confirmedLabelFor = { option ->
                    if (!isAnyConfirmed || activeTappedId != option.id) null
                    else pluginCard.outcomeOf(listOf(option.id)) ?: option.doneLabel
                },
                isHiddenOption = { optionId -> (isAnyBusy || isAnyConfirmed) && activeTappedId != optionId },
                labelFor = { option -> card.buttonLabel(option, state, given, isTapMayBeLost = given?.let(answers::isTapMayBeLost) == true) },
                failureLine = failureLine,
                onTap = { option ->
                    tappedId = option.id
                    card.answer(option)?.let {
                        if (answers.answer(it, card, DRAWN_DRAFT_FIELDS, cardNow, failedReviewFileIDs, activeLoadedReviewIDs) != null) {
                            onSubmitted?.invoke()
                        } else {
                            tappedId = null
                        }
                    }
                },
            )
        }
        return
    }
    Column(
        Modifier.holdsHeight(isHeld || isFaded).then(containerModifier),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        val title = ask.title ?: ask.question ?: ask.ref
        if (openRequest != null) {
            ViewRequestHeader(title.takeIf { showHeader }, openRequest)
        } else if (showHeader) {
            RequestCardHeader(title, matterLine)
        }
        ask.question?.takeIf { it != ask.title }?.let { BasicText(it, style = body(brand.ink)) }
        if (showDeadlineLine) card?.deadlineLine(clock)?.let { Line(CardLine(it)) }
        card?.cardWords?.forEach { word ->
            when (word) {
                is CardWord.Sentence -> MarkdownWords(word.words)
                is CardWord.Said -> Row(Modifier.fillMaxWidth().height(IntrinsicSize.Min), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    Box(Modifier.width(2.dp).fillMaxHeight().background(brand.muted.copy(alpha = 0.4f)))
                    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        BasicText(word.said.text, style = body(brand.ink))
                        word.said.line(clock).takeIf { it.isNotEmpty() }?.let { BasicText(it, style = small(brand.muted)) }
                    }
                }
            }
        }
        card?.activeVisual?.let { visual ->
            if (visualContent != null) visualContent(visual) else MarkdownWords(visual.fallback)
        }
        ask.context?.takeIf { it.isNotBlank() }?.let { ctx -> if (contextContent != null) contextContent(ctx) else MarkdownWords(ctx) }
        val contextGallery = remember(card?.ref, card?.lifeLinks) {
            card?.let { RequestMediaGallery.contextPictures(it.ref, it.lifeLinks) }
        }
        if (card != null && card.reviewFiles.isNotEmpty()) {
            RequestReviewFilesView(
                card = card,
                api = api,
                isOutOfReach = isOutOfReach,
                reloadAttempt = reviewReloadAttempt,
                failedFileIDs = failedReviewFileIDs,
                onFileStateChanged = { fileID, loadState ->
                    when (loadState) {
                        RequestMediaLoadState.LOADED -> {
                            failedReviewFileIDs = failedReviewFileIDs - fileID
                            loadedReviewFileIDs = loadedReviewFileIDs + fileID
                        }
                        RequestMediaLoadState.FAILED -> {
                            failedReviewFileIDs = failedReviewFileIDs + fileID
                            loadedReviewFileIDs = loadedReviewFileIDs - fileID
                        }
                        RequestMediaLoadState.LOADING -> {
                            failedReviewFileIDs = failedReviewFileIDs - fileID
                            loadedReviewFileIDs = loadedReviewFileIDs - fileID
                        }
                    }
                },
                onRetry = {
                    failedReviewFileIDs = emptySet()
                    loadedReviewFileIDs = emptySet()
                    reviewReloadAttempt++
                    refresh()
                },
                onOpen = onOpenMedia,
            )
        } else if (contextGallery != null && !contextGallery.isEmpty) {
            RequestMediaGalleryView(
                gallery = contextGallery,
                api = api,
                reloadToken = if (isOutOfReach) "offline" else "online",
                onOpen = onOpenMedia,
            )
        }
        val toastContext = LocalContext.current
        val tell: (String) -> Unit = onToast ?: { msg -> android.widget.Toast.makeText(toastContext, msg, android.widget.Toast.LENGTH_SHORT).show() }
        // Handing over hands the agent this goal: he sees it before he does.
        card?.goal?.takeIf { card.options.any(card::isHandOver) }?.let { BasicText(it, style = body(brand.ink)) }
        card?.plan?.takeIf { it.isNotEmpty() }?.let { PlanSentences(it) }
        card?.takeIf { it.needs.isNotEmpty() }?.let { CardNeedsSection(it, openLink, tell) }
        card?.computerHandoff?.let { handoff -> ComputerHandoffStatusView(handoff, card.desktopSurface) }
        val isHoldingSend = isSavingEdit || isEditingDraft || draftEdits?.changingRef == ask.ref
        ask.draft?.let { draft ->
            val shownCard = card ?: ask.asked
            val editableCard = shownCard?.takeIf {
                draftEdits != null && onCommitEdit != null && ask.takesHandEdit && it.canHandEdit && !isOutOfReach && !isSavingEdit
            }
            LaunchedEffect(ask.ref, shownCard?.cardVersion, draft.bubbleWords) {
                draftEdits?.draftShown(ask.ref, draft.bubbleWords, shownCard?.cardVersion)
            }
            // The page's composer closes its own edits, and keeps the words of one whose draft went.
            if (!editsInComposer) DisposableEffect(draftEdits, ask.ref) {
                onDispose {
                    if (draftEdits?.isEditing(ask.ref) == true) draftEdits.cancel()
                }
            }
            val activeEdit = draftEdits?.activeEdit()?.takeIf { it.ref == ask.ref }
            val overlayWords = draftEdits?.editedWords(ask.ref, shownCard?.cardVersion)
            earlierDraftState.earlierWords?.takeIf { ask.isAnswerable }?.let { previous ->
                val party = shownCard?.likelyPeople?.firstOrNull { !it.isOwner }
                val faceName = party?.name ?: shownCard?.takeUnless { it.isRecipientGuessed }?.let { it.recipientName ?: draft.to }
                EarlierDraftRow(
                    words = previous,
                    faceName = faceName,
                    isOrganization = party?.kind == Party.Kind.ORGANIZATION,
                    picture = party?.let { partyPicture?.invoke(it) },
                )
            }
            val beginEdit: ((Int) -> Unit)? = if (editableCard == null || draftEdits == null) null else { index ->
                if (activeEdit != null) {
                    draftEdits.selectBubble(index)
                } else {
                    draftEdits.begin(
                        DraftEdit(
                            ref = ask.ref,
                            matter = editableCard.matter?.id,
                            original = draft.bubbleWords,
                            cardVersion = editableCard.cardVersion,
                            bubble = index,
                        ),
                    )
                }
            }
            FadedDraft(isFaded && own == null) { DraftBlock(
                draft,
                shownCard,
                clock,
                deliveryOf(
                    ask, state, given, unsure,
                    isTapMayBeLost = given?.let(answers::isTapMayBeLost) == true,
                    isOutOfReach = isOutOfReach,
                ),
                editingBubble = activeEdit?.bubble,
                editedWords = overlayWords,
                priorBubbles = remainderChain?.sentBubbles.orEmpty(),
                onTapBubble = beginEdit.takeIf { replacing == null },
                own = own,
            ) }
            if (editsInComposer && editableCard != null && card?.changeUnderWay(state, given) == null && state?.isRunning != true && doneTick == null) {
                Row(Modifier.align(Alignment.End).keepsRoomOnly(isFaded), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    DraftKey(R.drawable.ic_pencil, "Edit draft", isOn = activeEdit != null) { beginEdit?.invoke(activeEdit?.bubble ?: 0) }
                    if (editableCard.canRevise) DraftKey(R.drawable.ic_sparkle, "Ask Life to change it", isOn = draftEdits?.changingRef == ask.ref) {
                        if (draftEdits?.changingRef == ask.ref) draftEdits.closeChange() else draftEdits?.beginChange(ask.ref)
                    }
                }
            }
            if (isSavingEdit) {
                Line(CardLine("Saving…"))
            }
            if (activeEdit != null && onCommitEdit != null && !editsInComposer) {
                val submission = draftEdits.captureSubmission()
                HandEditDraftBar(
                    edit = activeEdit,
                    words = draftEdits.activeWords(),
                    canDone = submission?.isComplete == true,
                    isOutOfReach = isOutOfReach,
                    onWordsChange = draftEdits::setWords,
                    onCancelBubble = draftEdits::undoBubble,
                    onDone = onCommitEdit,
                    dictationHost = dictationHost,
                    dictationTarget = "draft-edit:${ask.ref}:${activeEdit.bubble}",
                )
            }
        }
        val draftGallery = remember(card?.ref, ask.draft?.files) {
            card?.let { c -> ask.draft?.let { d -> RequestMediaGallery.draftPhotos(c.ref, d.files) } }
        }
        if (draftGallery != null && !draftGallery.isEmpty) {
            RequestMediaGalleryView(
                gallery = draftGallery,
                api = api,
                reloadToken = if (isOutOfReach) "offline" else "online",
                onOpen = onOpenMedia,
            )
        }
        card?.needsFoot?.let { Line(CardLine(it)) }
        if (!ask.isAnswerable && doneTick == null || card == null) {
            // Life may ask it again: that is another sign-in or admin run.
            LaunchedEffect(flows[ask.ref], adminFlows[ask.ref]) {
                signIns.left(ask.ref)
                adminRuns?.left(ask.ref)
            }
            Line(closedLine(ask, state, given, clock))
            if (ask.canContinueRuntimeApproval) {
                val scope = rememberCoroutineScope()
                var isContinuing by remember(ask.ref) { mutableStateOf(false) }
                var isContinued by remember(ask.ref) { mutableStateOf(false) }
                var continueError by remember(ask.ref) { mutableStateOf<String?>(null) }
                Column(Modifier.fillMaxWidth().padding(top = 14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    if (isContinued) {
                        Box(
                            Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(50))
                                .background(brand.tint)
                                .heightIn(min = MIN_TOUCH_TARGET_DP.dp)
                                .padding(horizontal = 20.dp, vertical = 12.dp),
                            contentAlignment = Alignment.Center,
                        ) {
                            BasicText(
                                "✓ Continuing task",
                                style = TextStyle(
                                    fontWeight = FontWeight.SemiBold,
                                    fontSize = 16.sp,
                                    textAlign = TextAlign.Center,
                                    color = brand.ok,
                                ),
                            )
                        }
                    } else {
                        val isOff = isOutOfReach || isContinuing
                        Box(
                            Modifier
                                .fillMaxWidth()
                                .alpha(if (isOff) 0.45f else 1f)
                                .clip(RoundedCornerShape(50))
                                .background(brand.ink)
                                .clickable(enabled = !isOff, role = Role.Button) {
                                    val client = api() ?: run {
                                        continueError = "Your computer isn’t connected."
                                        return@clickable
                                    }
                                    isContinuing = true
                                    continueError = null
                                    scope.launch {
                                        runCatching { client.continueRuntimeApproval(ask.ref) }
                                            .onSuccess {
                                                isContinuing = false
                                                isContinued = true
                                                refresh()
                                            }
                                            .onFailure { err ->
                                                isContinuing = false
                                                continueError = err.message?.takeIf { it.isNotBlank() } ?: "Could not continue task."
                                            }
                                    }
                                }
                                .heightIn(min = MIN_TOUCH_TARGET_DP.dp)
                                .padding(horizontal = 20.dp, vertical = 12.dp),
                            contentAlignment = Alignment.Center,
                        ) {
                            if (isContinuing) {
                                CircularProgressIndicator(
                                    modifier = Modifier.size(18.dp),
                                    strokeWidth = 2.dp,
                                    color = brand.page,
                                )
                            } else {
                                BasicText(
                                    "Continue task",
                                    style = TextStyle(
                                        fontWeight = FontWeight.SemiBold,
                                        fontSize = 16.sp,
                                        textAlign = TextAlign.Center,
                                        color = brand.page,
                                    ),
                                )
                            }
                        }
                    }
                    continueError?.let { Line(CardLine(it, isProblem = true)) }
                }
            }
            val send = card?.takeIf { ask.state == RequestThreadItem.State.SCHEDULED }?.options?.firstOrNull { it.outgoing }
            if (send != null) {
                val isOff = isOutOfReach || state?.isRunning == true || isHoldingSend
                FlowRow(
                    Modifier.alpha(if (isOff) 0.45f else 1f),
                    horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Pill("Cancel", primary = false) { if (!isOff) answers.tell(AnswerRequest.unscheduling(ask.ref)) }
                    Pill("Send now", primary = false) {
                        if (!isOff) card.answer(send)?.let { answers.answer(it.copy(sendAtOnce = true), card, DRAWN_DRAFT_FIELDS, cardNow) }
                    }
                }
            }
            return@Column
        }
        if (queued.any { it.request.ref == ask.ref }) {
            if (ask.ref in saving) return@Column Line(CardLine("Saving…"))
            Line(CardLine("Goes when your computer is back. If anything changed by then, Life shows you again before closing."))
            Pill("Cancel", primary = false) { answers.cancelQueued(ask.ref) }
            return@Column
        }
        if (isFaded) {
            Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.CenterEnd) { AsideLine(replacing ?: DraftAside.RemovedByYours) }
            return@Column
        }
        val changing = card.changeUnderWay(state, given)
        val draft = card.draft?.let { DraftAnswers(card.options, card.askAgainAt, card.isPayment) }
        val offered = card.offered(state, given, unsure, isOutOfReach, failedReviewFileIDs, activeLoadedReviewIDs)
            .let { all -> draft?.inOrder?.filter { it in all } ?: all }
        val buttons = card.splitButtons(offered, draft)
        val mainOptions = buttons.main
        // Where he tapped says it, when it is drawn: a line above would push it down.
        val isSaidOnButton = isHeld && state?.isRunning == true &&
            ((card.multiSelect && activeTappedId == MULTI_SELECT_DONE_ID) || activeTappedId == SOMETHING_ELSE_ID || mainOptions.any { it.id == activeTappedId })
        val block = card.sendBlock(state, given)?.takeIf { state?.isRunning != true && !card.isUnsure(state, given, unsure) }
        val isSaidByBlock = block != null && (state as? ActionState.Failed)?.failure?.wrote != null
        val stopChainLine = remainderChain?.stopLine(card.draft?.bubbleWords?.size ?: 0)?.let { CardLine(it, isProblem = true) }
        val changedLine = refusedCard?.takeIf { state == null && it.cardVersion != card.cardVersion }
            ?.let { CardLine(draftChangedLine(it.draft, card.draft, isTimeChanged = it.sendAt != card.sendAt), isProblem = true) }
        val failureLine = (changedLine ?: openLine(state, given, card, unsure, clock) ?: stopChainLine)?.takeUnless {
            doneTick != null || isSaidByBlock || isSaidOnButton || isSavingEdit || (changing != null && state?.isRunning == true)
        }
        if (state?.isRunning != true && card.isUnsure(state, given, unsure)) {
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Pill("Check", primary = false, onClick = check)
                card.chatAddress?.let { address -> Pill("Open ${NetworkName.of(card.draft?.channel)}", primary = false) { openLink(address) } }
            }
        }
        if (changing != null) {
            Line(changing)
            if (!isOutOfReach && !(state?.isRunning == true && given?.stopRevise == true)) Pill("Stop", primary = false) { answers.tell(AnswerRequest.stoppingRevision(ask.ref)) }
            return@Column
        }
        if (card.change(null)?.state == DraftChange.State.NOT_CHANGED) Line(CardLine("Not changed"))
        block?.let { wrote ->
            Column(Modifier.semantics(mergeDescendants = true) {}, verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Line(CardLine("${wrote.by} wrote in the meantime", isProblem = true))
                if (wrote.text.isNotEmpty()) BasicText(wrote.text, style = small(brand.ink), maxLines = 4, overflow = TextOverflow.Ellipsis)
            }
            if (card.canRevise && !isOutOfReach) Pill("Update draft", primary = false) {
                if (draftEdits?.isEditing(ask.ref) == true) draftEdits.cancel()
                answers.answer(AnswerRequest.revising(ask.ref, UPDATE_WORDS, card.cardVersion), card, DRAWN_DRAFT_FIELDS, cardNow, failedReviewFileIDs, activeLoadedReviewIDs)
            }
        }
        val sendAt = aheadOrNull(card.sendAt)
        sendAt?.let { state?.result?.scheduledFor?.let { at -> clock.goes(at, now) } ?: clock.sendDayBefore(it, now) }?.let { Line(CardLine(it)) }
        val isSendWaiting = isHoldingSend || block?.canSend == false || heldSendLine != null
        val oneTap = card.oneTapOptions(failedReviewFileIDs, activeLoadedReviewIDs)
        val signIn = card.signInHere
        val admin = card.adminHere.takeIf { adminRuns != null }
        val showComputer = card.showsComputerOption.takeIf { onOpenComputerScreen != null }
        val overflow = buttons.overflow
        val handledForms = (if (signIn != null) 1 else 0) + (if (admin != null) 1 else 0) + (if (showComputer != null) 1 else 0)
        val hasUnavailableProof = card.options.any { card.unavailableProofReason(it.id, failedReviewFileIDs) != null }
        val hasLoadingProof = !hasUnavailableProof && card.options.any { card.isProofBlocked(it, failedReviewFileIDs, activeLoadedReviewIDs) }
        // Who it goes to comes before its network's sign-in, one thing at a time.
        val whoToCheck = card.confirm.firstOrNull()?.ref?.takeIf {
            onCheckWho != null && !hasUnavailableProof && card.options.any { it.outgoing } &&
                card.whyNotSend(DRAWN_DRAFT_FIELDS, failedReviewFileIDs, activeLoadedReviewIDs) == CHECK_WHO_FIRST
        }
        if (card.options.any { it.outgoing } && !card.canSend(DRAWN_DRAFT_FIELDS, failedReviewFileIDs, activeLoadedReviewIDs)) {
            if (whoToCheck != null) CheckWhoLine { onCheckWho?.invoke(whoToCheck) }
            else if (!hasUnavailableProof) {
                card.whyNotSend(DRAWN_DRAFT_FIELDS, failedReviewFileIDs, activeLoadedReviewIDs)?.let { Line(CardLine(it)) }
            }
        } else if (hasLoadingProof) {
            Line(CardLine("Loading attached files…"))
        } else if (!hasUnavailableProof && !card.multiSelect && card.options.size > oneTap.size + handledForms) {
            Line(CardLine("More answers on your computer"))
        }
        if (isOutOfReach) (oneTap + listOfNotNull(signIn?.first, admin?.first, showComputer)).firstNotNullOfOrNull { SendTap.outOfReachReason(it, card) }?.let { Line(CardLine(it)) }
        if (heldSendLine != null && whoToCheck == null && state?.isRunning != true && doneTick == null && offered.any { it.outgoing }) heldSendLine()
        fun openComposer(id: String?, label: String, naming: Boolean = false) {
            tappedId = null
            draftEdits?.openAnswer(CardAnswer(card.ref, card.cardVersion, id, label, ask.title ?: card.title, card.matter?.id, naming))
        }
        val tap = { option: Option ->
            if (!(isSendWaiting && option.outgoing) && !card.isProofBlocked(option, failedReviewFileIDs, activeLoadedReviewIDs)) {
                tappedId = option.id
                when {
                    card.needsCalendar(option) -> {
                        tappedId = null
                        draftEdits?.choosesCalendar(card.ref, card.cardVersion)
                        onChooseCalendar?.invoke()
                    }
                    card.asker == "life" && option.id == "open_encryption" -> {
                        tappedId = null
                        onOpenEncryption?.invoke()
                    }
                    option.takes == Option.Takes.PERSON_OR_NAME -> {
                        answers.forget(ask.ref)
                        openComposer(option.id, "Who is this?", naming = true)
                    }
                    option.takes == Option.Takes.NOTE ->
                        openComposer(option.id, option.label)
                    option.id == draft?.discard?.id && !option.verifiesOwner -> {
                        answers.forget(ask.ref)
                        discard(option)
                    }
                    else -> {
                        card.answer(option)?.let {
                            val approval = if (option.outgoing) it.copy(approvedEdit = card.draft?.replacesMessage) else it
                            if (answers.answer(approval, card, DRAWN_DRAFT_FIELDS, cardNow, failedReviewFileIDs, activeLoadedReviewIDs) != null) {
                                onSubmitted?.invoke()
                            } else {
                                tappedId = null
                            }
                        }
                    }
                }
            }
            Unit
        }
        if (isPickingPerson) {
            PersonPickList(
                card = card,
                everyone = everyone,
                query = active?.let { draftEdits?.answerWords(it.target) }.orEmpty(),
                onLoadPeople = onLoadPeople,
                onPick = { party ->
                    draftEdits?.closeAnswer()
                    card.answer(Naming.Person(party.ref))?.let {
                        if (answers.answer(it, card, DRAWN_DRAFT_FIELDS, cardNow, failedReviewFileIDs, activeLoadedReviewIDs) != null) onSubmitted?.invoke()
                    else tappedId = null
                    }
                },
                onCreate = { name ->
                    draftEdits?.closeAnswer()
                    card.answer(Naming.Name(name))?.let {
                        if (answers.answer(it, card, DRAWN_DRAFT_FIELDS, cardNow, failedReviewFileIDs, activeLoadedReviewIDs) != null) onSubmitted?.invoke()
                    else tappedId = null
                    }
                },
                onBack = {
                    draftEdits?.closeAnswer()
                    tappedId = null
                },
            )
            return@Column
        }
        fun label(option: Option): String =
            if (card.needsCalendar(option)) CHOOSE_CALENDAR else card.buttonLabel(option, state, given, isTapMayBeLost = given?.let(answers::isTapMayBeLost) == true)
                .let { said -> if (option.outgoing && said == option.label) sendAt?.let { clock.sendLabel(said, it) } ?: said else said }
        val isAnyBusy = (state?.isRunning == true || (isRelaunchBusy && !isOutOfReach)) && activeTappedId != null
        val isAnyConfirmed = doneTick != null && activeTappedId != null
        fun busyStatusFor(option: Option): String? = when {
            !isAnyBusy || activeTappedId != option.id -> null
            option.role == Option.Role.SHOW_ON_COMPUTER -> "On your computer"
            isStillWorking -> "Still working"
            else -> null
        }
        fun confirmedLabelFor(option: Option): String? = when {
            !isAnyConfirmed || activeTappedId != option.id -> null
            option.outgoing -> ""
            else -> option.doneLabel ?: "Done"
        }
        fun isHiddenOption(optionId: String): Boolean =
            (isAnyBusy || isAnyConfirmed) && activeTappedId != optionId
        val phoneSignIn = card.phoneSignInNetwork
        if (phoneSignIn != null && onSignInNetwork != null && !isOutOfReach) {
            Pill("Sign in here", primary = true, Modifier.fillMaxWidth()) { onSignInNetwork(phoneSignIn) }
        }
        fun optionAlpha(option: Option): Float = if (isSendWaiting && option.outgoing) 0.45f else 1f
        signIn?.let { (option, need) ->
            SignInPart(card, option, need, flows[ask.ref], signIns, isOutOfReach, isPick = card.primaryOption(failedReviewFileIDs, activeLoadedReviewIDs) == null, refresh)
        }
        val captchaSite = card.captchaSite?.takeIf { ask.isAnswerable }
        captchaSite?.let { site ->
            val held = flows[ask.ref]
            PageBrowserTurn(
                ref = card.ref,
                cardVersion = card.cardVersion,
                site = site,
                snapshot = held?.let {
                    BrowserTurnSnapshot(
                        view = it.view,
                        actions = it.actions,
                        isChecking = it.isChecking,
                        isDone = it.isDone,
                        isActive = it.step == SiteSignIns.Step.Captcha,
                        said = it.said,
                        cardVersion = it.cardVersion,
                        notLanded = it.notLanded,
                    )
                },
                onOpen = { signIns.open(card, SiteSignIns.Step.Captcha) },
                onLeave = { signIns.left(card.ref) },
                onFollow = { signIns.followBrowserTurn(card.ref) },
                onPress = { x, y -> signIns.pressBrowserTurn(card.ref, x, y) },
                onDrag = { fx, fy, tx, ty -> signIns.dragBrowserTurn(card.ref, fx, fy, tx, ty) },
                refresh = refresh,
            )
        }
        if (admin != null && adminRuns != null) {
            AdminPart(
                card = card,
                option = admin.first,
                command = admin.second,
                held = adminFlows[ask.ref],
                adminRuns = adminRuns,
                isOutOfReach = isOutOfReach,
                isPick = card.primaryOption(failedReviewFileIDs, activeLoadedReviewIDs) == null && signIn == null,
                refresh = refresh,
            )
        }
        val browserPageSite = card.browserPageSite?.takeIf { ask.isAnswerable }
        if (browserPageSite != null && onOpenBrowserTurn != null) {
            OpenCheckout(BrowserTurnLaunch(card, browserPageSite), isOutOfReach, onOpenBrowserTurn)
        }
        if (showComputer != null && onOpenComputerScreen != null && !isOutOfReach) {
            Pill(
                text = showComputer.label,
                primary = browserPageSite == null && card.primaryOption(failedReviewFileIDs, activeLoadedReviewIDs) == null && signIn == null && admin == null,
                modifier = Modifier.fillMaxWidth(),
                onClick = { card.computerLaunch?.let(onOpenComputerScreen) },
            )
        }
        // On a request with no draft, keep 24 dp between the description and the first answer (10 dp column gap + 14 dp).
        Column(
            Modifier.fillMaxWidth().padding(top = if (ask.draft == null) 14.dp else 0.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
        @Composable
        fun SomethingElse() {
            if (card.takesSomethingElse) {
                OptionButton(
                    label = "Something else",
                    isPrimary = activeComposerOption == SOMETHING_ELSE_ID,
                    isBusy = isAnyBusy && activeTappedId == SOMETHING_ELSE_ID,
                    busyStatus = if (isAnyBusy && activeTappedId == SOMETHING_ELSE_ID && isStillWorking) "Still working" else null,
                    confirmedLabel = if (isAnyConfirmed && activeTappedId == SOMETHING_ELSE_ID) "Done" else null,
                    isHidden = isHiddenOption(SOMETHING_ELSE_ID),
                ) {
                    openComposer(null, "Something else")
                }
            }
        }
        if (card.multiSelect) {
            RequestCardMultiSelectOptions(
                ask = ask, card = card, answers = answers, cardNow = cardNow, state = state, offered = offered,
                isOutOfReach = isOutOfReach, failedReviewFileIDs = failedReviewFileIDs, activeLoadedReviewIDs = activeLoadedReviewIDs,
                isAnyBusy = isAnyBusy, isAnyConfirmed = isAnyConfirmed, activeTappedId = activeTappedId, isStillWorking = isStillWorking,
                now = now, clock = clock, label = ::label, busyStatusFor = ::busyStatusFor, confirmedLabelFor = ::confirmedLabelFor,
                isHiddenOption = ::isHiddenOption, onTicksChanged = { hasMultiSelectTicks = it }, onTappedId = { tappedId = it },
                onSubmitted = onSubmitted, tap = tap, somethingElse = { SomethingElse() },
            )
        } else key(card.isMissingCalendar) { // A press begun on Choose calendar never ends on Add.
            RequestCardSingleSelectOptions(
                ask = ask, card = card, answers = answers, state = state, given = given, mainOptions = mainOptions,
                failedReviewFileIDs = failedReviewFileIDs, activeLoadedReviewIDs = activeLoadedReviewIDs,
                activeComposerOption = activeComposerOption, isAnyBusy = isAnyBusy, isAnyConfirmed = isAnyConfirmed,
                activeTappedId = activeTappedId, now = now, clock = clock, label = ::label, busyStatusFor = ::busyStatusFor,
                confirmedLabelFor = ::confirmedLabelFor, isHiddenOption = ::isHiddenOption, optionAlpha = ::optionAlpha,
                tap = tap, somethingElse = { SomethingElse() },
            )
        }
        key(ask.ref, card.cardVersion) {
            val isSendOffered = changedLine == null && block == null && offered.any { it.outgoing }
            FailureRoom(
                failureLine?.let { line ->
                    CardFailure(
                        line,
                        googleAddress = card.googleAddressToSignIn(state, given, unsure)?.takeIf { googleSignIn != null && isSendOffered },
                        automationTarget = card.automationToAllow(state, given, unsure)?.takeIf { allowAutomation != null && isSendOffered },
                        offersSettings = (state as? ActionState.Failed)?.failure?.missing != null,
                    )
                },
                onSignIn = { signingInTo = it },
                onAllow = { allowing = it },
            )
        }
        }
        captchaSite?.let { BasicText(browserTurnCaption(it), style = small(brand.muted)) }
        val isAnswering = isAnyBusy || isAnyConfirmed
        RequestCardFooterRow(
            ask = ask, card = card, draft = draft, answers = answers, state = state, given = given,
            hasCaptchaSite = captchaSite != null, overflow = overflow, isAnswering = isAnswering,
            now = now, clock = clock, moreOpen = moreOpen, onMoreOpenChange = { moreOpen = it },
            onSkip = onSkip, tap = tap,
        )
        // They keep their room while his answer runs, and come back in it if it does not go.
        val edits = card.quickEdits(state.takeUnless { isAnswering }, given.takeUnless { isAnswering }, unsure, isOutOfReach)
        // In the page's composer they stand over its field, under the sparkle.
        if (edits.isNotEmpty() && !editsInComposer) {
            RequestCardQuickEdits(ask, card, edits, isAnswering, answers, draftEdits, cardNow, failedReviewFileIDs, activeLoadedReviewIDs)
        }
    }
}

/** What an event card's Add says while no calendar is set for it. */
internal const val CHOOSE_CALENDAR = "Choose calendar"

/** What Life is asked when his Send was stopped by someone's message. */
private const val UPDATE_WORDS = "Update it for their new message"
private const val AUTO_RETURN_MILLIS = 1_000L
internal const val SOMETHING_ELSE_ID = "life.something-else"
