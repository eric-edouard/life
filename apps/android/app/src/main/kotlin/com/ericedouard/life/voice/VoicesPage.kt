package com.ericedouard.life.voice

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
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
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
import com.ericedouard.life.answers.HisClock
import com.ericedouard.life.answers.Naming
import com.ericedouard.life.answers.Party
import com.ericedouard.life.answers.RequestForOwner
import com.ericedouard.life.answers.answer
import com.ericedouard.life.answers.namingOption
import com.ericedouard.life.answers.suggestedParty
import com.ericedouard.life.cards.PersonPickList
import com.ericedouard.life.cards.hisClock
import com.ericedouard.life.shell.Page
import com.ericedouard.life.shell.PageFrame
import com.ericedouard.life.shell.ScrollingColumn
import com.ericedouard.life.toasts.Toast
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Face
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.QuietNote
import com.ericedouard.life.thread.ThreadRequestPresentation
import com.ericedouard.life.thread.ThreadRequestVerbPill
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.heading
import com.ericedouard.life.ui.small
import java.time.Instant
import kotlinx.coroutines.launch

/** Verb row opening the voices list (`VoicesRow.swift`). */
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
                if (count == 1) "Name 1 voice" else "Name $count voices",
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
 * Voices to name (`VoicesList.swift` + `VoicesFullScreenContent.swift`, rows A147, A150-A152):
 * reuses `Store.playback`, `Store.recordingPlay`, `ReadAlong`, `PersonPickList`, `CardWalk`, and `Toast`.
 * Never auto-plays audio and never names a voice without an explicit owner tap.
 */
data class VoicesPage(val initialRef: String? = null) : Page {
    @Composable override fun Content(app: App) {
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

        val queuedRefs = queued.mapTo(mutableSetOf()) { it.request.ref }
        val isQueued: (String) -> Boolean = { it in queuedRefs }
        val openRefs = openVoiceRefs(page?.cards.orEmpty(), queuedRefs)
        val openSet = openRefs.toSet()
        val voiceAsks = page?.cards.orEmpty().filter { it.ref in openSet }

        var chosen by remember(initialRef) {
            mutableStateOf<VoicesShowing?>(initialRef?.let(VoicesShowing::One))
        }
        val showing = chosen ?: VoicesShowing.List

        LaunchedEffect(openRefs, queuedRefs) {
            val next = reconcileVoicesShowing(showing, openRefs, isQueued)
            if (next != showing) chosen = next
        }

        val currentCard: RequestForOwner? = when (showing) {
            VoicesShowing.List -> null
            is VoicesShowing.One ->
                voiceAsks.firstOrNull { it.ref == showing.ref }?.card
                    ?: if (isQueued(showing.ref)) page?.card(showing.ref)?.card else null
            is VoicesShowing.Walk -> {
                val targetRef = if (showing.walk.ref in openRefs) showing.walk.ref
                else showing.walk.next { it in openRefs }?.ref
                targetRef?.let { ref -> voiceAsks.firstOrNull { it.ref == ref }?.card }
            }
        }

        val title = when (showing) {
            is VoicesShowing.Walk -> if (currentCard != null && !isQueued(currentCard.ref)) showing.walk.counter else "Voices"
            is VoicesShowing.One -> "Voice"
            VoicesShowing.List -> "Voices"
        }

        val clock = hisClock()
        val now = Instant.now()
        var clipOffset by remember(currentCard?.ref) { mutableIntStateOf(0) }
        var isPickingPerson by remember(currentCard?.ref) { mutableStateOf(false) }
        var tappedId by remember(currentCard?.ref) { mutableStateOf<String?>(null) }

        fun submitAnswer(
            card: RequestForOwner,
            request: AnswerRequest?,
            who: String?,
            toastTitle: String?,
            optionId: String?,
        ) {
            if (request == null) return
            val expectedConnectorPairing = app.store.api()?.pairingId ?: return
            val previousShowing = showing
            tappedId = optionId
            val job = answers.answer(request, card, drawn = emptySet()) ?: return
            app.store.scope.launch {
                job.join()
                if (app.store.api()?.pairingId != expectedConnectorPairing) return@launch
                val action = answers.states.value[card.ref]
                val wasConfirmed = action?.isConfirmed(isSend = false) == true
                val wasQueued = answers.queued.value.any { it.request.ref == card.ref }
                if (!wasConfirmed && !wasQueued) return@launch
                val recordedWho = who?.takeIf { it.isNotBlank() } ?: "Named"
                val shownToast = toastTitle?.takeIf { it.isNotBlank() } ?: recordedWho
                namedVoices.record(card, recordedWho, expectedConnectorPairing)
                if (wasConfirmed) {
                    app.toasts.post(
                        Toast(
                            title = shownToast,
                            tone = Toast.Tone.Done,
                            action = Toast.Action("Undo") {
                                if (app.store.api()?.pairingId != expectedConnectorPairing) return@Action
                                val undoJob = answers.tell(AnswerRequest.undoing(card.ref)) ?: return@Action
                                app.store.scope.launch {
                                    undoJob.join()
                                    if (app.store.api()?.pairingId != expectedConnectorPairing) return@launch
                                    if (answers.states.value[card.ref] is ActionState.Succeeded) {
                                        namedVoices.forget(card.ref)
                                        tappedId = null
                                        chosen = restoreVoiceAfterUndo(previousShowing, card.ref)
                                    }
                                }
                            },
                        ),
                        about = VOICE_TOAST_SUBJECT,
                        millis = 3_500L,
                    )
                } else {
                    app.toasts.post(
                        Toast(
                            title = "Saved to send later",
                            tone = Toast.Tone.Quiet,
                            action = Toast.Action("Undo") {
                                if (app.store.api()?.pairingId != expectedConnectorPairing) return@Action
                                answers.cancelQueued(card.ref)
                                namedVoices.forget(card.ref)
                                tappedId = null
                                chosen = restoreVoiceAfterUndo(previousShowing, card.ref)
                            },
                        ),
                        about = VOICE_TOAST_SUBJECT,
                        millis = 3_500L,
                    )
                }
            }
        }

        PageFrame(app, title) { padding ->
            ScrollingColumn(padding) {
                if (currentCard == null) {
                    VoicesListContent(
                        app = app,
                        waiting = voiceAsks.mapNotNull { it.card },
                        named = namedVoices.visible(openRefs),
                        queuedRefs = queuedRefs,
                        clock = clock,
                        now = now,
                        onOpen = { ref ->
                            clipOffset = 0
                            isPickingPerson = false
                            tappedId = null
                            chosen = VoicesShowing.One(ref)
                        },
                        onOneByOne = {
                            CardWalk.of(openRefs) { true }?.let { walk ->
                                clipOffset = 0
                                isPickingPerson = false
                                tappedId = null
                                chosen = VoicesShowing.Walk(walk)
                            }
                        },
                        onBackToChat = app.pages::back,
                    )
                } else {
                    val action = states[currentCard.ref] ?: ActionState.Idle
                    val isQueuedHere = isQueued(currentCard.ref)
                    val isRunning = action.isRunning || currentCard.ref in savingRefs
                    val isAnswered = tappedId != null && action.isConfirmed(isSend = false) &&
                        answers.answerGiven(currentCard.ref)?.isUndo != true
                    val peopleDirectory = app.people.directory.orEmpty()

                    VoiceDetailContent(
                        app = app,
                        card = currentCard,
                        clipOffset = clipOffset,
                        onAnotherMoment = { clipOffset += 1 },
                        clock = clock,
                        now = now,
                        action = action,
                        isQueued = isQueuedHere,
                        isRunning = isRunning,
                        isAnswered = isAnswered,
                        tappedId = tappedId,
                        isPickingPerson = isPickingPerson,
                        everyone = peopleDirectory,
                        onLoadPeople = { app.people.loadDirectory() },
                        onStartNaming = { isPickingPerson = true },
                        onCancelNaming = { isPickingPerson = false },
                        onSkip = {
                            chosen = skipVoiceShowing(showing, currentCard.ref, openRefs)
                        },
                        onCancelQueued = {
                            tappedId = null
                            answers.cancelQueued(currentCard.ref)
                            namedVoices.forget(currentCard.ref)
                        },
                        onPickOption = { option ->
                            if (option.id == currentCard.namingOption?.id) {
                                isPickingPerson = true
                            } else {
                                val who = if (option.id == VoiceOptionID.IS_THEM) {
                                    currentCard.suggestedParty?.let { if (it.isOwner) "You" else it.name } ?: option.label
                                } else {
                                    currentCard.voiceDisplayLabel(option, isPrimary = false)
                                }
                                val toastWho = currentCard.voiceToastTitle(option.id) ?: who
                                submitAnswer(currentCard, currentCard.answer(option), who, toastWho, option.id)
                            }
                        },
                        onPickPerson = { party ->
                            isPickingPerson = false
                            val who = if (party.isOwner) "You" else party.name
                            submitAnswer(currentCard, currentCard.answer(Naming.Person(party.ref)), who, who, currentCard.namingOption?.id)
                        },
                        onCreatePerson = { name ->
                            isPickingPerson = false
                            submitAnswer(currentCard, currentCard.answer(Naming.Name(name)), name, name, currentCard.namingOption?.id)
                        },
                    )
                }
            }
        }
    }
}

@Composable
private fun VoicesListContent(
    app: App,
    waiting: List<RequestForOwner>,
    named: List<NamedVoice>,
    queuedRefs: Set<String>,
    clock: HisClock,
    now: Instant,
    onOpen: (String) -> Unit,
    onOneByOne: () -> Unit,
    onBackToChat: () -> Unit,
) {
    val brand = Brand.current
    val scope = rememberCoroutineScope()
    val playback = app.store.playback
    val coordinator = app.store.recordingPlay
    val activeVoicePairingId by app.store.voicePairingIdFlow.collectAsStateWithLifecycle()

    var fetchingID by remember { mutableStateOf<String?>(null) }
    var failedID by remember { mutableStateOf<String?>(null) }
    var ownedPlaybackID by remember { mutableStateOf<String?>(null) }
    var latestAttempt by remember { mutableLongStateOf(0L) }
    var isAlive by remember { mutableStateOf(true) }

    DisposableEffect(coordinator, activeVoicePairingId) {
        isAlive = true
        onDispose {
            isAlive = false
            ownedPlaybackID?.let { playback.stopIf(it) }
            ownedPlaybackID = null
        }
    }

    fun playInline(source: ReadAlongSource) {
        val id = source.playbackID
        if (fetchingID == id) return
        val expectedVoicePairing = app.store.currentVoicePairingId()
        if (expectedVoicePairing == null) {
            failedID = id
            return
        }
        val attempt = coordinator.claim()
        latestAttempt = attempt
        fetchingID = id
        failedID = null
        scope.launch {
            val played = coordinator.playClip(source, atSeconds = 0.0, attempt = attempt, expectedPairing = expectedVoicePairing) { isAlive }
            if (!isAlive) return@launch
            if (attempt == latestAttempt) fetchingID = null
            if (played && coordinator.isCurrent(attempt, expectedVoicePairing)) {
                ownedPlaybackID = id
            } else if (!played && attempt == latestAttempt && coordinator.isCurrent(attempt, expectedVoicePairing)) {
                failedID = id
            }
        }
    }

    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(16.dp)) {
        if (waiting.isEmpty()) {
            Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                    Icon(painterResource(R.drawable.ic_tick), contentDescription = null, Modifier.size(18.dp), tint = brand.ok)
                    BasicText("All voices named", style = heading(brand.ink))
                }
                if (named.isEmpty()) QuietNote("Nothing left to name right now.")
            }
            Pill("Back to chat", primary = false, onClick = onBackToChat)
        } else {
            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                BasicText(
                    if (waiting.size == 1) "1 voice to name" else "${waiting.size} voices to name",
                    style = heading(brand.ink),
                )
                BasicText("Best with headphones.", style = small(brand.muted))
            }
            if (waiting.size > 1) {
                Pill("One by one", primary = true, Modifier.fillMaxWidth(), onClick = onOneByOne)
            }
            Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                waiting.forEach { voice ->
                    val clip = voice.latestVoiceClip
                    val source = remember(clip) { clip?.let(ReadAlongSource::fromClip) }
                    val sourceId = source?.playbackID.orEmpty()
                    val hasAudio = source?.audio is ReadAlongSource.Audio.Clip
                    val isCurrent = hasAudio && playback.playingID == sourceId
                    val isPlaying = isCurrent && playback.isPlaying
                    val isFetching = hasAudio && fetchingID == sourceId
                    val hasFailed = hasAudio && failedID == sourceId
                    val detail = voiceListRowDetail(voice, clock, now)
                    val titleText = voice.voiceListRowTitle
                    Row(
                        Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(12.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        if (hasAudio && source != null) {
                            ReadAlongPlayButton(
                                isPlaying = isPlaying,
                                isFetching = isFetching,
                                showSpinner = isFetching,
                                failed = hasFailed,
                                ink = brand.ink,
                                discBackground = brand.card,
                                onClick = {
                                    when {
                                        isPlaying -> playback.pause()
                                        isCurrent -> scope.launch { playback.resume() }
                                        else -> playInline(source)
                                    }
                                },
                            )
                        } else {
                            Box(
                                Modifier.size(48.dp).clip(CircleShape).background(brand.tint),
                                contentAlignment = Alignment.Center,
                            ) {
                                Icon(painterResource(R.drawable.ic_wave), contentDescription = null, Modifier.size(18.dp), tint = brand.muted)
                            }
                        }
                        Column(
                            Modifier
                                .weight(1f)
                                .heightIn(min = 48.dp)
                                .clip(RoundedCornerShape(Brand.control))
                                .clickable(role = Role.Button) { onOpen(voice.ref) }
                                .padding(vertical = 4.dp),
                            verticalArrangement = Arrangement.spacedBy(2.dp, Alignment.CenterVertically),
                        ) {
                            BasicText(
                                titleText,
                                style = body(if (voice.isVoiceListRowGuess) brand.ai else brand.ink).copy(fontWeight = FontWeight.SemiBold),
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                            if (detail != null) {
                                BasicText(detail, style = small(brand.muted), maxLines = 2, overflow = TextOverflow.Ellipsis)
                            }
                        }
                    }
                }
            }
        }

        if (named.isNotEmpty()) {
            Column(Modifier.padding(top = 8.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                BasicText("Named just now", style = small(brand.muted).copy(fontWeight = FontWeight.SemiBold))
                named.forEach { entry ->
                    val isEntryQueued = entry.ref in queuedRefs
                    val sub = listOfNotNull(
                        entry.heard?.conversation?.trim()?.ifEmpty { null },
                        entry.heard?.let { voiceHeardWhen(it, clock, now) },
                    ).joinToString(" · ")
                    Row(
                        Modifier
                            .fillMaxWidth()
                            .heightIn(min = 48.dp)
                            .then(
                                if (isEntryQueued) {
                                    Modifier.clip(RoundedCornerShape(Brand.control)).clickable(role = Role.Button) { onOpen(entry.ref) }
                                } else {
                                    Modifier
                                },
                            ),
                        horizontalArrangement = Arrangement.spacedBy(12.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Face(entry.who, isOrganization = false, picture = null, size = 44.dp)
                        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                            BasicText(entry.who, style = body(brand.ink).copy(fontWeight = FontWeight.SemiBold))
                            if (sub.isNotEmpty()) BasicText(sub, style = small(brand.muted), maxLines = 1, overflow = TextOverflow.Ellipsis)
                        }
                        if (isEntryQueued) {
                            BasicText("Waiting for your computer", style = small(brand.muted))
                        } else {
                            Box(
                                Modifier.size(28.dp).clip(CircleShape).background(brand.ok.copy(alpha = 0.14f)),
                                contentAlignment = Alignment.Center,
                            ) {
                                Icon(painterResource(R.drawable.ic_tick), contentDescription = "Named", Modifier.size(14.dp), tint = brand.ok)
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun VoiceDetailContent(
    app: App,
    card: RequestForOwner,
    clipOffset: Int,
    onAnotherMoment: () -> Unit,
    clock: HisClock,
    now: Instant,
    action: ActionState,
    isQueued: Boolean,
    isRunning: Boolean,
    isAnswered: Boolean,
    tappedId: String?,
    isPickingPerson: Boolean,
    everyone: List<Party>,
    onLoadPeople: suspend () -> Unit,
    onStartNaming: () -> Unit,
    onCancelNaming: () -> Unit,
    onSkip: () -> Unit,
    onCancelQueued: () -> Unit,
    onPickOption: (RequestForOwner.Option) -> Unit,
    onPickPerson: (Party) -> Unit,
    onCreatePerson: (String) -> Unit,
) {
    val brand = Brand.current
    val enabled = !isRunning && !isAnswered

    Column(Modifier.fillMaxWidth().alpha(if (enabled) 1f else 0.72f), verticalArrangement = Arrangement.spacedBy(16.dp)) {
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.Top) {
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                BasicText(card.question.ifBlank { "Who is this?" }, style = heading(brand.ink))
                BasicText(voiceHeardLine(card, clock, now), style = small(brand.muted))
            }
            if (!isQueued) {
                Box(
                    Modifier
                        .heightIn(min = 48.dp)
                        .clip(RoundedCornerShape(Brand.control))
                        .clickable(enabled = enabled, role = Role.Button, onClick = onSkip)
                        .padding(horizontal = 8.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    BasicText("Skip", style = body(brand.ink).copy(fontWeight = FontWeight.SemiBold))
                }
            }
        }

        if (card.clips.isNotEmpty()) {
            val clipIndex = (card.latestVoiceClipIndex + clipOffset) % card.clips.size
            val source = remember(card.ref, clipIndex, card.clips) {
                ReadAlongSource.fromClip(card.clips[clipIndex])
            }
            val another: (() -> Unit)? = if (card.clips.size > 1) onAnotherMoment else null
            Box(
                Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(Brand.block))
                    .background(brand.tint)
                    .padding(14.dp),
            ) {
                ReadAlong(
                    source = source,
                    playback = app.store.playback,
                    clips = app.store.clipAudio,
                    pairingId = app.store::currentVoicePairingId,
                    coordinator = app.store.recordingPlay,
                    isDimmedBeforePlay = false,
                    isVoiceCard = true,
                    anotherMoment = another,
                )
            }
        }

        if (!isPickingPerson) {
            card.voiceGuessReason?.let { why ->
                BasicText(why, style = small(brand.ai))
            }
        }

        if (isQueued) {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                QuietNote("Goes when your computer is back.")
                Pill("Cancel", primary = false, onClick = onCancelQueued)
            }
        } else if (isPickingPerson) {
            PersonPickList(
                card = card,
                everyone = everyone,
                onLoadPeople = onLoadPeople,
                onPick = onPickPerson,
                onCreate = onCreatePerson,
                onBack = onCancelNaming,
            )
        } else {
            val quickCandidates = remember(card) { card.voiceQuickCandidates() }
            if (quickCandidates.isNotEmpty()) {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    BasicText("Who was there", style = small(brand.muted))
                    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        quickCandidates.forEach { party ->
                            Pill(if (party.isOwner) "You" else party.name, primary = false) {
                                if (enabled) onPickPerson(party)
                            }
                        }
                    }
                }
            }

            card.voiceReachLine?.let { reach ->
                BasicText(reach, style = small(brand.muted))
            }

            val guessed = card.voiceGuessedOption
            val rest = card.options.filter { option -> option != guessed }
            Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                guessed?.let { primary ->
                    val label = if (isRunning && tappedId == primary.id) "Saving…" else card.voiceDisplayLabel(primary, isPrimary = true)
                    Pill(label, primary = true, Modifier.fillMaxWidth()) {
                        if (enabled) onPickOption(primary)
                    }
                }
                FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    rest.forEach { option ->
                        val label = if (isRunning && tappedId == option.id) "Saving…" else card.voiceDisplayLabel(option, isPrimary = false)
                        Pill(label, primary = false) {
                            if (enabled) {
                                if (option.id == card.namingOption?.id) onStartNaming() else onPickOption(option)
                            }
                        }
                    }
                }
            }

            card.voiceMediaNote?.let { note ->
                BasicText(note, style = small(brand.muted))
            }
        }

        if (action is ActionState.Failed) {
            BasicText(action.failure.reason, style = small(brand.flag))
        }
    }
}

private const val VOICE_TOAST_SUBJECT = "voiceNamed"
