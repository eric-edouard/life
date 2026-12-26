package com.ericedouard.life.voice

import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.LocalIndication
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.ericedouard.life.App
import com.ericedouard.life.R
import com.ericedouard.life.answers.ActionState
import com.ericedouard.life.answers.AnswerRequest
import com.ericedouard.life.answers.CardWalk
import com.ericedouard.life.answers.HisClock
import com.ericedouard.life.answers.Naming
import com.ericedouard.life.answers.Party
import com.ericedouard.life.answers.RequestForOwner
import com.ericedouard.life.answers.answer
import com.ericedouard.life.answers.namingOption
import com.ericedouard.life.answers.namingSuggestions
import com.ericedouard.life.answers.suggestedParty
import com.ericedouard.life.cards.MAX_EVERYONE_SHOWN
import com.ericedouard.life.cards.hisClock
import com.ericedouard.life.cards.namingPeople
import com.ericedouard.life.cards.partyDisambiguationLine
import com.ericedouard.life.shell.Page
import com.ericedouard.life.shell.PageFrame
import com.ericedouard.life.shell.ScrollingColumn
import com.ericedouard.life.thread.ThreadRequestPresentation
import com.ericedouard.life.thread.ThreadRequestVerbPill
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Face
import com.ericedouard.life.ui.MIN_TOUCH_TARGET_DP
import com.ericedouard.life.ui.Motion
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.QuietNote
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.headline
import com.ericedouard.life.ui.heading
import com.ericedouard.life.ui.isReducedMotion
import com.ericedouard.life.ui.small
import com.ericedouard.life.ui.springPress
import java.time.Instant
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** Verb row opening the direct-to-deck voice naming flow (`VoicesRow.swift`). */
@Composable
internal fun VoicesRow(count: Int, isSoloOpen: Boolean = false, onOpen: () -> Unit) {
    if (count <= 0) return
    val brand = Brand.current
    Row(
        Modifier
            .fillMaxWidth()
            .heightIn(min = 48.dp)
            .clip(RoundedCornerShape(16.dp))
            .background(brand.card)
            .clickable(role = Role.Button, onClickLabel = ThreadRequestPresentation.Verb.START.label, onClick = onOpen)
            .padding(horizontal = 16.dp, vertical = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Icon(painterResource(R.drawable.ic_wave), contentDescription = null, Modifier.size(18.dp), tint = brand.ink)
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            BasicText(
                if (count == 1) "Name one voice" else "Name $count voices",
                style = heading(brand.ink),
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
            )
            BasicText(
                "Heard in your recordings",
                style = small(brand.muted),
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
        ThreadRequestVerbPill(verb = ThreadRequestPresentation.Verb.START, isPrimary = isSoloOpen)
    }
}

/**
 * Direct-to-deck voice naming flow (`VoicesFullScreenContent.swift`):
 * - Opens straight into the first open voice (or `initialRef`) with no list hop.
 * - Header shows the compact `1 of N` counter with `Skip` alone on the trailing edge.
 * - Swipeable `HorizontalPager` for multi-clip cards with quiet page indicator dots, live read-along highlighting,
 *   no preceding muted line, no progress bar, and no speed pill.
 * - Mixed-speaker clusters let the owner exclude outlier clips ("Different voice" / "Put back") with dynamic kept-clips
 *   copy, falling back cleanly to "Different people" when clips share a single `voiceKey`.
 * - Zero confirmation toasts: tactile in-place calm sage tick + haptic before smoothly transitioning to the next voice.
 */
data class VoicesPage(val initialRef: String? = null) : Page {
    override val hidesTabs: Boolean = true

    @Composable override fun Content(app: App) {
        val brand = Brand.current
        val haptics = LocalHapticFeedback.current
        val reducedMotion = isReducedMotion
        val page = app.thread.page
        val answers = app.store.answers
        val namedVoices = app.store.namedVoices
        val states by answers.states.collectAsStateWithLifecycle()
        val queued by answers.queued.collectAsStateWithLifecycle()
        val savingRefs by answers.savingRefs.collectAsStateWithLifecycle()
        val activePairingId = app.store.api()?.pairingId

        LaunchedEffect(activePairingId) {
            namedVoices.syncPairing(activePairingId)
        }
        LaunchedEffect(Unit) {
            app.people.loadDirectory()
        }

        val queuedRefs = queued.mapTo(mutableSetOf()) { it.request.ref }
        val isQueued: (String) -> Boolean = { it in queuedRefs }
        val answeredRefs = states.entries
            .filter { (_, state) -> state.isConfirmed(isSend = false) }
            .mapTo(mutableSetOf()) { it.key }
        val openRefs = openVoiceRefs(page?.cards.orEmpty(), queuedRefs + answeredRefs)
        val openSet = openRefs.toSet()
        val voiceAsks = page?.cards.orEmpty().filter { it.ref in openSet }

        var singleQueuedRef by remember(initialRef) {
            mutableStateOf(
                initialRef?.takeIf { it !in openRefs && it in queuedRefs },
            )
        }
        var walk by remember(initialRef) {
            mutableStateOf<CardWalk?>(
                if (singleQueuedRef != null) null else makeInitialVoiceWalk(openRefs, initialRef),
            )
        }
        // Brief hold on a confirmed card so the owner feels the calm sage tick before advancing to the next voice.
        var confirmedHoldRef by remember { mutableStateOf<String?>(null) }

        LaunchedEffect(openRefs, queuedRefs) {
            if (singleQueuedRef != null && !isQueued(singleQueuedRef!!)) {
                singleQueuedRef = null
            }
            walk = reconcileVoiceWalk(walk, openRefs, initialRef)
        }

        val activeWalk = walk ?: makeInitialVoiceWalk(openRefs, initialRef)
        val currentCard: RequestForOwner? = run {
            val heldRef = confirmedHoldRef
            if (heldRef != null) {
                page?.card(heldRef)?.card?.let { return@run it }
            }
            val queuedTarget = singleQueuedRef
            if (queuedTarget != null && isQueued(queuedTarget)) {
                return@run page?.card(queuedTarget)?.card
            }
            val walkNow = activeWalk ?: return@run null
            val ref = if (walkNow.ref in openRefs) walkNow.ref else walkNow.next { it in openRefs }?.ref
            ref?.let { target -> voiceAsks.firstOrNull { it.ref == target }?.card }
        }

        var takenOut by remember(currentCard?.ref) { mutableStateOf(TakenOutVoices(ref = currentCard?.ref)) }
        var clipJumpPage by remember(currentCard?.ref) { mutableIntStateOf(0) }
        var clipJumpToken by remember(currentCard?.ref) { mutableIntStateOf(0) }
        var isPickingPerson by remember(currentCard?.ref) { mutableStateOf(false) }
        var typedName by remember(currentCard?.ref) { mutableStateOf("") }
        var tappedOptionId by remember(currentCard?.ref) { mutableStateOf<String?>(null) }
        var selectedPartyRef by remember(currentCard?.ref) { mutableStateOf<String?>(null) }
        var confirmedRef by remember(currentCard?.ref) { mutableStateOf<String?>(null) }

        DisposableEffect(currentCard?.ref) {
            onDispose {
                app.store.playback.stop()
            }
        }

        val clock = hisClock()
        val now = Instant.now()
        val isCurrentQueued = currentCard != null && isQueued(currentCard.ref)
        val headerTitle = if (currentCard != null && !isCurrentQueued) {
            voiceDeckCounter(activeWalk, openRefs).orEmpty()
        } else {
            "Voices"
        }

        fun leftOutOf(card: RequestForOwner): List<String> {
            val queuedEntry = queued.firstOrNull { it.request.ref == card.ref }
            if (queuedEntry != null) {
                return card.voicesLeftOut(queuedEntry.request.excludeVoices.orEmpty())
            }
            if (takenOut.ref != card.ref) return emptyList()
            return card.voicesLeftOut(takenOut.voices)
        }

        fun skipCurrent(card: RequestForOwner) {
            app.store.playback.stop()
            confirmedHoldRef = null
            singleQueuedRef = null
            walk = skipVoiceWalk(activeWalk, card.ref, openRefs)
        }

        fun submitAnswer(
            card: RequestForOwner,
            request: AnswerRequest?,
            who: String?,
            optionId: String? = null,
            partyRef: String? = null,
        ) {
            if (request == null) return
            val expectedConnectorPairing = app.store.api()?.pairingId ?: return
            tappedOptionId = optionId
            selectedPartyRef = partyRef
            val job = answers.answer(request, card, drawn = emptySet()) ?: return
            confirmedHoldRef = card.ref
            app.store.scope.launch {
                try {
                    job.join()
                    if (app.store.api()?.pairingId != expectedConnectorPairing) return@launch
                    val action = answers.states.value[card.ref]
                    val wasConfirmed = action?.isConfirmed(isSend = false) == true
                    val wasQueued = answers.queued.value.any { it.request.ref == card.ref }
                    if (wasConfirmed || wasQueued) {
                        val recordedWho = who?.takeIf { it.isNotBlank() } ?: "Named"
                        namedVoices.record(card, recordedWho, expectedConnectorPairing)
                        if (wasConfirmed) {
                            confirmedRef = card.ref
                            haptics.performHapticFeedback(HapticFeedbackType.Confirm)
                            delay(CONFIRM_HOLD_MS)
                        }
                    } else {
                        tappedOptionId = null
                        selectedPartyRef = null
                    }
                } finally {
                    if (confirmedHoldRef == card.ref) confirmedHoldRef = null
                }
            }
        }

        fun submitTypedVoiceName(card: RequestForOwner, rawWords: String): Boolean {
            val trimmed = rawWords.trim()
            if (trimmed.isEmpty() || card.namingOption == null) return false
            val out = leftOutOf(card)
            val allPeople = app.people.directory.orEmpty().filter { it.kind != Party.Kind.ORGANIZATION }
            val match = (card.namingSuggestions + allPeople).firstOrNull {
                it.kind != Party.Kind.ORGANIZATION && it.name.equals(trimmed, ignoreCase = true)
            }
            if (match != null) {
                val who = if (match.isOwner) "You" else match.name
                val req = card.answer(Naming.Person(match.ref))?.leavingOut(out)
                submitAnswer(card, req, who, optionId = null, partyRef = match.ref)
            } else {
                val req = card.answer(Naming.Name(trimmed))?.leavingOut(out)
                submitAnswer(card, req, trimmed, optionId = null)
            }
            return true
        }

        val canTypeVoiceName = currentCard != null && !isCurrentQueued && currentCard.namingOption != null
        val isCurrentBusy = currentCard != null && (
            (states[currentCard.ref] ?: ActionState.Idle).isRunning ||
                currentCard.ref in savingRefs ||
                confirmedRef == currentCard.ref
            )

        PageFrame(
            app = app,
            title = headerTitle,
            actions = {
                if (currentCard != null && !isCurrentQueued) {
                    Box(
                        Modifier
                            .heightIn(min = MIN_TOUCH_TARGET_DP.dp)
                            .clip(RoundedCornerShape(Brand.control))
                            .clickable(enabled = !isCurrentBusy, role = Role.Button) { skipCurrent(currentCard) }
                            .padding(horizontal = 12.dp),
                        contentAlignment = Alignment.Center,
                    ) {
                        BasicText(
                            "Skip",
                            style = body(brand.ink).copy(fontWeight = FontWeight.SemiBold),
                        )
                    }
                }
            },
            field = if (canTypeVoiceName) {
                {
                    VoiceNameBottomBar(
                        value = typedName,
                        onValueChange = { typedName = it },
                        enabled = !isCurrentBusy,
                        onSubmit = {
                            val active = currentCard ?: return@VoiceNameBottomBar
                            if (submitTypedVoiceName(active, typedName)) {
                                app.store.playback.stop()
                                typedName = ""
                            }
                        },
                    )
                }
            } else {
                null
            },
        ) { padding ->
            ScrollingColumn(padding) {
                AnimatedContent(
                    targetState = currentCard,
                    contentKey = { it?.ref ?: SETTLED_CONTENT_KEY },
                    transitionSpec = {
                        if (reducedMotion) {
                            fadeIn(Motion.standardSpec()) togetherWith fadeOut(Motion.standardSpec())
                        } else {
                            (fadeIn(Motion.standardSpec()) + slideInHorizontally(Motion.riseSpec()) { it / 12 }) togetherWith
                                (fadeOut(Motion.standardSpec()) + slideOutHorizontally(Motion.standardSpec()) { -it / 12 })
                        }
                    },
                    label = "voiceDeckTransition",
                ) { card ->
                    if (card == null) {
                        AllVoicesNamedView(onBackToChat = app.pages::back)
                    } else {
                        val action = states[card.ref] ?: ActionState.Idle
                        val peopleDirectory = app.people.directory.orEmpty()
                        val isQueuedHere = isQueued(card.ref)
                        val queuedLabel = namedVoices.all.firstOrNull { it.ref == card.ref }?.who
                            ?: queued.firstOrNull { it.request.ref == card.ref }?.let { entry ->
                                entry.request.name?.takeIf { it.isNotBlank() }
                                    ?: entry.request.person?.let { ref ->
                                        peopleDirectory.firstOrNull { it.ref == ref }?.let { if (it.isOwner) "You" else it.name }
                                    }
                                    ?: entry.request.options.firstOrNull()?.let { opt ->
                                        card.options.firstOrNull { it.id == opt }?.let {
                                            card.voiceDisplayLabel(it, isPrimary = false)
                                        }
                                    }
                            }
                        val isRunning = action.isRunning || card.ref in savingRefs
                        val isConfirmedHere = confirmedRef == card.ref ||
                            (tappedOptionId != null && action.isConfirmed(isSend = false) &&
                                answers.answerGiven(card.ref)?.isUndo != true)
                        val out = leftOutOf(card)

                        VoiceCardDeckContent(
                            app = app,
                            card = card,
                            leftOut = out,
                            clipJumpPage = clipJumpPage,
                            clipJumpToken = clipJumpToken,
                            clock = clock,
                            now = now,
                            action = action,
                            isQueued = isQueuedHere,
                            queuedLabel = queuedLabel,
                            isRunning = isRunning,
                            isConfirmed = isConfirmedHere,
                            tappedOptionId = tappedOptionId,
                            selectedPartyRef = selectedPartyRef,
                            onStartNaming = {
                                app.store.playback.stop()
                                isPickingPerson = true
                            },
                            onTakeOut = { moment ->
                                takeOutVoiceMoment(card, moment, out)?.let { (nextTaken, nextIndex) ->
                                    haptics.performHapticFeedback(HapticFeedbackType.SegmentTick)
                                    takenOut = nextTaken
                                    clipJumpPage = nextIndex
                                    clipJumpToken += 1
                                }
                            },
                            onPutBack = {
                                putBackLastVoiceMoment(card, out)?.let { (nextTaken, restoredIndex) ->
                                    haptics.performHapticFeedback(HapticFeedbackType.SegmentTick)
                                    takenOut = nextTaken
                                    clipJumpPage = restoredIndex
                                    clipJumpToken += 1
                                }
                            },
                            onCancelQueued = {
                                tappedOptionId = null
                                selectedPartyRef = null
                                confirmedRef = null
                                answers.cancelQueued(card.ref)
                                namedVoices.forget(card.ref)
                            },
                            onPickOption = { option ->
                                if (option.id == card.namingOption?.id) {
                                    app.store.playback.stop()
                                    isPickingPerson = true
                                } else {
                                    val who = if (option.id == VoiceOptionID.IS_THEM) {
                                        card.suggestedParty?.let { if (it.isOwner) "You" else it.name } ?: option.label
                                    } else {
                                        card.voiceDisplayLabel(option, isPrimary = false)
                                    }
                                    val req = card.answer(option)?.leavingOut(out)
                                    submitAnswer(card, req, who, optionId = option.id)
                                }
                            },
                            onPickPerson = { party ->
                                isPickingPerson = false
                                val who = if (party.isOwner) "You" else party.name
                                val req = card.answer(Naming.Person(party.ref))?.leavingOut(out)
                                submitAnswer(card, req, who, optionId = null, partyRef = party.ref)
                            },
                        )
                    }
                }
            }
        }

        if (isPickingPerson && currentCard != null) {
            val activeCard = currentCard
            val out = leftOutOf(activeCard)
            VoiceNamePickerSheet(
                app = app,
                card = activeCard,
                everyone = app.people.directory.orEmpty(),
                onLoadPeople = { app.people.loadDirectory() },
                onPick = { party ->
                    isPickingPerson = false
                    val who = if (party.isOwner) "You" else party.name
                    val req = activeCard.answer(Naming.Person(party.ref))?.leavingOut(out)
                    submitAnswer(activeCard, req, who, optionId = null, partyRef = party.ref)
                },
                onCreate = { name ->
                    isPickingPerson = false
                    val req = activeCard.answer(Naming.Name(name))?.leavingOut(out)
                    submitAnswer(activeCard, req, name, optionId = null)
                },
                onDismiss = { isPickingPerson = false },
            )
        }
    }
}

@Composable
private fun AllVoicesNamedView(onBackToChat: () -> Unit) {
    val brand = Brand.current
    val reducedMotion = isReducedMotion
    var bloomed by remember { mutableStateOf(reducedMotion) }
    LaunchedEffect(reducedMotion) {
        bloomed = true
    }
    val bloomScale by animateFloatAsState(
        targetValue = if (bloomed) 1f else 0.84f,
        animationSpec = Motion.riseSpec(),
        label = "voicesSettledScale",
    )
    val bloomAlpha by animateFloatAsState(
        targetValue = if (bloomed) 1f else 0f,
        animationSpec = Motion.standardSpec(),
        label = "voicesSettledAlpha",
    )
    Column(
        Modifier
            .fillMaxWidth()
            .padding(top = 48.dp)
            .graphicsLayer { alpha = bloomAlpha },
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(20.dp),
    ) {
        Box(
            Modifier
                .size(56.dp)
                .graphicsLayer {
                    scaleX = bloomScale
                    scaleY = bloomScale
                }
                .clip(CircleShape)
                .background(brand.ok.copy(alpha = 0.14f)),
            contentAlignment = Alignment.Center,
        ) {
            Icon(
                painter = painterResource(R.drawable.ic_tick),
                contentDescription = "All voices named",
                modifier = Modifier.size(24.dp),
                tint = brand.ok,
            )
        }
        Column(
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            BasicText(
                "All voices named",
                style = headline(brand.ink).copy(textAlign = TextAlign.Center),
            )
            BasicText(
                "Nothing left waiting right now.",
                style = body(brand.muted).copy(textAlign = TextAlign.Center),
            )
        }
        Pill("Back to chat", primary = false, onClick = onBackToChat)
    }
}

@Composable
private fun VoiceCardDeckContent(
    app: App,
    card: RequestForOwner,
    leftOut: List<String>,
    clipJumpPage: Int,
    clipJumpToken: Int,
    clock: HisClock,
    now: Instant,
    action: ActionState,
    isQueued: Boolean,
    queuedLabel: String?,
    isRunning: Boolean,
    isConfirmed: Boolean,
    tappedOptionId: String?,
    selectedPartyRef: String?,
    onStartNaming: () -> Unit,
    onTakeOut: (VoiceMoment) -> Unit,
    onPutBack: () -> Unit,
    onCancelQueued: () -> Unit,
    onPickOption: (RequestForOwner.Option) -> Unit,
    onPickPerson: (Party) -> Unit,
) {
    val brand = Brand.current
    val enabled = !isRunning && !isConfirmed
    val allMoments = remember(card.ref, card.clips) { card.voiceMoments() }
    val keptMoments = remember(allMoments, leftOut) { allMoments.filter { !it.clip.isOf(leftOut) } }
    val totalClips = card.clips.size
    val leftOutCount = totalClips - keptMoments.size
    val subtitle = remember(card, clock, now) { voiceContextSubtitle(card, clock, now) }

    Column(
        Modifier
            .fillMaxWidth()
            .alpha(if (enabled || isConfirmed) 1f else 0.78f),
        verticalArrangement = Arrangement.spacedBy(20.dp),
    ) {
        Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
            BasicText(
                card.voiceQuestion(keptCount = keptMoments.size, totalCount = totalClips),
                style = headline(brand.ink),
            )
            if (subtitle.isNotEmpty()) {
                BasicText(subtitle, style = small(brand.muted))
            }
            card.voiceGuessReason?.let { why ->
                BasicText(why, style = small(brand.ai), modifier = Modifier.padding(top = 2.dp))
            }
        }

        if (keptMoments.isNotEmpty()) {
            VoiceClipPager(
                app = app,
                card = card,
                moments = keptMoments,
                leftOut = leftOut,
                leftOutCount = leftOutCount,
                jumpPage = clipJumpPage,
                jumpToken = clipJumpToken,
                isLocked = isQueued || !enabled,
                onTakeOut = onTakeOut,
                onPutBack = onPutBack,
            )
        }

        if (isQueued) {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                QuietNote(
                    if (!queuedLabel.isNullOrBlank()) "$queuedLabel. Goes when your computer is back."
                    else "Goes when your computer is back.",
                )
                Pill("Cancel", primary = false, onClick = onCancelQueued)
            }
        } else {
            val quickCandidates = remember(card) { card.voiceQuickCandidates() }
            if (quickCandidates.isNotEmpty()) {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    BasicText("Likely people", style = small(brand.muted))
                    FlowRow(
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        verticalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        quickCandidates.forEach { party ->
                            val pictureId = party.picture?.id
                            if (pictureId != null) {
                                LaunchedEffect(pictureId) { app.chats.pictures.want(listOf(pictureId)) }
                            }
                            val isSelected = selectedPartyRef == party.ref
                            VoiceCandidateChip(
                                party = party,
                                picture = pictureId?.let(app.chats.pictures::get),
                                isConfirmed = isSelected && isConfirmed,
                                isBusy = isSelected && isRunning,
                                isDimmed = (isRunning || isConfirmed) && !isSelected,
                                enabled = enabled,
                                onClick = { onPickPerson(party) },
                            )
                        }
                        NameSomeoneChip(
                            enabled = enabled,
                            isDimmed = isRunning || isConfirmed,
                            onClick = onStartNaming,
                        )
                    }
                }
            }

            val guessed = card.voiceGuessedOption
            val keptCountArg = if (leftOut.isEmpty()) null else keptMoments.size
            val secondary = remember(card) { card.voiceSecondaryOptions() }
            Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                guessed?.let { primary ->
                    val isMine = tappedOptionId == primary.id
                    VoiceAnswerPill(
                        label = card.voiceDisplayLabel(primary, isPrimary = true, keptCount = keptCountArg),
                        primary = true,
                        isBusy = isRunning && isMine,
                        isDone = isConfirmed && isMine,
                        isDimmed = (isRunning || isConfirmed || selectedPartyRef != null) && !isMine,
                        enabled = enabled,
                        modifier = Modifier.fillMaxWidth(),
                        onClick = { onPickOption(primary) },
                    )
                }
                if (secondary.isNotEmpty()) {
                    FlowRow(
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        verticalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        secondary.forEach { option ->
                            val isMine = tappedOptionId == option.id
                            VoiceAnswerPill(
                                label = card.voiceDisplayLabel(option, isPrimary = false),
                                primary = false,
                                isBusy = isRunning && isMine,
                                isDone = isConfirmed && isMine,
                                isDimmed = (isRunning || isConfirmed || selectedPartyRef != null) && !isMine,
                                enabled = enabled,
                                onClick = { onPickOption(option) },
                            )
                        }
                    }
                }
            }
        }

        if (action is ActionState.Failed) {
            BasicText(action.failure.reason, style = small(brand.flag))
        }
    }
}

@Composable
private fun VoiceClipPager(
    app: App,
    card: RequestForOwner,
    moments: List<VoiceMoment>,
    leftOut: List<String>,
    leftOutCount: Int,
    jumpPage: Int,
    jumpToken: Int,
    isLocked: Boolean,
    onTakeOut: (VoiceMoment) -> Unit,
    onPutBack: () -> Unit,
) {
    val brand = Brand.current
    val scope = rememberCoroutineScope()
    val reducedMotion = isReducedMotion
    val pagerState = rememberPagerState(initialPage = 0, pageCount = { moments.size })
    val safePage = pagerState.currentPage.coerceIn(0, (moments.size - 1).coerceAtLeast(0))

    // Follow programmatic jumps after taking out or putting back a voice clip.
    LaunchedEffect(jumpToken) {
        if (jumpToken > 0 && moments.isNotEmpty()) {
            val clamped = jumpPage.coerceIn(0, moments.lastIndex)
            if (reducedMotion) pagerState.scrollToPage(clamped) else pagerState.animateScrollToPage(clamped)
        }
    }

    // Stop playback whenever the user swipes to another clip or moments change.
    LaunchedEffect(pagerState.currentPage, card.ref, moments.size) {
        app.store.playback.stop()
    }

    val currentMoment = moments.getOrNull(safePage) ?: return
    val anyCanTakeOut = remember(card, moments, leftOut, isLocked) {
        !isLocked && moments.any { card.canTakeOut(it.clip, leftOut) }
    }
    val currentCanTakeOut = !isLocked && card.canTakeOut(currentMoment.clip, leftOut)

    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Column(
            Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(Brand.block))
                .background(brand.tint)
                .padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            HorizontalPager(
                state = pagerState,
                userScrollEnabled = moments.size > 1 && !isLocked,
                key = { pageIndex -> moments.getOrNull(pageIndex)?.id ?: pageIndex },
                modifier = Modifier.fillMaxWidth(),
            ) { pageIndex ->
                val moment = moments[pageIndex]
                val source = remember(card.ref, moment.id, moment.clip) {
                    ReadAlongSource.fromClip(moment.clip)
                }
                ReadAlong(
                    source = source,
                    playback = app.store.playback,
                    clips = app.store.clipAudio,
                    pairingId = app.store::currentVoicePairingId,
                    coordinator = app.store.recordingPlay,
                    isDimmedBeforePlay = false,
                    isVoiceCard = true,
                )
            }

            if (anyCanTakeOut) {
                Box(Modifier.padding(start = 60.dp)) {
                    QuietChipButton(
                        label = "Different voice",
                        enabled = currentCanTakeOut,
                        onClick = {
                            app.store.playback.stop()
                            onTakeOut(currentMoment)
                        },
                    )
                }
            }

            if (moments.size > 1) {
                Row(
                    Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween,
                ) {
                    Row(
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        moments.forEachIndexed { index, _ ->
                            val isActive = index == safePage
                            val width by animateDpAsState(
                                targetValue = if (isActive) ACTIVE_DOT_WIDTH_DP.dp else DOT_SIZE_DP.dp,
                                animationSpec = Motion.finiteSpec(Motion.riseSpec(), reducedMotion),
                                label = "clipDotWidth",
                            )
                            Box(
                                Modifier
                                    .clickable(role = Role.Button) {
                                        scope.launch {
                                            if (reducedMotion) pagerState.scrollToPage(index)
                                            else pagerState.animateScrollToPage(index)
                                        }
                                    }
                                    .padding(vertical = 8.dp)
                                    .semantics { contentDescription = "Moment ${index + 1} of ${moments.size}" },
                            ) {
                                Box(
                                    Modifier
                                        .width(width)
                                        .height(DOT_SIZE_DP.dp)
                                        .clip(CircleShape)
                                        .background(if (isActive) brand.ink else brand.muted.copy(alpha = 0.35f)),
                                )
                            }
                        }
                    }

                    Row(
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        BasicText(
                            "${safePage + 1} / ${moments.size}",
                            style = small(brand.muted).copy(
                                fontWeight = FontWeight.SemiBold,
                                fontFeatureSettings = "tnum",
                            ),
                        )
                        PagerArrowButton(
                            iconRes = R.drawable.ic_back,
                            label = "Previous moment",
                            enabled = safePage > 0,
                            onClick = {
                                scope.launch {
                                    val target = (safePage - 1).coerceAtLeast(0)
                                    if (reducedMotion) pagerState.scrollToPage(target)
                                    else pagerState.animateScrollToPage(target)
                                }
                            },
                        )
                        PagerArrowButton(
                            iconRes = R.drawable.ic_chevron_right,
                            label = "Next moment",
                            enabled = safePage < moments.lastIndex,
                            onClick = {
                                scope.launch {
                                    val target = (safePage + 1).coerceAtMost(moments.lastIndex)
                                    if (reducedMotion) pagerState.scrollToPage(target)
                                    else pagerState.animateScrollToPage(target)
                                }
                            },
                        )
                    }
                }
            }
        }

        AnimatedVisibility(
            visible = leftOutCount > 0,
            enter = fadeIn(Motion.standardSpec()),
            exit = fadeOut(Motion.standardSpec()),
        ) {
            Row(
                Modifier
                    .heightIn(min = MIN_TOUCH_TARGET_DP.dp)
                    .clip(RoundedCornerShape(50))
                    .background(brand.tint)
                    .padding(start = 16.dp, end = if (isLocked) 16.dp else 6.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                BasicText(
                    "$leftOutCount left out",
                    style = small(brand.muted),
                )
                if (!isLocked) {
                    QuietChipButton(
                        label = "Put back",
                        enabled = true,
                        onClick = {
                            app.store.playback.stop()
                            onPutBack()
                        },
                    )
                }
            }
        }
    }
}

@Composable
private fun PagerArrowButton(
    iconRes: Int,
    label: String,
    enabled: Boolean,
    onClick: () -> Unit,
) {
    val brand = Brand.current
    Box(
        Modifier
            .size(32.dp)
            .clip(CircleShape)
            .background(brand.ink.copy(alpha = 0.08f))
            .alpha(if (enabled) 0.85f else 0.25f)
            .clickable(enabled = enabled, role = Role.Button, onClick = onClick)
            .semantics { contentDescription = label },
        contentAlignment = Alignment.Center,
    ) {
        Icon(
            painter = painterResource(iconRes),
            contentDescription = null,
            modifier = Modifier.size(14.dp),
            tint = brand.ink,
        )
    }
}

@Composable
private fun QuietChipButton(
    label: String,
    enabled: Boolean,
    onClick: () -> Unit,
) {
    val brand = Brand.current
    val interactionSource = remember { MutableInteractionSource() }
    Box(
        Modifier
            .springPress(interactionSource, enabled = enabled)
            .clip(RoundedCornerShape(50))
            .background(brand.card)
            .alpha(if (enabled) 1f else 0.45f)
            .clickable(
                interactionSource = interactionSource,
                indication = LocalIndication.current,
                enabled = enabled,
                role = Role.Button,
                onClick = onClick,
            )
            .heightIn(min = 36.dp)
            .padding(horizontal = 14.dp, vertical = 8.dp),
        contentAlignment = Alignment.Center,
    ) {
        BasicText(
            label,
            style = small(brand.ink).copy(fontWeight = FontWeight.SemiBold),
        )
    }
}

@Composable
private fun VoiceCandidateChip(
    party: Party,
    picture: androidx.compose.ui.graphics.ImageBitmap?,
    isConfirmed: Boolean,
    isBusy: Boolean,
    isDimmed: Boolean,
    enabled: Boolean,
    onClick: () -> Unit,
) {
    val brand = Brand.current
    val interactionSource = remember { MutableInteractionSource() }
    val label = if (party.isOwner) "It’s me" else party.name
    Row(
        Modifier
            .springPress(interactionSource, enabled = enabled)
            .clip(RoundedCornerShape(50))
            .background(if (isConfirmed) brand.ok.copy(alpha = 0.16f) else brand.tint)
            .alpha(if (isDimmed) 0.45f else 1f)
            .clickable(
                interactionSource = interactionSource,
                indication = LocalIndication.current,
                enabled = enabled,
                role = Role.Button,
                onClick = onClick,
            )
            .heightIn(min = MIN_TOUCH_TARGET_DP.dp)
            .padding(start = 8.dp, end = 16.dp, top = 6.dp, bottom = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        when {
            isConfirmed -> Box(
                Modifier.size(28.dp).clip(CircleShape).background(brand.ok.copy(alpha = 0.18f)),
                contentAlignment = Alignment.Center,
            ) {
                Icon(
                    painter = painterResource(R.drawable.ic_tick),
                    contentDescription = null,
                    modifier = Modifier.size(14.dp),
                    tint = brand.ok,
                )
            }
            isBusy -> Box(Modifier.size(28.dp), contentAlignment = Alignment.Center) {
                CircularProgressIndicator(Modifier.size(16.dp), color = brand.ink, strokeWidth = 2.dp)
            }
            else -> Face(party.name, isOrganization = false, picture = picture, size = 28.dp)
        }
        BasicText(
            label,
            style = body(if (isConfirmed) brand.ok else brand.ink).copy(fontWeight = FontWeight.SemiBold),
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
    }
}

@Composable
private fun NameSomeoneChip(
    enabled: Boolean,
    isDimmed: Boolean,
    onClick: () -> Unit,
) {
    val brand = Brand.current
    val interactionSource = remember { MutableInteractionSource() }
    Row(
        Modifier
            .springPress(interactionSource, enabled = enabled)
            .clip(RoundedCornerShape(50))
            .background(brand.tint)
            .alpha(if (isDimmed) 0.45f else 1f)
            .clickable(
                interactionSource = interactionSource,
                indication = LocalIndication.current,
                enabled = enabled,
                role = Role.Button,
                onClick = onClick,
            )
            .heightIn(min = MIN_TOUCH_TARGET_DP.dp)
            .padding(horizontal = 16.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        Icon(
            painter = painterResource(R.drawable.ic_plus),
            contentDescription = null,
            modifier = Modifier.size(15.dp),
            tint = brand.ink,
        )
        BasicText(
            "Name someone",
            style = body(brand.ink).copy(fontWeight = FontWeight.SemiBold),
        )
    }
}

@Composable
private fun VoiceAnswerPill(
    label: String,
    primary: Boolean,
    isBusy: Boolean,
    isDone: Boolean,
    isDimmed: Boolean,
    enabled: Boolean,
    modifier: Modifier = Modifier,
    onClick: () -> Unit,
) {
    val brand = Brand.current
    val interactionSource = remember { MutableInteractionSource() }
    val bg: Color = when {
        isDone && primary -> brand.ok
        isDone -> brand.ok.copy(alpha = 0.16f)
        primary -> brand.ink
        else -> brand.tint
    }
    val fg: Color = when {
        isDone && primary -> brand.page
        isDone -> brand.ok
        primary -> brand.page
        else -> brand.ink
    }
    Box(
        modifier
            .springPress(interactionSource, enabled = enabled)
            .clip(RoundedCornerShape(50))
            .background(bg)
            .alpha(if (isDimmed) 0.45f else 1f)
            .clickable(
                interactionSource = interactionSource,
                indication = LocalIndication.current,
                enabled = enabled,
                role = Role.Button,
                onClick = onClick,
            )
            .heightIn(min = MIN_TOUCH_TARGET_DP.dp)
            .padding(horizontal = 20.dp, vertical = 12.dp),
        contentAlignment = Alignment.Center,
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            if (isBusy) {
                CircularProgressIndicator(Modifier.size(16.dp), color = fg, strokeWidth = 2.dp)
            } else if (isDone) {
                Icon(
                    painter = painterResource(R.drawable.ic_tick),
                    contentDescription = null,
                    modifier = Modifier.size(16.dp),
                    tint = fg,
                )
            }
            BasicText(
                label,
                style = TextStyle(
                    fontFamily = Brand.sans,
                    fontWeight = FontWeight.SemiBold,
                    fontSize = 16.sp,
                    textAlign = TextAlign.Center,
                    color = fg,
                ),
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
            )
        }
    }
}

@Composable
private fun VoiceNameBottomBar(
    value: String,
    onValueChange: (String) -> Unit,
    enabled: Boolean,
    onSubmit: () -> Unit,
) {
    val brand = Brand.current
    val canSend = enabled && value.isNotBlank()
    Row(
        Modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 10.dp)
            .clip(RoundedCornerShape(24.dp))
            .background(brand.card)
            .padding(start = 16.dp, end = 6.dp, top = 6.dp, bottom = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Box(
            Modifier
                .weight(1f)
                .heightIn(min = 36.dp),
            contentAlignment = Alignment.CenterStart,
        ) {
            if (value.isEmpty()) {
                BasicText("Say who it is", style = body(brand.muted))
            }
            BasicTextField(
                value = value,
                onValueChange = onValueChange,
                enabled = enabled,
                singleLine = true,
                textStyle = body(brand.ink),
                cursorBrush = SolidColor(brand.ink),
                keyboardOptions = KeyboardOptions(
                    capitalization = KeyboardCapitalization.Words,
                    imeAction = ImeAction.Send,
                ),
                keyboardActions = KeyboardActions(onSend = { if (canSend) onSubmit() }),
                modifier = Modifier.fillMaxWidth(),
            )
        }
        Box(
            Modifier
                .size(36.dp)
                .clip(CircleShape)
                .background(if (canSend) brand.ink else brand.tint)
                .clickable(enabled = canSend, role = Role.Button, onClick = onSubmit),
            contentAlignment = Alignment.Center,
        ) {
            Icon(
                painter = painterResource(R.drawable.ic_send),
                contentDescription = "Name voice",
                modifier = Modifier.size(16.dp),
                tint = if (canSend) brand.page else brand.muted,
            )
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun VoiceNamePickerSheet(
    app: App,
    card: RequestForOwner,
    everyone: List<Party>,
    onLoadPeople: suspend () -> Unit,
    onPick: (Party) -> Unit,
    onCreate: (String) -> Unit,
    onDismiss: () -> Unit,
) {
    val brand = Brand.current
    val focusRequester = remember { FocusRequester() }
    var query by remember(card.ref) { mutableStateOf("") }
    LaunchedEffect(card.ref) { onLoadPeople() }
    LaunchedEffect(Unit) {
        delay(100)
        runCatching { focusRequester.requestFocus() }
    }

    val choices = remember(card, everyone, query) { namingPeople(card, everyone, query) }
    val others = remember(choices) { choices.others.take(MAX_EVERYONE_SHOWN) }
    val visible = remember(choices, others) { choices.suggested + others }

    LaunchedEffect(visible) {
        val ids = visible.mapNotNull { it.picture?.id }
        if (ids.isNotEmpty()) app.chats.pictures.want(ids)
    }

    fun submitQuery() {
        val trimmed = query.trim()
        if (trimmed.isEmpty()) return
        val exact = (choices.suggested + choices.others).firstOrNull { it.name.equals(trimmed, ignoreCase = true) }
        when {
            exact != null -> onPick(exact)
            visible.size == 1 && choices.newName == null -> onPick(visible.first())
            choices.newName != null -> onCreate(choices.newName)
        }
    }

    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = false),
        containerColor = brand.page,
    ) {
        Column(
            Modifier
                .fillMaxWidth()
                .navigationBarsPadding()
                .imePadding()
                .padding(horizontal = 20.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            BasicText("Who is this?", style = heading(brand.ink))
            Row(
                Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(20.dp))
                    .background(brand.card)
                    .padding(start = 16.dp, end = 8.dp, top = 10.dp, bottom = 10.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Box(Modifier.weight(1f), contentAlignment = Alignment.CenterStart) {
                    if (query.isEmpty()) {
                        BasicText("Search people or type a new name", style = body(brand.muted))
                    }
                    BasicTextField(
                        value = query,
                        onValueChange = { query = it },
                        singleLine = true,
                        textStyle = body(brand.ink),
                        cursorBrush = SolidColor(brand.ink),
                        keyboardOptions = KeyboardOptions(
                            capitalization = KeyboardCapitalization.Words,
                            imeAction = ImeAction.Done,
                        ),
                        keyboardActions = KeyboardActions(onDone = { submitQuery() }),
                        modifier = Modifier.fillMaxWidth().focusRequester(focusRequester),
                    )
                }
                if (query.isNotEmpty()) {
                    Box(
                        Modifier
                            .size(28.dp)
                            .clip(CircleShape)
                            .background(brand.tint)
                            .clickable(role = Role.Button) { query = "" }
                            .semantics { contentDescription = "Clear" },
                        contentAlignment = Alignment.Center,
                    ) {
                        BasicText("×", style = body(brand.muted))
                    }
                }
            }

            LazyColumn(
                Modifier.fillMaxWidth().heightIn(max = 380.dp),
                contentPadding = PaddingValues(bottom = 20.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                choices.newName?.let { name ->
                    item(key = "new:$name") {
                        VoicePickerRow(
                            name = name,
                            note = "new person",
                            isOrganization = false,
                            picture = null,
                            onClick = { onCreate(name) },
                        )
                    }
                }
                if (choices.suggested.isNotEmpty()) {
                    item(key = "hdr:suggested") {
                        BasicText("Suggested", style = small(brand.muted), modifier = Modifier.padding(top = 4.dp))
                    }
                    items(choices.suggested, key = { "s:${it.ref}" }) { party ->
                        VoicePickerRow(
                            name = if (party.isOwner) "It’s me" else party.name,
                            avatarName = party.name,
                            note = partyDisambiguationLine(party, visible),
                            isOrganization = party.kind == Party.Kind.ORGANIZATION,
                            picture = party.picture?.id?.let(app.chats.pictures::get),
                            onClick = { onPick(party) },
                        )
                    }
                }
                if (others.isNotEmpty()) {
                    if (choices.suggested.isNotEmpty()) {
                        item(key = "hdr:everyone") {
                            BasicText("Everyone", style = small(brand.muted), modifier = Modifier.padding(top = 4.dp))
                        }
                    }
                    items(others, key = { "e:${it.ref}" }) { party ->
                        VoicePickerRow(
                            name = party.name,
                            note = partyDisambiguationLine(party, visible),
                            isOrganization = party.kind == Party.Kind.ORGANIZATION,
                            picture = party.picture?.id?.let(app.chats.pictures::get),
                            onClick = { onPick(party) },
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun VoicePickerRow(
    name: String,
    avatarName: String = name,
    note: String?,
    isOrganization: Boolean,
    picture: androidx.compose.ui.graphics.ImageBitmap?,
    onClick: () -> Unit,
) {
    val brand = Brand.current
    Row(
        Modifier
            .fillMaxWidth()
            .heightIn(min = 48.dp)
            .clip(RoundedCornerShape(24.dp))
            .background(brand.tint)
            .clickable(role = Role.Button, onClick = onClick)
            .padding(horizontal = 12.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Face(avatarName, isOrganization, picture, 32.dp)
        BasicText(
            name,
            style = body(brand.ink),
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f),
        )
        if (note != null) {
            BasicText(note, style = small(brand.muted), maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
    }
}

private const val SETTLED_CONTENT_KEY = "voices-settled"
private const val CONFIRM_HOLD_MS = 380L
private const val DOT_SIZE_DP = 6
private const val ACTIVE_DOT_WIDTH_DP = 18
