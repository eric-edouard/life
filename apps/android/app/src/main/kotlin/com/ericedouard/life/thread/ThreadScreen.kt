package com.ericedouard.life.thread

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.scaleOut
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.animateScrollBy
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListLayoutInfo
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.input.setTextAndPlaceCursorAtEnd
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.Saver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.runtime.snapshots.Snapshot
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.nestedscroll.NestedScrollConnection
import androidx.compose.ui.input.nestedscroll.NestedScrollSource
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.layout
import androidx.compose.ui.layout.onSizeChanged
import android.content.ClipData
import android.content.ClipboardManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.compose.currentStateAsState
import com.ericedouard.life.App
import com.ericedouard.life.R
import com.ericedouard.life.answers.isRedoing
import com.ericedouard.life.answers.isDiscarded
import com.ericedouard.life.answers.AnswerRequest
import com.ericedouard.life.answers.RequestThreadItem
import com.ericedouard.life.cards.cardPage
import com.ericedouard.life.cards.CardRow
import com.ericedouard.life.cards.PeopleRow
import com.ericedouard.life.cards.PeopleWalkPage
import com.ericedouard.life.cards.hisClock
import com.ericedouard.life.cards.openPeopleRefs
import com.ericedouard.life.cards.rowLongPressLaterEffect
import com.ericedouard.life.spokenask.HeyLifeAskRow
import java.time.Instant
import java.time.LocalDate
import com.ericedouard.life.shell.OnMore
import com.ericedouard.life.shell.READING_WIDTH
import com.ericedouard.life.thread.ThreadTimeline.Line
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Motion
import com.ericedouard.life.ui.isReducedMotion
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.DesignBasic
import com.ericedouard.life.ui.LocalDesign
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.QuietNote
import com.ericedouard.life.ui.small
import com.ericedouard.life.settings.AgentWorkPage
import com.ericedouard.life.settings.AgentWorkPill
import com.ericedouard.life.voice.OwnerVoiceCandidateBatcher
import com.ericedouard.life.voice.OwnerVoiceRecovery
import com.ericedouard.life.voice.VoicesPage
import com.ericedouard.life.voice.VoicesRow
import com.ericedouard.life.voice.openVoiceRefs
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.filterNotNull

/**
 * The thread, oldest first, opened at its newest words, in the sizes and gaps he set. `ThreadScrollState` alone says how
 * it scrolls: rows keep their place from the top, so what grows below or is read above never moves what he reads; only
 * at the bottom does the thread follow (`keepBottom`), in the same frame.
 */
@Composable
fun ThreadScreen(app: App, padding: PaddingValues) {
    val model = app.thread
    val localRemainders by app.store.answers.localRemainders.collectAsStateWithLifecycle()
    val pending by app.store.presses.pending.collectAsStateWithLifecycle()
    val baseLines = remember(model.timeline.lines, localRemainders, model.page) {
        if (localRemainders.isEmpty()) model.timeline.lines
        else model.timelineWith(localRemainders).lines
    }
    val allLines = remember(baseLines, pending) {
        val visible = baseLines.mapNotNull { (it as? Line.Turn)?.entry?.pressId }.toSet()
        val waiting = pending.map { it.id }.toSet()
        val lines = if (waiting.isEmpty()) baseLines else baseLines.map { line ->
            if (line is Line.Turn && line.response?.pressId in waiting) line.copy(isPendingPress = true) else line
        }
        lines + pending.filterNot { it.id in visible }.map { press ->
            val entry = ThreadEntry(
                id = "press-${press.id}", at = java.time.Instant.ofEpochMilli(press.at),
                phase = ThreadEntry.Phase.Sending, pressId = press.id,
            )
            Line.Turn(entry, origin = null, response = entry, day = null, isPendingPress = true)
        }
    }
    val entryLoadState = threadEntryLoadState(app.entryToShow, allLines, model.pagesRead)
    LaunchedEffect(entryLoadState) {
        when (entryLoadState) {
            EntryLoadState.Idle, EntryLoadState.Loading -> return@LaunchedEffect
            is EntryLoadState.Found -> {
                app.entryToShow = null
                model.go(Jump.Target.Row(entryLoadState.rowKey))
            }
            EntryLoadState.NotFound -> {
                app.entryToShow = null
                app.toasts.say("That’s further back than this phone shows.")
            }
        }
    }
    val queuedAsks = model.queuedAsks
    if (allLines.isEmpty() && queuedAsks.isEmpty()) return NothingYet(app, padding, isLoadingEntry = entryLoadState == EntryLoadState.Loading)

    val queued by model.answers.queued.collectAsStateWithLifecycle()
    val states by model.answers.states.collectAsStateWithLifecycle()
    val savingRefs by model.answers.savingRefs.collectAsStateWithLifecycle()
    val queuedRefs = remember(queued) { queued.mapTo(mutableSetOf()) { it.request.ref } }
    val pairingStatus by app.store.pairing.status.collectAsStateWithLifecycle()
    val activeDismissalScope = remember(pairingStatus) {
        app.store.pairing.load()?.let { DismissedThreadAppearances.pairingScope(it.endpoint.origin, it.endpoint.clientId) }
    }
    val dismissed = app.dismissedAppearances.takeIf { it.scope == activeDismissalScope }
    val lines = remember(allLines, dismissed, queuedRefs, states) {
        if (dismissed == null || dismissed.entries.isEmpty()) allLines
        else buildList {
            var carriedDay: LocalDate? = null
            for (line in allLines) {
                val isHidden = line is Line.Card &&
                    line.card.ref !in queuedRefs &&
                    states[line.card.ref]?.isRunning != true &&
                    dismissed.isDismissed(line.card)
                if (isHidden) {
                    if (carriedDay == null && line.day != null) carriedDay = line.day
                    continue
                }
                val day = line.day ?: carriedDay
                if (day != null && line.day == null) {
                    add(
                        when (line) {
                            is Line.Turn -> line.copy(day = day)
                            is Line.Card -> line.copy(day = day)
                        },
                    )
                } else {
                    add(line)
                }
                carriedDay = null
            }
        }
    }
    if (lines.isEmpty() && queuedAsks.isEmpty()) return NothingYet(app, padding, isLoadingEntry = entryLoadState == EntryLoadState.Loading)
    val currentVisibleLines by rememberUpdatedState(lines)
    val currentQueuedCount by rememberUpdatedState(queuedAsks.size)

    val design = LocalDesign.current
    val focus = LocalFocusManager.current
    val keyboard = LocalSoftwareKeyboardController.current
    val list = rememberLazyListState()
    var scroll by rememberSaveable(stateSaver = SCROLL_SAVER) { mutableStateOf(ThreadScrollState()) }
    val gutter = design[DesignBasic.Gutter].dp
    val turnGap = design[DesignBasic.TurnGap].dp
    val threadCards = remember(lines) { lines.mapNotNull { (it as? Line.Card)?.card } }
    val allPageCards = model.page?.cards.orEmpty()
    val openPeople = remember(threadCards) { openPeopleRefs(threadCards) }
    val openVoices = remember(allPageCards, queuedRefs) { openVoiceRefs(allPageCards, queuedRefs) }
    val hasPeopleRow = openPeople.size >= 2 || openVoices.isNotEmpty()
    val timelineIndexByKey = remember(model.timeline.lines) {
        HashMap<String, Int>(model.timeline.lines.size * 2).apply {
            model.timeline.lines.forEachIndexed { index, item -> putIfAbsent(item.key, index) }
        }
    }
    val isAtTop by remember(list) { derivedStateOf { list.firstVisibleItemIndex == 0 } }
    val headerOffset = threadHeaderOffset(hasPeopleRow)
    // Header rows before `lines[0]`: day mark, plus optional `PeopleRow`.
    val last by rememberUpdatedState(threadBottomIndex(lines.size, hasPeopleRow, queuedAsks.size))
    val rowOffset by rememberUpdatedState(headerOffset)
    DisposableEffect(model, list) {
        val read = {
            list.layoutInfo.run {
                val foot = viewportEndOffset - afterContentPadding
                val seen = visibleItemsInfo.filter { it.offset + it.size > 0 && it.offset < foot }.map { it.index - rowOffset }
                threadRefsInView(currentVisibleLines, seen)
            }
        }
        model.rowsInView = read
        onDispose { if (model.rowsInView === read) model.rowsInView = { emptyList() } }
    }
    val room = remember { mutableIntStateOf(0) }
    var widthEpoch by remember { mutableIntStateOf(0) }
    val lastWidth = remember { intArrayOf(0) }
    val density = LocalDensity.current
    val viewportBarsPx = with(density) { (padding.calculateTopPadding() + padding.calculateBottomPadding()).roundToPx() }
    val answerRoom = remember(widthEpoch, density.fontScale) { AnswerRoomTracker() }
    val currentAnswerRoom by rememberUpdatedState(answerRoom)
    val keepBottom = rememberKeepBottom(
        list = list,
        lastIndex = last,
        viewportHeightPx = { room.intValue - viewportBarsPx },
        keepsBottom = scroll.keepsBottom,
        wasAtBottom = scroll.isAtBottom,
    )
    // At the very top nothing above holds his place: the row he had there keeps it as older ones come in over it.
    val oldest = lines.firstOrNull()?.key
    val drawnOldest = remember(list) { arrayOf(oldest) }
    SideEffect {
        val before = drawnOldest[0]
        drawnOldest[0] = oldest
        val top = list.layoutInfo.visibleItemsInfo.firstOrNull()?.takeIf { it.index == 0 && list.firstVisibleItemIndex == 0 }
        val now = if (before == null || before == oldest || top == null) -1 else lines.indexOfFirst { it.key == before }
        if (now > 0) list.requestScrollToItem(threadListIndex(now, hasPeopleRow), list.firstVisibleItemScrollOffset - top!!.size)
    }

    val hand = remember(list, focus, keyboard) {
        object : NestedScrollConnection {
            override fun onPreScroll(available: Offset, source: NestedScrollSource): Offset {
                if (source == NestedScrollSource.UserInput && available.y != 0f) {
                    focus.clearFocus()
                    keyboard?.hide()
                }
                return Offset.Zero
            }

            override fun onPostScroll(consumed: Offset, available: Offset, source: NestedScrollSource): Offset {
                val holds = model.isWorking && currentAnswerRoom.hasRoom
                scroll = scroll.seen(list.isAtBottom, holdsAnswerRoom = holds)
                    .let { if (source == NestedScrollSource.UserInput) it.dragged() else it }
                return Offset.Zero
            }
        }
    }
    LaunchedEffect(list) {
        // Before its first layout the list knows nothing of where it stands.
        snapshotFlow { if (list.layoutInfo.visibleItemsInfo.isEmpty()) null else list.isScrollInProgress to list.isAtBottom }.filterNotNull().collect { (isMoving, isAtBottom) ->
            val holds = model.isWorking && currentAnswerRoom.hasRoom
            scroll = scroll.seen(isAtBottom, holdsAnswerRoom = holds).let { if (isMoving) it else it.rested() }
            model.isAtRest = isAtBottom && !isMoving
        }
    }
    LaunchedEffect(list) {
        // Asked again on his next move or once rows came in, never by itself after a read that failed.
        snapshotFlow { Triple(list.firstVisibleItemIndex < ROWS_AHEAD && (scroll.hasScrolled || list.canScrollForward), last, list.isScrollInProgress) }
            .collect { (isNearTop) -> if (isNearTop) model.loadEarlier() }
    }
    LaunchedEffect(list) {
        snapshotFlow { model.jump }.filterNotNull().collectLatest { jump ->
            model.went(jump)
            val currentLines = currentVisibleLines
            val currentCards = currentLines.mapNotNull { (it as? Line.Card)?.card }
            val liveQueuedRefs = model.answers.queued.value.mapTo(mutableSetOf()) { it.request.ref }
            val currentHasPeopleRow = openPeopleRefs(currentCards).size >= 2 ||
                openVoiceRefs(model.page?.cards.orEmpty(), liveQueuedRefs).isNotEmpty()
            val index = when (val to = jump.target) {
                Jump.Target.Bottom, Jump.Target.Sent -> threadBottomIndex(currentLines.size, currentHasPeopleRow, currentQueuedCount)
                is Jump.Target.Row -> currentLines.indexOfLast { it.key == to.row }.let { if (it < 0) -1 else threadListIndex(it, currentHasPeopleRow) }
            }
            if (index < threadHeaderOffset(currentHasPeopleRow)) return@collectLatest
            scroll = scroll.jumped(jump.target, holdsAnswerRoom = model.isWorking && currentAnswerRoom.hasRoom)
            // The rows that came with it are laid out first.
            withFrameNanos {}
            list.animateScrollToItem(index)
            if (jump.target == Jump.Target.Bottom || jump.target == Jump.Target.Sent) list.animateScrollBy(list.belowPx.toFloat())
        }
    }
    // What Life said since he last read, and where it starts against what he sees.
    val readThrough = model.readThrough
    val unread = remember(lines, readThrough) { readThrough?.let { ThreadUnread.of(lines, it) } }
    val lifeLastSpokeAt = remember(lines) { ThreadUnread.lifeLastSpokeAt(lines) }
    val unreadIndex = unread?.let { threadListIndex(it.index, hasPeopleRow) }
    val unreadQuestionHeightPx = remember(unread?.first) { mutableIntStateOf(0) }
    val speakerGapPx = with(density) { design[DesignBasic.SpeakerGap].dp.roundToPx() }
    val slack = with(density) { 48.dp.roundToPx() }
    val unreadStart by remember(list, unreadIndex, unread, speakerGapPx) {
        derivedStateOf {
            val drawn = list.layoutInfo.visibleItemsInfo
            val row = drawn.firstOrNull { it.index == unreadIndex }
            val unreadLine = unread?.let { lines.getOrNull(it.index) }
            val answerOffset = if (unreadLine is Line.Turn && unreadLine.hasQuestion && unreadQuestionHeightPx.intValue > 0) {
                unreadQuestionHeightPx.intValue + speakerGapPx
            } else 0
            when {
                unreadIndex == null || drawn.isEmpty() -> UnreadStart.Elsewhere
                row == null -> if (unreadIndex < drawn.first().index) UnreadStart.Above else UnreadStart.Elsewhere
                else -> unreadStartOf(row.offset, answerOffset, list.layoutInfo.run { viewportEndOffset - afterContentPadding }, slack)
            }
        }
    }
    // The app's own state, not the tabs': leaving the app ends a reading at once.
    val lifecycle by LocalLifecycleOwner.current.lifecycle.currentStateAsState()
    val isInFront = lifecycle.isAtLeast(Lifecycle.State.RESUMED) && app.pages.isThreadOnTop && !app.setup.isShowing
    val inFrontSince = remember(isInFront) { if (isInFront) Instant.now() else null }
    val holdsAllUnread = model.holdsAllUnread
    // Days away: what he has not read goes further back than the newest page. A failed read is tried again on his next look,
    // never by itself.
    LaunchedEffect(isInFront && !holdsAllUnread, model.earliestRead) {
        if (isInFront && !holdsAllUnread) model.loadEarlier()
    }
    LaunchedEffect(unread, lifeLastSpokeAt, inFrontSince, holdsAllUnread) {
        val newest = lifeLastSpokeAt ?: return@LaunchedEffect
        // The first thread this phone shows is no backlog, and what comes in while he follows along is read as it comes.
        val comesInLive = unread != null && inFrontSince != null && unread.since >= inFrontSince && !list.isFarUp
        if (readThrough == null || comesInLive) model.hasRead(newest)
    }
    LaunchedEffect(unread?.first, unreadStart, isInFront, holdsAllUnread) {
        if (!isInFront || unreadStart != UnreadStart.OnScreen || lifeLastSpokeAt == null) return@LaunchedEffect
        // A scroll passing by, or a layout still settling, is no reading.
        delay(600)
        model.hasRead(lifeLastSpokeAt)
    }
    val edgePx = with(density) { EDGE.roundToPx() }
    val sentEndInsetPx = with(density) { (ThreadAnswerRoom.SENT_END_INSET_DP * density.fontScale.coerceAtLeast(1f)).dp.roundToPx() }
    val staleBecause = model.staleBecause
    val gone by app.discards.gone.collectAsStateWithLifecycle()
    val lastOwnerIndex = remember(lines) { lines.indexOfLast { it is Line.Turn && it.hasQuestion } }
    val lastAsk = remember(lines) { lines.lastOrNull { it is Line.Turn && it.origin == null }?.key }
    val newest = remember(lines) { lines.lastOrNull { it is Line.Turn }?.key }
    val activeVoicePairingId by app.store.voicePairingIdFlow.collectAsStateWithLifecycle()
    val voiceScope = rememberCoroutineScope()
    var voiceBatcherTick by remember { mutableIntStateOf(0) }
    val voiceBatcher = remember(activeVoicePairingId) {
        OwnerVoiceCandidateBatcher(scope = voiceScope, onChanged = { voiceBatcherTick += 1 })
    }
    DisposableEffect(voiceBatcher) {
        onDispose { voiceBatcher.clear() }
    }
    var confirmedVoiceTurns by remember(activeVoicePairingId) { mutableStateOf(emptySet<String>()) }
    val refusedTurns = remember(lines, activeVoicePairingId) {
        if (activeVoicePairingId == null) emptyList()
        else lines.filterIsInstance<Line.Turn>().mapNotNull { turn ->
            val e = turn.entry
            val ref = e.spokenTurn ?: return@mapNotNull null
            if (OwnerVoiceRecovery.canConfirmSpokenRefusal(
                    isFailed = e.phase == ThreadEntry.Phase.Failed,
                    hasAnswer = !e.answer.isNullOrBlank(),
                    jobId = ref.jobId,
                    turnIndex = ref.turnIndex,
                    isHostSupported = true,
                )
            ) ref else null
        }
    }
    LaunchedEffect(activeVoicePairingId, refusedTurns) {
        val pairing = activeVoicePairingId ?: return@LaunchedEffect
        val api = app.store.ownerVoiceFor(pairing) ?: return@LaunchedEffect
        if (refusedTurns.isNotEmpty()) {
            voiceBatcher.resolve(pairing, refusedTurns) { turns ->
                if (app.store.currentVoicePairingId() != pairing) throw CancellationException("Voice pairing changed")
                val reply = api.exactCandidates(turns)
                if (app.store.currentVoicePairingId() != pairing) throw CancellationException("Voice pairing changed")
                reply
            }
        }
    }
    LaunchedEffect(app.thread.pagesRead) { app.store.agents.refreshWork() }
    val agentWork = app.store.agents.work
    Box(
        Modifier.fillMaxSize().onSizeChanged {
            room.intValue = it.height
            if (it.width > 0) {
                if (lastWidth[0] != 0 && lastWidth[0] != it.width) widthEpoch++
                lastWidth[0] = it.width
            }
        }
            // A tap beside the rows puts the keyboard away.
            .pointerInput(Unit) { detectTapGestures { focus.clearFocus() } },
        contentAlignment = Alignment.BottomCenter,
    ) {
        val context = LocalContext.current
        val clock = hisClock()
        val nowInstant = remember(lines.size, queuedRefs) { Instant.now() }
        val columnWidthDp = (READING_WIDTH - gutter * 2).value.toDouble()
        val availableHeightDp = if (room.intValue > 0) (room.intValue - viewportBarsPx - edgePx * 2).coerceAtLeast(240) / density.density.toDouble() else 640.0
        val requestSpace = remember(availableHeightDp, columnWidthDp, density.fontScale) {
            ThreadRequestSpace(
                availableHeight = availableHeightDp,
                columnWidth = columnWidthDp,
                textScale = density.fontScale.toDouble(),
            )
        }
        val volumePlan = remember(lines, model.page, localRemainders, queuedRefs, gone, requestSpace) {
            val currentPage = model.page?.withLocalRemainders(localRemainders)
            val lookup: (String) -> RequestThreadItem? = { ref -> currentPage?.card(ref) }
            ThreadRequestVolume.standalonePlan(
                lines = lines,
                latestRef = { ref -> currentPage?.latestRef(ref) ?: ref },
                ask = lookup,
                isWithdrawn = { ref -> lookup(ref)?.closed?.withdrawn != null },
                isQueued = { ref -> ref in queuedRefs },
                isDiscarded = { item -> item.isDiscarded(gone) },
                space = requestSpace,
            )
        }
        val lastOwnerKey = remember(lines, lastOwnerIndex) { lines.getOrNull(lastOwnerIndex)?.key }
        val lastRowKey = remember(lines, queuedAsks) {
            queuedAsks.lastOrNull()?.let { "queued:${it.id}" } ?: lines.lastOrNull()?.key
        }
        val trackedKeys = remember(lines, queuedAsks, lastOwnerIndex) {
            if (lastOwnerIndex < 0) emptyList()
            else buildList {
                val total = lines.size + queuedAsks.size
                for (i in lastOwnerIndex until (total - 1)) {
                    add(if (i < lines.size) lines[i].key else "queued:${queuedAsks[i - lines.size].id}")
                }
            }
        }
        answerRoom.syncActive(lastOwnerKey, trackedKeys)
        fun roomModifier(key: String) = answerRoom.rowModifier(
            key = key, ownerKey = lastOwnerKey, lastKey = lastRowKey, trackedKeys = trackedKeys,
            viewportHeight = { room.intValue - viewportBarsPx }, sentEndInset = { sentEndInsetPx }, bottomEdge = edgePx,
        )
        LazyColumn(
            Modifier.fillMaxSize().nestedScroll(hand),
            state = list,
            contentPadding = PaddingValues(
                start = gutter, end = gutter, top = padding.calculateTopPadding() + EDGE, bottom = padding.calculateBottomPadding() + EDGE,
            ),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            item(key = "top") { lines.firstOrNull()?.day?.let { DayMark(it, Modifier.padding(bottom = turnGap)) } }
            if (hasPeopleRow) {
                item(key = "people-walk") {
                    Column(
                        Modifier.widthIn(max = READING_WIDTH - gutter * 2).fillMaxWidth().padding(bottom = turnGap),
                        verticalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        if (openVoices.isNotEmpty()) {
                            VoicesRow(openVoices.size) { app.pages.open(VoicesPage()) }
                        }
                        if (openPeople.size >= 2) {
                            PeopleRow(openPeople, openPeople) { refs -> app.pages.open(PeopleWalkPage(refs)) }
                        }
                    }
                }
            }
            itemsIndexed(lines, key = { _, line -> line.key }, contentType = { _, line -> line is Line.Turn }) { index, line ->
                val below = lines.getOrNull(index + 1)
                if (line.key == lastRowKey) SideEffect(keepBottom)
                Column(
                    Modifier.widthIn(max = READING_WIDTH - gutter * 2).fillMaxWidth()
                        .animateItem()
                        .then(roomModifier(line.key)),
                ) {
                    when (line) {
                        is Line.Turn -> {
                            val turnRef = line.entry.spokenTurn
                            val turnKey = turnRef?.let { "${it.jobId.lowercase()}#${it.turnIndex}" }
                            val currentVoicePairing = activeVoicePairingId?.takeIf { app.store.currentVoicePairingId() == it }
                            val isVoiceEligible = turnRef != null && OwnerVoiceRecovery.canConfirmSpokenRefusal(
                                isFailed = line.entry.phase == ThreadEntry.Phase.Failed,
                                hasAnswer = !line.entry.answer.isNullOrBlank(),
                                jobId = turnRef.jobId,
                                turnIndex = turnRef.turnIndex,
                                isHostSupported = currentVoicePairing != null,
                            )
                            val voiceClip = if (voiceBatcherTick >= 0 && isVoiceEligible && currentVoicePairing != null && turnRef != null) {
                                voiceBatcher.candidate(currentVoicePairing, turnRef.jobId, turnRef.turnIndex)
                            } else null
                            val timelineIndex = timelineIndexByKey[line.key] ?: -1
                            val isLastOwner = index == lastOwnerIndex
                            val isFirstUnread = unread?.index == index
                            val onQuestionHeight: ((Int) -> Unit)? = if (isLastOwner || isFirstUnread) {
                                { h ->
                                    if (isLastOwner) answerRoom.recordOwnerBubbleHeight(line.key, h)
                                    if (isFirstUnread) unreadQuestionHeightPx.intValue = h
                                }
                            } else null
                            Turn(
                                line, app,
                                isLatest = line.key == lastAsk,
                                isNewest = line.key == newest,
                                timeline = model.timeline,
                                timelineIndex = timelineIndex,
                                voiceClip = voiceClip,
                                voicePairingId = currentVoicePairing,
                                isVoiceConfirmed = currentVoicePairing != null && turnKey != null && turnKey in confirmedVoiceTurns,
                                onVoiceConfirmFinished = { outcome ->
                                    if (turnRef != null && currentVoicePairing != null && app.store.currentVoicePairingId() == currentVoicePairing) {
                                        voiceBatcher.invalidate(currentVoicePairing, turnRef.jobId, turnRef.turnIndex)
                                        if (outcome == OwnerVoiceRecovery.ConfirmState.Added && turnKey != null) {
                                            confirmedVoiceTurns = confirmedVoiceTurns + turnKey
                                        }
                                    }
                                },
                                onQuestionHeight = onQuestionHeight,
                                drawn = keepBottom,
                            )
                        }
                        is Line.Card -> {
                            val card = line.card
                            val isBusy = states[card.ref]?.isRunning == true ||
                                card.ref in queuedRefs ||
                                card.ref in savingRefs ||
                                card.card?.isRedoing == true
                            val onDismiss = if (card.isAnswerable && !isBusy) ({ app.dismissFromThread(card) }) else null
                            val planned = volumePlan[card.ref]
                            if (planned != null && planned.header != ThreadRequestVolume.Header.Omitted) {
                                ThreadRequestGroupHeader(planned.header)
                            }
                            val later = rowLongPressLaterEffect(card, isQueued = card.ref in queuedRefs, now = nowInstant, clock = clock)
                            RequestSettles(card to planned, { (shown, plan) -> shown.isDrawnInline(plan) }) { (shown, plan) ->
                                if (plan != null && shown.isDrawnInline(plan)) {
                                    GroupedThreadRequestRow(
                                        app = app,
                                        ask = shown,
                                        presentation = plan.presentation,
                                        plannedMode = plan.mode,
                                        isBusy = isBusy,
                                        laterEffect = later,
                                        onDismiss = onDismiss,
                                        isSoloOpen = plan.isSoloOpen,
                                        isSentOnRecord = card.closed?.sent != null,
                                    )
                                } else {
                                    CardRow(
                                        shown,
                                        model.answers,
                                        shown.isDiscarded(gone),
                                        laterEffect = later,
                                        onLater = { model.answers.tell(AnswerRequest.later(shown.ref)) },
                                        onCopyTitle = { title ->
                                            context.getSystemService(ClipboardManager::class.java)
                                                ?.setPrimaryClip(ClipData.newPlainText("Title", title))
                                            app.toasts.say("Copied")
                                        },
                                        onHide = onDismiss,
                                        verb = if (shown.isAnswerable) ThreadRequestPresentation.verb(shown, ThreadRequestPresentation.Row) else null,
                                        isSoloOpen = plan?.isSoloOpen == true,
                                    ) { app.pages.open(app.cardPage(shown.ref)) }
                                }
                            }
                        }
                    }
                    if (staleBecause != null && index == lines.lastIndex) Stale(staleBecause, Modifier.padding(top = turnGap), app::refresh)
                    // The gap and the day over the next row stand under this one: a row never changes for what comes in above it.
                    if (below != null) {
                        Spacer(Modifier.height(gapBetween(line, below, model)))
                        below.day?.let { DayMark(it, Modifier.padding(bottom = turnGap)) }
                    }
                }
            }
            itemsIndexed(queuedAsks, key = { _, it -> "queued:${it.id}" }) { _, queuedAsk ->
                val rowKey = "queued:${queuedAsk.id}"
                if (rowKey == lastRowKey) SideEffect(keepBottom)
                QueuedAskRow(
                    queued = queuedAsk,
                    sendNow = { model.sendQueuedAskNow(queuedAsk.id) },
                    edit = {
                        val item = model.takeQueuedAskForEdit(queuedAsk.id) ?: return@QueuedAskRow
                        app.draft("").setTextAndPlaceCursorAtEnd(item.words)
                        app.wantsField = true
                    },
                    cancel = { model.cancelQueuedAsk(queuedAsk.id) },
                    modifier = Modifier
                        .widthIn(max = READING_WIDTH - gutter * 2)
                        .fillMaxWidth()
                        .animateItem()
                        .then(roomModifier(rowKey))
                        .padding(top = turnGap),
                )
            }
        }
        if (entryLoadState == EntryLoadState.Loading) {
            Row(
                Modifier.align(Alignment.TopCenter)
                    .padding(top = padding.calculateTopPadding() + 12.dp)
                    .clip(RoundedCornerShape(Brand.panel))
                    .background(Brand.current.card)
                    .padding(horizontal = 16.dp, vertical = 10.dp)
                    .semantics { liveRegion = LiveRegionMode.Polite },
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                CircularProgressIndicator(Modifier.size(16.dp), color = Brand.current.muted, strokeWidth = 2.dp)
                QuietNote("Reading what Life sent…")
            }
        } else if (model.isLoadingEarlier && isAtTop) {
            Spinner("Reading earlier messages", Modifier.align(Alignment.TopCenter).padding(top = padding.calculateTopPadding() + EDGE))
        }
        AnswerNews(model, app.pages.isThreadInFront, Modifier.align(Alignment.TopCenter).padding(top = padding.calculateTopPadding()))
        val heyLifeState by app.store.heyLife.state.collectAsStateWithLifecycle()
        val heyLifeStop by app.store.heyLife.stopState.collectAsStateWithLifecycle()
        val bottomOverlay = when {
            heyLifeState?.showsBanner == true -> 1
            agentWork != null && agentWork.running.isNotEmpty() -> 2
            else -> 0
        }
        val openInlineCardIndices = remember(lines, volumePlan, hasPeopleRow) {
            buildSet {
                lines.forEachIndexed { index, line ->
                    if (line is Line.Card && line.card.isAnswerable && line.card.isDrawnInline(volumePlan[line.card.ref])) {
                        add(threadListIndex(index, hasPeopleRow))
                    }
                }
            }
        }
        val pillStripPx = with(density) { ThreadPillOverlap.STRIP_HEIGHT_DP.dp.roundToPx() }
        val answerBandPx = with(density) { ThreadPillOverlap.ANSWER_BAND_DP.dp.roundToPx() }
        val hideFloatingPills by remember(list, openInlineCardIndices, pillStripPx, answerBandPx) {
            derivedStateOf {
                val info = list.layoutInfo
                val foot = info.viewportEndOffset - info.afterContentPadding
                if (openInlineCardIndices.isEmpty() || foot <= 0) false
                else info.visibleItemsInfo.any { item ->
                    item.index in openInlineCardIndices && ThreadPillOverlap.overlaps(
                        bandTopPx = (item.offset + item.size - answerBandPx).coerceAtLeast(item.offset),
                        bandBottomPx = item.offset + item.size,
                        viewportBottomPx = foot,
                        stripHeightPx = pillStripPx,
                    )
                }
            }
        }
        val pillAlpha by animateFloatAsState(
            targetValue = if (hideFloatingPills) 0f else 1f,
            animationSpec = Motion.finiteSpec(Motion.Toast, isReducedMotion),
            label = "floatingPillAlpha",
        )
        // One stack over the field, so the button never covers Life's own pill.
        Column(
            Modifier.align(Alignment.BottomCenter).padding(bottom = padding.calculateBottomPadding() + 8.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            JumpButton(
                list = list,
                unreadAbove = unread?.takeIf { unreadStart == UnreadStart.Above }?.count,
                isHidden = hideFloatingPills,
                alpha = { pillAlpha },
            ) {
                val target = unread?.first?.takeIf { unreadStart == UnreadStart.Above }
                model.go(if (target != null) Jump.Target.Row(target) else Jump.Target.Bottom)
            }
            when (bottomOverlay) {
                1 -> heyLifeState?.let { active ->
                    HeyLifeAskRow(
                        state = active,
                        stopState = heyLifeStop,
                        onCancel = { app.store.heyLife.cancelAsk() },
                        onStop = { askId -> app.store.heyLife.stopAsk(askId) },
                        modifier = Modifier.widthIn(max = READING_WIDTH).padding(horizontal = gutter),
                    )
                }
                2 -> agentWork?.let { work ->
                    AgentWorkPill(
                        work = work,
                        onOpen = { app.pages.open(AgentWorkPage) },
                        modifier = Modifier
                            .graphicsLayer { alpha = pillAlpha }
                            .then(if (hideFloatingPills) Modifier.clearAndSetSemantics {} else Modifier),
                        clickable = !hideFloatingPills,
                    )
                }
            }
        }
    }
}

/** State of a notification/link jump waiting for a specific thread entry (`entryToShow`, row A033). */
internal sealed interface EntryLoadState {
    data object Idle : EntryLoadState
    data object Loading : EntryLoadState
    data class Found(val rowKey: String) : EntryLoadState
    data object NotFound : EntryLoadState
}

internal fun threadEntryLoadState(
    entryToShow: EntryToShow?,
    lines: List<Line>,
    pagesRead: Int,
): EntryLoadState {
    val wanted = entryToShow ?: return EntryLoadState.Idle
    val row = lines.firstOrNull { it is Line.Turn && it.entry.entry == wanted.id }
    if (row != null) return EntryLoadState.Found(row.key)
    return if (pagesRead > wanted.pagesRead) EntryLoadState.NotFound else EntryLoadState.Loading
}

/** What the rows at `indexes` are, by ref: a turn Life has numbered, a card. A header row or an ask still on its way is none. */
internal fun threadRefsInView(lines: List<Line>, indexes: List<Int>): List<String> = indexes.mapNotNull { index ->
    when (val line = lines.getOrNull(index)) {
        is Line.Turn -> line.entry.entry?.let { "entry:$it" }
        is Line.Card -> line.card.ref
        null -> null
    }
}

/** Number of header items rendered before `lines[0]` (day mark + optional `PeopleRow`). */
internal fun threadHeaderOffset(hasPeopleRow: Boolean): Int = if (hasPeopleRow) 2 else 1

/** LazyColumn item index for `lines[rowIndex]`. */
internal fun threadListIndex(rowIndex: Int, hasPeopleRow: Boolean): Int = rowIndex + threadHeaderOffset(hasPeopleRow)

/** LazyColumn item index for the last line in `lines` (plus any queued follow-up rows). */
internal fun threadBottomIndex(lineCount: Int, hasPeopleRow: Boolean, queuedCount: Int = 0): Int =
    (lineCount + queuedCount - 1).coerceAtLeast(0) + threadHeaderOffset(hasPeopleRow)

/** A queued ask waiting for the active turn to finish: dimmed owner bubble with inline Send now, Edit and Cancel. */
@Composable
private fun QueuedAskRow(
    queued: QueuedAsk,
    sendNow: () -> Unit,
    edit: () -> Unit,
    cancel: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val brand = Brand.current
    Column(
        modifier = modifier,
        horizontalAlignment = Alignment.End,
        verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        if (queued.words.isNotEmpty() || queued.files.isNotEmpty()) {
            val shown = queued.words.ifEmpty {
                if (queued.files.size == 1) "1 attachment" else "${queued.files.size} attachments"
            }
            Box(
                Modifier
                    .alpha(0.6f)
                    .clip(RoundedCornerShape(Brand.panel))
                    .background(brand.card)
                    .padding(horizontal = 18.dp, vertical = 14.dp),
            ) {
                BasicText(shown, style = body(brand.ink))
            }
        }
        Row(
            horizontalArrangement = Arrangement.spacedBy(12.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            BasicText("Queued", style = small(brand.muted))
            Row(
                Modifier
                    .heightIn(min = 48.dp)
                    .clip(RoundedCornerShape(50))
                    .clickable(role = Role.Button, onClick = sendNow)
                    .padding(horizontal = 8.dp),
                horizontalArrangement = Arrangement.spacedBy(4.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Icon(painterResource(R.drawable.ic_send), contentDescription = null, modifier = Modifier.size(14.dp), tint = brand.ink)
                BasicText("Send now", style = small(brand.ink))
            }
            Row(
                Modifier
                    .heightIn(min = 48.dp)
                    .clip(RoundedCornerShape(50))
                    .clickable(role = Role.Button, onClick = edit)
                    .padding(horizontal = 8.dp),
                horizontalArrangement = Arrangement.spacedBy(4.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Icon(painterResource(R.drawable.ic_pencil), contentDescription = null, modifier = Modifier.size(14.dp), tint = brand.muted)
                BasicText("Edit", style = small(brand.muted))
            }
            Box(
                Modifier
                    .size(48.dp)
                    .clip(CircleShape)
                    .clickable(role = Role.Button, onClickLabel = "Cancel queued message", onClick = cancel),
                contentAlignment = Alignment.Center,
            ) {
                Icon(
                    painterResource(R.drawable.ic_close),
                    contentDescription = "Cancel queued message",
                    modifier = Modifier.size(15.dp),
                    tint = brand.muted,
                )
            }
        }
    }
}

/** Tells TalkBack that an answer ended: its words come in unsaid, and the line of what Life does only goes away. */
@Composable
private fun AnswerNews(model: ThreadModel, isThreadInFront: Boolean, modifier: Modifier) {
    val haptics = LocalHapticFeedback.current
    val inFront by rememberUpdatedState(isThreadInFront)
    // Felt only with the thread in front (mirrors iOS `ThreadView.swift:784`, gated by `phone.haptics` via `LifeTheme`).
    OnMore(model.answersBegun) { if (inFront) haptics.performHapticFeedback(HapticFeedbackType.ContextClick) }
    var said by remember { mutableStateOf("") }
    var landed by remember { mutableIntStateOf(0) }
    OnMore(model.answersLanded) { landed++ }
    LaunchedEffect(landed) {
        if (landed == 0) return@LaunchedEffect
        // Emptied first: only a change is said, and the last answer may still stand there.
        said = ""
        delay(100)
        said = "Life answered"
        delay(2_000)
        said = ""
    }
    Box(modifier.size(1.dp).semantics { liveRegion = LiveRegionMode.Polite; contentDescription = said })
}

/** The newest page would not come: said under the last row, inside it, so the last row stays the list's end. */
@Composable
private fun Stale(why: String, modifier: Modifier, tryAgain: () -> Unit) =
    Column(modifier.semantics { liveRegion = LiveRegionMode.Polite }, Arrangement.spacedBy(8.dp)) {
        QuietNote("This may not be the newest. $why")
        Pill("Try again", primary = false, onClick = tryAgain)
    }

/** Words of his that nothing answered yet stay close to his next ones. */
@Composable
private fun gapBetween(above: Line, line: Line, model: ThreadModel) = remember(line, above) {
    derivedStateOf {
        val isAlone = above is Line.Turn && line is Line.Turn && line.day == null && line.hasQuestion &&
            !above.showsLife(above.response?.let { model.live[it.id] }, above.response != null && model.working?.id == above.response.id)
        if (isAlone) 12.dp else null
    }
}.value ?: LocalDesign.current[DesignBasic.TurnGap].dp

/** More than a screen above the newest words. */
private val LazyListState.isFarUp get() = layoutInfo.run { belowPx > viewportEndOffset - afterContentPadding }

/** The one button floating over the thread's foot: up to the words he hasn't read, else down to the newest. */
@Composable
private fun JumpButton(
    list: LazyListState,
    unreadAbove: Int?,
    isHidden: Boolean = false,
    alpha: () -> Float = { 1f },
    go: () -> Unit,
) {
    val brand = Brand.current
    val haptics = LocalHapticFeedback.current
    val isFar by remember(list) { derivedStateOf { list.isFarUp } }
    val onClick = {
        haptics.performHapticFeedback(HapticFeedbackType.SegmentTick)
        go()
    }
    // Its words stay as it leaves.
    val lastCount = remember { mutableIntStateOf(0) }
    if (unreadAbove != null) lastCount.intValue = unreadAbove
    Box(
        Modifier
            .graphicsLayer { this.alpha = alpha() }
            .then(if (isHidden) Modifier.clearAndSetSemantics {} else Modifier),
        contentAlignment = Alignment.BottomCenter,
    ) {
        AnimatedVisibility(unreadAbove != null, enter = fadeIn() + scaleIn(), exit = fadeOut() + scaleOut()) {
            val count = unreadAbove ?: lastCount.intValue
            // Messaging's own words for it (`WaitingPill`).
            val words = if (count == 1) "1 new message" else "$count new messages"
            Row(
                Modifier.heightIn(min = 48.dp).clip(CircleShape).background(brand.card)
                    .then(if (!isHidden) Modifier.clickable(role = Role.Button, onClick = onClick) else Modifier)
                    .padding(horizontal = 16.dp, vertical = 10.dp)
                    .semantics { contentDescription = "$words. Goes to where you left off" },
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                BasicText(words, style = small(brand.ink))
                Icon(painterResource(R.drawable.ic_arrow_up), contentDescription = null, Modifier.size(16.dp), tint = brand.ink)
            }
        }
        AnimatedVisibility(isFar && unreadAbove == null, enter = fadeIn() + scaleIn(), exit = fadeOut() + scaleOut()) {
            Box(
                Modifier.size(40.dp).clip(CircleShape).background(brand.card)
                    .then(if (!isHidden) Modifier.clickable(role = Role.Button, onClick = onClick) else Modifier)
                    .semantics { contentDescription = "Scroll to bottom" },
                contentAlignment = Alignment.Center,
            ) {
                Icon(painterResource(R.drawable.ic_arrow_down), contentDescription = null, tint = brand.ink)
            }
        }
    }
}

/** No row to draw: the first read under way or failed, else nothing said yet. */
@Composable
private fun NothingYet(app: App, padding: PaddingValues, isLoadingEntry: Boolean = false) {
    val problem = app.thread.problem
    // Leave room under the standing connection toast when Life is out of reach (#5406).
    val toastClearance = if (app.thread.outOfReachSince != null) 56.dp else 0.dp
    Column(
        Modifier.fillMaxSize().padding(padding).padding(top = toastClearance).padding(20.dp),
        Arrangement.spacedBy(16.dp, Alignment.CenterVertically),
        Alignment.CenterHorizontally,
    ) {
        when {
            isLoadingEntry && problem == null -> {
                Spinner("Reading what Life sent")
                QuietNote("Reading what Life sent…")
            }
            app.thread.page != null -> {
                Icon(painterResource(R.drawable.ic_mark), contentDescription = null, Modifier.size(48.dp), tint = Brand.current.muted)
                QuietNote("Ask Life anything")
            }
            problem != null -> {
                QuietNote(problem)
                Pill("Try again", primary = false, onClick = app::refresh)
            }
            else -> Spinner("Reading your thread")
        }
    }
}

@Composable
private fun Spinner(says: String, modifier: Modifier = Modifier) =
    CircularProgressIndicator(modifier.size(28.dp).semantics { contentDescription = says }, color = Brand.current.muted, strokeWidth = 3.dp)

/** How much of the thread is under what he sees: measured while the last row is on screen, guessed from the rows on
 * screen beyond that. */
private val LazyListState.belowPx: Int get() = layoutInfo.belowPx
private val LazyListLayoutInfo.belowPx: Int
    get() {
        val shown = visibleItemsInfo
        val lowest = shown.lastOrNull() ?: return 0
        val hidden = totalItemsCount - 1 - lowest.index
        return lowest.offset + lowest.size - (viewportEndOffset - afterContentPadding) + hidden * (shown.sumOf { it.size } / shown.size)
    }

/** Near enough: a last line half out of sight is still the bottom. Nothing laid out yet is too. */
internal val LazyListState.isAtBottom: Boolean
    get() = layoutInfo.run { (visibleItemsInfo.isEmpty() || visibleItemsInfo.last().index == totalItemsCount - 1) && belowPx <= NEAR_PX }

/** Shared bottom-keeper for `ThreadScreen` and `PluginChatScreen`: anchors to bottom when [keepsBottom] is true OR
 * when the viewport shrinks (keyboard / composer) while [wasAtBottom] is true — never following content growth while
 * reading (#2, #3, #6, #7). */
@Composable
internal fun rememberKeepBottom(
    list: LazyListState,
    lastIndex: Int,
    viewportHeightPx: () -> Int,
    keepsBottom: Boolean,
    wasAtBottom: Boolean,
): () -> Unit {
    val last by rememberUpdatedState(lastIndex)
    val anchored by rememberUpdatedState(keepsBottom)
    val atBottom by rememberUpdatedState(wasAtBottom)
    val readViewport by rememberUpdatedState(viewportHeightPx)
    val keep = remember(list) {
        { if (anchored && !list.isScrollInProgress && list.isAtBottom) list.requestScrollToItem(last, PAST_ITS_END) }
    }
    LaunchedEffect(list) {
        var prevViewport = 0
        var prevAtBottom = true
        snapshotFlow { readViewport() to atBottom }.collect { (vp, bottom) ->
            if (prevViewport > 0 && vp in 1..<prevViewport && prevAtBottom && !list.isScrollInProgress) {
                list.requestScrollToItem(last, PAST_ITS_END)
            } else {
                prevAtBottom = bottom
            }
            prevViewport = vp
        }
    }
    SideEffect(keep)
    return keep
}

/** Keyed height tracker for answer room: unmeasured rows between owner and last yield zero room, and the last row
 * remeasures only when a tracked row in that range changes height (never on scroll). */
internal class AnswerRoomTracker {
    private var ownerBubbleKey: String? = null
    private var ownerBubbleHeightPx: Int = 0
    private var activeOwnerKey: String? = null
    private var activeTrackedKeys: Set<String> = emptySet()
    private val rowHeights = HashMap<String, Int>()
    var version by mutableIntStateOf(0)
        private set
    var hasRoom: Boolean = false

    fun syncActive(ownerKey: String?, trackedKeys: List<String>) {
        activeOwnerKey = ownerKey
        activeTrackedKeys = if (trackedKeys.isEmpty()) emptySet() else trackedKeys.toHashSet()
    }

    fun recordOwnerBubbleHeight(key: String, height: Int) {
        if (ownerBubbleKey != key || ownerBubbleHeightPx != height) {
            ownerBubbleKey = key
            ownerBubbleHeightPx = height
            if (key == activeOwnerKey && activeTrackedKeys.isNotEmpty()) {
                Snapshot.withMutableSnapshot { version++ }
            }
        }
    }

    fun recordRowHeight(key: String, height: Int) {
        if (rowHeights[key] != height) {
            rowHeights[key] = height
            if (key in activeTrackedKeys) {
                Snapshot.withMutableSnapshot { version++ }
            }
        }
    }

    fun ownerBubbleHeight(ownerKey: String): Int? =
        if (ownerBubbleKey == ownerKey && ownerBubbleHeightPx > 0) ownerBubbleHeightPx else null

    /** Total measured height between the bottom of the owner bubble at [ownerKey] and the top of the last row.
     * Returns `null` if the owner bubble or any row in [trackedKeys] is unmeasured (no phantom room). */
    fun belowBubbleBeforeLast(ownerKey: String, trackedKeys: List<String>): Int? {
        val bubbleH = ownerBubbleHeight(ownerKey) ?: return null
        if (trackedKeys.isEmpty()) return 0
        var total = 0
        for (key in trackedKeys) {
            val h = rowHeights[key] ?: return null
            total += if (key == ownerKey) (h - bubbleH).coerceAtLeast(0) else h
        }
        return total
    }

    /** Shared modifier for both `ThreadScreen` and `PluginChatScreen`. Called inside each `LazyColumn` item's own
     * scope so only the trailing item observes [version] when rows sit between owner and last (never on scroll). */
    fun rowModifier(
        key: String,
        ownerKey: String?,
        lastKey: String?,
        trackedKeys: List<String>,
        viewportHeight: () -> Int,
        sentEndInset: () -> Int,
        bottomEdge: Int,
        gapAfter: Int = 0,
    ): Modifier = when {
        ownerKey == null || lastKey == null -> Modifier
        key == lastKey -> {
            val v = if (trackedKeys.isNotEmpty()) version else 0
            Modifier.layout { measurable, constraints ->
                @Suppress("UNUSED_EXPRESSION")
                v
                val placeable = measurable.measure(constraints)
                val vp = viewportHeight()
                val before = if (vp > 0) belowBubbleBeforeLast(ownerKey, trackedKeys) else null
                val finalHeight = if (before == null) {
                    hasRoom = false
                    placeable.height
                } else {
                    val bubbleH = ownerBubbleHeight(ownerKey) ?: 0
                    val belowInLast = if (trackedKeys.isEmpty()) (placeable.height - bubbleH).coerceAtLeast(0) else placeable.height
                    val h = ThreadAnswerRoom.itemHeight(
                        naturalItemHeight = placeable.height,
                        belowBubbleInLastItem = belowInLast,
                        belowBubbleBeforeLast = before,
                        viewportHeight = vp,
                        sentEndInset = sentEndInset(),
                        bottomEdge = bottomEdge,
                    )
                    hasRoom = h > placeable.height
                    h
                }
                layout(placeable.width, finalHeight.coerceIn(constraints.minHeight, constraints.maxHeight)) {
                    placeable.place(0, 0)
                }
            }
        }
        key in trackedKeys -> Modifier.reportHeight { h -> recordRowHeight(key, h + gapAfter) }
        else -> Modifier
    }
}

internal fun Modifier.reportHeight(onHeight: ((Int) -> Unit)?): Modifier =
    if (onHeight == null) this else layout { measurable, constraints ->
        val placeable = measurable.measure(constraints)
        onHeight(placeable.height)
        layout(placeable.width, placeable.height) { placeable.place(0, 0) }
    }

private val SCROLL_SAVER = Saver<ThreadScrollState, List<String>>(
    save = { state ->
        when (state.mode) {
            ThreadScrollState.Mode.Bottom -> listOf("bottom")
            ThreadScrollState.Mode.Reading -> listOf("reading")
        }
    },
    restore = { kept ->
        ThreadScrollState(
            when (kept[0]) {
                "reading" -> ThreadScrollState.Mode.Reading
                else -> ThreadScrollState.Mode.Bottom
            },
        )
    },
)

private val EDGE = 12.dp
private const val NEAR_PX = 120
private const val ROWS_AHEAD = 8
/** Further than any row is tall: asked to start there, the list stops at its end. */
private const val PAST_ITS_END = 1_000_000
