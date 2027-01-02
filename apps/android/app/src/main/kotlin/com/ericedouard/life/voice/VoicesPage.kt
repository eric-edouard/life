package com.ericedouard.life.voice

import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.ericedouard.life.App
import com.ericedouard.life.R
import com.ericedouard.life.answers.ActionState
import com.ericedouard.life.answers.AnswerRequest
import com.ericedouard.life.answers.CardWalk
import com.ericedouard.life.answers.Naming
import com.ericedouard.life.answers.RequestForOwner
import com.ericedouard.life.answers.answer
import com.ericedouard.life.answers.namingOption
import com.ericedouard.life.answers.suggestedParty
import com.ericedouard.life.cards.hisClock
import com.ericedouard.life.shell.Page
import com.ericedouard.life.shell.PageFrame
import com.ericedouard.life.shell.ScrollingColumn
import com.ericedouard.life.thread.AskField
import com.ericedouard.life.thread.AskedFrom
import com.ericedouard.life.thread.ThreadRequestPresentation
import com.ericedouard.life.thread.ThreadRequestVerbPill
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.MIN_TOUCH_TARGET_DP
import com.ericedouard.life.ui.Motion
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.heading
import com.ericedouard.life.ui.isReducedMotion
import com.ericedouard.life.ui.small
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

        // Brief hold on a confirmed card so the owner feels the calm sage tick before advancing to the next voice.
        var confirmedHoldRef by remember { mutableStateOf<String?>(null) }
        var heldHeaderTitle by remember { mutableStateOf<String?>(null) }

        val queuedRefs = queued.mapTo(mutableSetOf()) { it.request.ref }
        val isQueued: (String) -> Boolean = { it in queuedRefs }
        val answeredRefs = states.entries
            .filter { (ref, state) ->
                ref != confirmedHoldRef &&
                    state.isConfirmed(isSend = false) &&
                    answers.answerGiven(ref)?.isUndo != true
            }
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

        val cardStates = remember { mutableStateMapOf<String, VoiceDeckCardState>() }
        fun stateOf(ref: String): VoiceDeckCardState =
            cardStates[ref] ?: VoiceDeckCardState(takenOut = TakenOutVoices(ref = ref))

        fun updateState(ref: String, transform: (VoiceDeckCardState) -> VoiceDeckCardState) {
            cardStates[ref] = transform(stateOf(ref))
        }

        var isPickingPerson by remember(currentCard?.ref) { mutableStateOf(false) }

        DisposableEffect(currentCard?.ref) {
            onDispose {
                app.store.playback.stop()
            }
        }

        val clock = hisClock()
        val now = Instant.now()
        val isCurrentQueued = currentCard != null && isQueued(currentCard.ref)
        val headerTitle = if (confirmedHoldRef != null && heldHeaderTitle != null) {
            heldHeaderTitle.orEmpty()
        } else if (currentCard != null && !isCurrentQueued) {
            voiceDeckCounter(activeWalk, openRefs).orEmpty()
        } else {
            "Voices"
        }

        fun leftOutOf(card: RequestForOwner): List<String> {
            val queuedEntry = queued.firstOrNull { it.request.ref == card.ref }
            if (queuedEntry != null) {
                return card.voicesLeftOut(queuedEntry.request.excludeVoices.orEmpty())
            }
            val takenOut = stateOf(card.ref).takenOut
            if (takenOut.ref != card.ref) return emptyList()
            return card.voicesLeftOut(takenOut.voices)
        }

        fun skipCurrent(card: RequestForOwner) {
            app.store.playback.stop()
            confirmedHoldRef = null
            heldHeaderTitle = null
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
            updateState(card.ref) { it.copy(tappedOptionId = optionId, selectedPartyRef = partyRef) }
            val job = answers.answer(request, card, drawn = emptySet()) ?: return
            confirmedHoldRef = card.ref
            heldHeaderTitle = headerTitle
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
                            updateState(card.ref) { it.copy(confirmed = true) }
                            haptics.performHapticFeedback(HapticFeedbackType.Confirm)
                            delay(CONFIRM_HOLD_MS)
                        }
                    } else {
                        updateState(card.ref) { it.copy(tappedOptionId = null, selectedPartyRef = null) }
                    }
                } finally {
                    if (confirmedHoldRef == card.ref) {
                        confirmedHoldRef = null
                        heldHeaderTitle = null
                    }
                }
            }
        }

        fun submitTypedVoiceName(card: RequestForOwner, rawWords: String): Boolean {
            if (card.namingOption == null) return false
            val resolved = com.ericedouard.life.cards.typedName(card, app.people.directory.orEmpty(), rawWords) ?: return false
            val out = leftOutOf(card)
            when (resolved) {
                is com.ericedouard.life.cards.TypedName.Person -> {
                    val req = card.answer(Naming.Person(resolved.party.ref))?.leavingOut(out)
                    submitAnswer(card, req, resolved.label, optionId = null, partyRef = resolved.party.ref)
                }
                is com.ericedouard.life.cards.TypedName.New -> {
                    val req = card.answer(Naming.Name(resolved.name))?.leavingOut(out)
                    submitAnswer(card, req, resolved.label, optionId = null)
                }
            }
            return true
        }

        val canTypeVoiceName = currentCard != null && !isCurrentQueued && currentCard.namingOption != null
        val isCurrentBusy = currentCard != null && (
            (states[currentCard.ref] ?: ActionState.Idle).isRunning ||
                currentCard.ref in savingRefs ||
                stateOf(currentCard.ref).confirmed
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
                    val active = currentCard
                    if (active != null) {
                        AskField(
                            app = app,
                            from = AskedFrom(open = active.ref),
                            prompt = "Say who it is",
                            isSendBlocked = isCurrentBusy,
                            onOverrideSend = { rawWords ->
                                if (submitTypedVoiceName(active, rawWords)) {
                                    app.store.playback.stop()
                                    true
                                } else {
                                    false
                                }
                            },
                        )
                    }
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
                        val cardState = stateOf(card.ref)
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
                        val isConfirmedHere = cardState.confirmed ||
                            (cardState.tappedOptionId != null && action.isConfirmed(isSend = false) &&
                                answers.answerGiven(card.ref)?.isUndo != true)
                        val out = leftOutOf(card)

                        VoiceCardDeckContent(
                            playback = app.store.playback,
                            clipAudio = app.store.clipAudio,
                            currentVoicePairingId = app.store::currentVoicePairingId,
                            recordingPlay = app.store.recordingPlay,
                            wantPictures = app.chats.pictures::want,
                            pictureOf = app.chats.pictures::get,
                            card = card,
                            leftOut = out,
                            clipJumpPage = cardState.clipJumpPage,
                            clipJumpToken = cardState.clipJumpToken,
                            clock = clock,
                            now = now,
                            action = action,
                            isQueued = isQueuedHere,
                            queuedLabel = queuedLabel,
                            isRunning = isRunning,
                            isConfirmed = isConfirmedHere,
                            tappedOptionId = cardState.tappedOptionId,
                            selectedPartyRef = cardState.selectedPartyRef,
                            onStartNaming = {
                                app.store.playback.stop()
                                isPickingPerson = true
                            },
                            onTakeOut = { moment ->
                                takeOutVoiceMoment(card, moment, out)?.let { (nextTaken, nextIndex) ->
                                    haptics.performHapticFeedback(HapticFeedbackType.SegmentTick)
                                    updateState(card.ref) {
                                        it.copy(
                                            takenOut = nextTaken,
                                            clipJumpPage = nextIndex,
                                            clipJumpToken = it.clipJumpToken + 1,
                                        )
                                    }
                                }
                            },
                            onPutBack = {
                                putBackLastVoiceMoment(card, out)?.let { (nextTaken, restoredIndex) ->
                                    haptics.performHapticFeedback(HapticFeedbackType.SegmentTick)
                                    updateState(card.ref) {
                                        it.copy(
                                            takenOut = nextTaken,
                                            clipJumpPage = restoredIndex,
                                            clipJumpToken = it.clipJumpToken + 1,
                                        )
                                    }
                                }
                            },
                            onCancelQueued = {
                                updateState(card.ref) {
                                    it.copy(tappedOptionId = null, selectedPartyRef = null, confirmed = false)
                                }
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
                card = activeCard,
                everyone = app.people.directory.orEmpty(),
                wantPictures = app.chats.pictures::want,
                pictureOf = app.chats.pictures::get,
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

private data class VoiceDeckCardState(
    val takenOut: TakenOutVoices = TakenOutVoices(),
    val clipJumpPage: Int = 0,
    val clipJumpToken: Int = 0,
    val tappedOptionId: String? = null,
    val selectedPartyRef: String? = null,
    val confirmed: Boolean = false,
)

private const val SETTLED_CONTENT_KEY = "voices-settled"
private const val CONFIRM_HOLD_MS = 380L
