package com.ericedouard.life.messaging

import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.scaleOut
import androidx.compose.foundation.interaction.DragInteraction
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.input.nestedscroll.NestedScrollConnection
import androidx.compose.ui.input.nestedscroll.NestedScrollSource
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleStartEffect
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import com.ericedouard.life.App
import com.ericedouard.life.answers.ChatAnswerEnd
import com.ericedouard.life.cards.hisClock
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.connector.OutOfReachReason
import com.ericedouard.life.connector.proposePluginAction
import com.ericedouard.life.files.ChatFileItem
import com.ericedouard.life.files.ChatFilePage
import com.ericedouard.life.settings.pluginSymbolDrawable
import com.ericedouard.life.shell.READING_WIDTH
import com.ericedouard.life.toasts.Toast
import com.ericedouard.life.dictation.DICTATION_BAR_ROOM
import com.ericedouard.life.dictation.isDictationBarShown
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.DesignBasic
import com.ericedouard.life.ui.JumpPill
import com.ericedouard.life.ui.LocalDesign
import com.ericedouard.life.ui.Motion
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.PluginAnnotationPills
import com.ericedouard.life.ui.PluginAnnotationSheet
import com.ericedouard.life.ui.QuietNote
import com.ericedouard.life.ui.RowHeights
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.heading
import com.ericedouard.life.ui.isReducedMotion
import com.ericedouard.life.ui.rememberIsFarUp
import com.ericedouard.life.ui.small
import java.time.Instant
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch

/** A chat from its foot up. At the newest it follows what comes; above, only his finger or a jump moves it, and older
 * messages go in over what he reads with nothing moving (the list counts from the foot). */
@Composable
internal fun ChatPageScreen(app: App, model: ChatPageModel, around: String?, hasOpened: Boolean, row: ChatRow?, padding: PaddingValues) {
    val clock = hisClock()
    val scope = rememberCoroutineScope()
    val state = rememberLazyListState()
    val now by produceState(Instant.now()) {
        while (true) {
            delay(60_000)
            value = Instant.now()
        }
    }
    val gutter = LocalDesign.current[DesignBasic.Gutter].dp
    val chat = model.chat
    // His first message in an empty chat stands at the foot from his tap, as in any other.
    if (chat == null || model.messages.isEmpty() && app.chats.sends(model.effectiveTarget).outgoing.isEmpty()) {
        val refresh: () -> Unit = { scope.launch { model.refresh() } }
        return NothingRead(app, model, row, refresh, Modifier.padding(padding).padding(horizontal = gutter))
    }

    // Newest first, as the list counts.
    val rows = remember(model.messages, model.firstUnread, clock.zone) { messageRows(model.messages, model.firstUnread, clock.zone).asReversed() }
    var isAtNewest by rememberSaveable { mutableStateOf(true) }
    /** The newest message as he scrolled up from it. */
    var leftAt by rememberSaveable { mutableStateOf<String?>(null) }
    var hasLanded by rememberSaveable { mutableStateOf(around == null) }
    var jumpTo by remember { mutableStateOf(around.takeUnless { hasLanded }) }
    var flashed by remember { mutableStateOf<String?>(null) }
    var jumpToNewest by remember { mutableStateOf<Job?>(null) }
    var selectedAnnotation by remember { mutableStateOf<PluginAnnotation?>(null) }
    var edited by remember { mutableStateOf<ChatMessage?>(null) }
    var focusedMessage by remember { mutableStateOf<ChatMessage?>(null) }
    var confirmUnsend by remember { mutableStateOf<Pair<ChatMessage, Int?>?>(null) }
    var reactionDetail by remember { mutableStateOf<ChatMessage.Reaction?>(null) }
    var emojiPickerFor by remember { mutableStateOf<ChatMessage?>(null) }
    /** What he forwards and the chat he picked, by their ids: both stand while he signs in again on a page over this one. */
    var forwardingId by rememberSaveable { mutableStateOf<String?>(null) }
    var forwardingInto by rememberSaveable { mutableStateOf<String?>(null) }
    var forwarding by remember { mutableStateOf(forwardable(model.messages, forwardingId)) }
    val context = LocalContext.current
    val focus = LocalFocusManager.current
    val keyboard = LocalSoftwareKeyboardController.current
    val reducedMotion = isReducedMotion
    val dismissImeOnScroll = remember(focus, keyboard) {
        object : NestedScrollConnection {
            override fun onPreScroll(available: Offset, source: NestedScrollSource): Offset {
                if (source == NestedScrollSource.UserInput && available.y != 0f) {
                    focus.clearFocus()
                    keyboard?.hide()
                }
                return Offset.Zero
            }
        }
    }
    val shown by rememberUpdatedState(rows)
    val hasAsked by rememberUpdatedState(hasOpened)
    val activeTarget = model.effectiveTarget
    // With the rows, never an effect after them: a message and the bubble it replaces would both be drawn for a frame.
    val sends = remember(activeTarget, model.messages) { app.chats.sends(activeTarget).also {
        it.shown(model.messages)
        it.uploads.forEach(app.chats.media::handOver)
    } }
    val gone by app.discards.gone.collectAsState()
    val answerStates by app.store.answers.states.collectAsState()
    val unsureSends by app.store.answers.unsureSends.collectAsState()
    val openDrafts = remember(model.drafts, gone, sends.replaced) { DraftReply.openDrafts(model.drafts, gone, sends.replaced) }
    val pageTarget = remember(activeTarget) { activeTarget.toPageTarget() }
    val newestMsg = model.messages.lastOrNull()
    val activeEntry = pageTarget?.let { DraftReply.findEntry(app.thread.entries, sends.draftAskID, it, newestMsg, sends.endedAsks) }
    val writing = pageTarget?.let { target ->
        DraftReply.writing(activeEntry, target, newestMsg, activeEntry?.let { entry -> app.thread.live[entry.id] }, app.thread.outOfReachReason == OutOfReachReason.Offline)
    }
    val hasWaitingDraft = DraftReply.hasWaitingDraft(openDrafts, sends)
    var draftReveal by remember(activeTarget) { mutableStateOf(PageDraftReveal(isPending = true)) }
    val hasNewAtFoot = sends.outgoing.isNotEmpty() || openDrafts.isNotEmpty() || sends.activeDrafts.isNotEmpty() || writing != null
    val roomClosing = animateFloatAsState(if (sends.keepsDraftRoom) 1f else 0f, if (sends.keepsDraftRoom || reducedMotion) snap() else tween(300), label = "draftRoom")
    val isRoomClosing by remember { derivedStateOf { roomClosing.value > 0f } }
    val showsFoot = hasNewAtFoot || sends.rested != null || sends.keepsDraftRoom || isRoomClosing
    // At the foot of the chat, not of a page in its middle.
    val typers = if (model.hasLater) emptyList() else app.chats.typingIn(chat.chats)
    // Never over what he drafts or sends: each message of it would land above the dots. The head says who is typing.
    val typing = if (showsFoot) emptyList() else typers
    // What he sent makes room for a new draft, a message of his own, or someone typing now.
    LaunchedEffect(sends.rested, hasNewAtFoot, typers.isEmpty()) {
        if (hasNewAtFoot || typers.isNotEmpty()) sends.endRest()
        if (typers.isNotEmpty()) sends.endDraftRoom()
    }
    DisposableEffect(sends) { onDispose { sends.endRest() } }
    LifecycleStartEffect(sends) { onStopOrDispose { sends.endDraftRoom() } }
    /** What stands under the newest message. */
    val underRows by rememberUpdatedState((if (typing.isEmpty() && !model.isLaterMissing) 0 else 1) + (if (showsFoot) 1 else 0))

    fun stopDraftAsk() {
        val entry = activeEntry ?: return
        if (sends.draftAskID == null) sends.asked(entry.id)
        sends.endAsk(isStopped = true)
        app.thread.stop(entry.id)
    }

    LaunchedEffect(state.interactionSource) {
        state.interactionSource.interactions.collect { interaction ->
            if (interaction is DragInteraction.Start) {
                // His finger wins over an arrow still reading.
                jumpToNewest?.cancel()
                draftReveal = draftReveal.noteUserScroll()
            }
        }
    }
    LaunchedEffect(state) {
        snapshotFlow { state.isScrollInProgress }.collect { isMoving ->
            if (state.layoutInfo.totalItemsCount == 0) return@collect
            if (isMoving) {
                if (!draftReveal.isAnimatingReveal && !state.isAtFoot) draftReveal = draftReveal.noteUserScroll()
                return@collect
            }
            draftReveal = draftReveal.noteScrollIdle()
            val isThere = state.isAtFoot && !model.hasLater
            if (isAtNewest && !isThere) leftAt = shown.firstOrNull()?.message?.id
            isAtNewest = isThere
        }
    }
    // The pages between an older message and the newest are not news.
    LaunchedEffect(model) { snapshotFlow { model.hasLater }.drop(1).collect { if (!it && !isAtNewest) leftAt = shown.firstOrNull()?.message?.id } }
    LaunchedEffect(model.drafts, model.loadedAt != null) {
        if (model.loadedAt != null) {
            sends.reads(model.drafts)
        }
    }
    val latestEntry by rememberUpdatedState(activeEntry)
    LaunchedEffect(newestMsg?.id) {
        if (newestMsg != null) sends.newestChanged(newestMsg.id, isIncoming = !newestMsg.fromMe)
        if (!DraftReply.isDrafting(latestEntry)) sends.endAsk()
    }
    LaunchedEffect(activeEntry?.id) {
        if (sends.draftAskID == null && activeEntry != null) sends.asked(activeEntry.id)
    }
    LaunchedEffect(DraftReply.isLanding(activeEntry)) {
        if (!DraftReply.isLanding(activeEntry)) return@LaunchedEffect
        delay(DraftReply.LANDING_TIMEOUT_MILLIS)
        sends.endAsk()
    }
    // What comes at the foot pushes nothing by itself: the list holds the row it had.
    LaunchedEffect(rows.firstOrNull()?.message?.id, typing.isEmpty(), sends.launched, showsFoot) { if (isAtNewest && jumpTo == null) state.scrollToItem(0) }
    LaunchedEffect(hasWaitingDraft, state.layoutInfo.totalItemsCount > 0) {
        if (hasWaitingDraft && draftReveal.isPending && jumpTo == null && !isAtNewest && state.layoutInfo.totalItemsCount > 0 && !state.isScrollInProgress) {
            draftReveal = draftReveal.notePillJump()
            isAtNewest = true
            scope.launch {
                try {
                    state.animateScrollToItem(0)
                } finally {
                    draftReveal = draftReveal.noteScrollIdle()
                }
            }
        }
    }
    LaunchedEffect(state) {
        snapshotFlow { (state.layoutInfo.visibleItemsInfo.lastOrNull()?.index ?: 0) to state.layoutInfo.totalItemsCount }
            .distinctUntilChanged()
            .collect { (last, count) -> if (count > 0 && last >= count - ROWS_AHEAD) scope.launch { model.readEarlier() } }
    }
    LaunchedEffect(state) {
        snapshotFlow { state.firstVisibleItemIndex to state.layoutInfo.totalItemsCount }
            .distinctUntilChanged()
            .collect { (first) -> if (first <= ROWS_AHEAD && model.hasLater) scope.launch { model.readLater() } }
    }
    val owner = LocalLifecycleOwner.current
    // In front, with nothing over it: a sheet or a menu of ours is a window of its own, and what comes in under it is not seen.
    val window = LocalWindowInfo.current
    LaunchedEffect(state, model) {
        snapshotFlow {
            state.layoutInfo.visibleItemsInfo.mapNotNull { it.key as? String }.toSet()
        }.distinctUntilChanged().collect { ids -> model.noteSeenMessages(ids) }
    }
    LaunchedEffect(model, owner, window) {
        owner.repeatOnLifecycle(Lifecycle.State.RESUMED) {
            model.keepRead(
                // Past the bottom padding, which counts back from 0.
                { message -> window.isWindowFocused && state.layoutInfo.visibleItemsInfo.any { it.key == message && it.offset + it.size > 0 } },
            ) { to, receipts -> app.chats.readAsSeen(model, to, receipts) }
        }
    }
    LaunchedEffect(jumpTo) {
        val message = jumpTo ?: return@LaunchedEffect
        val index = snapshotFlow { shown.indexOfFirst { it.message.id == message } to (hasAsked && !model.isLookingFor) }
            .first { (index, isOver) -> index >= 0 || isOver }.first
        hasLanded = true
        if (index < 0) {
            app.toasts.say("Couldn’t find that message.")
            jumpTo = null
            return@LaunchedEffect
        }
        if (isAtNewest) leftAt = shown.firstOrNull()?.message?.id
        isAtNewest = false
        // Near the middle.
        if (reducedMotion) {
            state.scrollToItem(index + underRows, -state.layoutInfo.viewportSize.height / 2)
        } else {
            state.animateScrollToItem(index + underRows, -state.layoutInfo.viewportSize.height / 2)
        }
        flashed = message
        jumpTo = null
    }
    LaunchedEffect(flashed) {
        if (flashed == null) return@LaunchedEffect
        delay(FLASH_MILLIS)
        flashed = null
    }
    val senders = remember(rows, chat.isGroup) { if (chat.isGroup) rows.mapNotNull { it.message.sender?.picture?.id }.distinct() else emptyList() }
    LaunchedEffect(senders) { if (senders.isNotEmpty()) app.chats.pictures.want(senders) }

    fun hide(message: ChatMessage, isHidden: Boolean) {
        app.store.scope.launch {
            val why = app.chats.hide(model, message, isHidden) ?: return@launch
            app.toasts.post(Toast(if (isHidden) "Not hidden" else "Still hidden", detail = why, tone = Toast.Tone.Problem))
        }
    }

    fun jump(message: ChatMessage, to: String) {
        // Life reads around a message in one chat only: from a person's page it is that chat's own.
        val there = ChatTarget(chat = message.chat)
        if (model.holds(to)) jumpTo = to
        else if (there != activeTarget) app.pages.open(ChatPage(there, chat.name, around = to))
        else scope.launch {
            if (model.find(to)) jumpTo = to else app.toasts.say("Couldn’t open that message.")
        }
    }

    fun reactOrUnreact(message: ChatMessage, key: String) {
        val chatRef = ChatRef.parse(message.chat) ?: return
        val msgRef = MessageRef.parse(message.id) ?: return
        val outcome = reactionTap(key, message.myReactionKey(), chatRef, msgRef)
        app.store.scope.launch {
            when (outcome) {
                is ReactionTap.React -> {
                    val end = app.chats.react(chatRef, msgRef, key)
                    reactionFailureToast(end)?.let { why -> app.toasts.say(why) }
                }
                is ReactionTap.Unreact -> when (val end = app.chats.unreact(chatRef, msgRef, key)) {
                    ChatActEnd.Done -> {}
                    ChatActEnd.OutOfReach -> app.toasts.say("Couldn’t remove reaction while offline.")
                    is ChatActEnd.Unsure -> app.toasts.post(Toast("May not have worked", detail = end.reason, tone = Toast.Tone.Problem))
                    is ChatActEnd.NotDone -> app.toasts.post(Toast("Reaction not removed", detail = end.reason, tone = Toast.Tone.Problem))
                }
            }
        }
    }

    val canAct = canRunChatAct(app.chats.list.newest?.sendsFromHere, app.thread.outOfReachSince != null)
    val nowInstant = remember(now) { now }
    val today = remember(now, clock.zone) { now.atZone(clock.zone).toLocalDate() }
    val captionedId = captionedMessageId(model.messages, sends)
    SideEffect { captionedId?.let(sends::captioned) }
    // Item 0 is the foot: under what he sees are the rows before the first shown.
    val heights = remember(activeTarget) { RowHeights() }
    val isFarUp = rememberIsFarUp(state) {
        heights.note(visibleItemsInfo.map { it.key to it.size })
        visibleItemsInfo.firstOrNull()?.let { first ->
            heights.below(first.index) { index -> shown.getOrNull(index - underRows)?.message?.id } +
                viewportStartOffset + beforeContentPadding - first.offset
        } ?: 0
    }
    val isAtFootNow by remember(state) { derivedStateOf { state.isAtFoot } }

    Column(Modifier.padding(top = padding.calculateTopPadding())) {
        chatInfoNetworks(chat, model.loadedAt, app.chats.list.newest?.networks.orEmpty(), app.chats.list.loadedAt).forEach { network ->
            network.notice?.let { (title, detail) -> Box(Modifier.padding(horizontal = gutter, vertical = 6.dp)) { Notice(title, detail) } }
        }
        model.problem?.takeIf { app.thread.outOfReachSince == null }?.let { why ->
            Box(Modifier.padding(horizontal = gutter, vertical = 6.dp)) { Notice("This chat may be old", why) }
        }
        if (chat.annotations.isNotEmpty()) {
            PluginAnnotationPills(
                annotations = chat.annotations,
                symbolDrawable = ::pluginSymbolDrawable,
                modifier = Modifier.fillMaxWidth().padding(horizontal = gutter, vertical = 6.dp),
            ) { selectedAnnotation = it }
        }
        Box(Modifier.weight(1f)) {
            LazyColumn(
                Modifier.fillMaxSize().nestedScroll(dismissImeOnScroll), state, PaddingValues(bottom = padding.calculateBottomPadding() + 8.dp), reverseLayout = true,
                verticalArrangement = Arrangement.Bottom, horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                val line = Modifier.widthIn(max = READING_WIDTH).fillMaxWidth().padding(horizontal = gutter)
                if (showsFoot) {
                    item("outgoing") {
                        ChatPageSends(
                            app,
                            model,
                            openDrafts,
                            writing,
                            answerStates,
                            unsureSends,
                            onStopAsk = ::stopDraftAsk,
                            onTapAnnotation = { selectedAnnotation = it },
                            roomShare = { if (sends.keepsDraftRoom) 1f else roomClosing.value },
                            modifier = line,
                        )
                    }
                }
                if (typing.isNotEmpty()) item("typing") { TypingBubble(typing, line.padding(top = 10.dp)) }
                if (model.isLaterMissing) item("later missing") { MissingPage("Newer messages couldn’t be read.", line) { scope.launch { model.readLater(isAsked = true) } } }
                itemsIndexed(rows, key = { _, row -> row.message.id }, contentType = { _, _ -> "message" }) { index, shownRow ->
                    // The rest of its set stands right under it, in the foot.
                    val row = if (index == 0 && sends.isMoreToLand(shownRow.message)) shownRow.copy(closesRun = false) else shownRow
                    Column(if (sends.stoodIn(row.message)) line.animateItem(fadeInSpec = null) else line.animateItem()) {
                        if (!sends.holdsLine(row.message)) lineOver(row, today, clock)?.let { ChatLine(it) }
                        if (row.isFirstUnread) UnreadDivider()
                        MessageView(
                            row, chat.isGroup, if (row.message.id == captionedId || sends.keepsCaption(row.message.id)) model.delivery(row.message) else null, clock.time(row.message.at), isFlashed = flashed == row.message.id,
                            app.chats.pictures, jump = { jump(row.message, it) }, openVersions = { edited = row.message },
                            isStatusOutOfSight = row.message.id != captionedId,
                            canHide = app.thread.outOfReachSince == null, hide = { hide(row.message, it) },
                            outOfReachReason = app.thread.outOfReachReason,
                            media = app.chats.media, chatKey = chatTempKey(activeTarget), open = chat.openFor(row.message.chat),
                            openFile = { file, preview ->
                                val token = file.token ?: return@MessageView
                                val appLink = chat.openFor(row.message.chat)
                                val openLabel = appLink?.label?.takeIf { appLink.openableUrl != null }
                                val openUrl = appLink?.openableUrl
                                val photos = if (file.kind == "photo") {
                                    chatPhotoItems(rows, chat::openFor, token, preview)
                                } else emptyList()
                                val initialIndex = photos.indexOfFirst { it.token == token }.coerceAtLeast(0)
                                app.pages.open(
                                    ChatFilePage(
                                        token = token,
                                        name = file.name?.ifBlank { null } ?: wordOf(file.kind),
                                        mime = file.mime,
                                        preview = preview,
                                        openLabel = openLabel,
                                        openUrl = openUrl,
                                        items = if (photos.size > 1) photos else emptyList(),
                                        initialIndex = if (photos.size > 1) initialIndex else 0,
                                    ),
                                )
                            },
                            playback = app.store.playback,
                            loadVoiceWords = { id -> app.chats.voiceTranscripts.words(id) },
                            isUnsureUnsend = row.message.id in app.chats.unsureUnsends,
                            canSwipeReply = canAct && chat.takesFor(row.message.chat)?.reply == true,
                            formatting = chat.takesFor(row.message.chat)?.formatting.orEmpty(),
                            onFocus = { focusedMessage = it },
                            onSwipeReply = { app.chats.replyTo(activeTarget, it) },
                            onTapReaction = { reactionDetail = it },
                            onTapAnnotation = { selectedAnnotation = it },
                        )
                    }
                }
                item("top") {
                    if (model.isEarlierMissing) MissingPage("Older messages couldn’t be read.", line) { scope.launch { model.readEarlier(isAsked = true) } }
                    else if (model.hasEarlier) Box(Modifier.padding(16.dp).size(24.dp)) { if (model.isReadingEarlier) CircularProgressIndicator(color = Brand.current.muted) }
                    else if (model.isStart) rows.lastOrNull()?.let { ChatLine(chat.startLine(it.message.at, clock), line.padding(vertical = 12.dp)) }
                }
            }
            val newCount = remember(isAtNewest, model.hasLater, rows, leftAt) {
                if (isAtNewest || model.hasLater) 0 else newCount(rows.map { it.message }, leftAt)
            }
            val pill = waitingPill(
                newMessagesCount = newCount,
                reactionKey = model.reactionOutOfSight?.key,
                hasDraft = hasWaitingDraft,
                showsSends = sends.outgoing.isNotEmpty() || sends.activeDrafts.isNotEmpty(),
                isAtFoot = isAtFootNow,
                isAtNewest = isAtNewest,
                isHeadedToFoot = draftReveal.isAnimatingReveal,
                isFarUp = isFarUp,
            )
            val barRoom by animateDpAsState(
                if (isDictationBarShown(app.dictationHost.thread, app.dictationEnding, isAway = true)) DICTATION_BAR_ROOM else 0.dp,
                Motion.finiteSpec(Motion.toastSpec(), reducedMotion), label = "over the dictation bar",
            )
            var lastPill by remember { mutableStateOf<WaitingPill?>(null) }
            if (pill != null) lastPill = pill
            androidx.compose.animation.AnimatedVisibility(
                visible = pill != null,
                modifier = Modifier.align(Alignment.BottomCenter).padding(bottom = padding.calculateBottomPadding() + 12.dp + barRoom),
                enter = if (reducedMotion) fadeIn(snap()) else fadeIn(tween(180)) + scaleIn(tween(180), initialScale = 0.88f),
                exit = if (reducedMotion) fadeOut(snap()) else fadeOut(tween(140)) + scaleOut(tween(140), targetScale = 0.88f),
            ) {
                val shownPill = pill ?: lastPill ?: return@AnimatedVisibility
                val onPillClick: () -> Unit = {
                    val reactionTarget = model.reactionOutOfSight?.message
                    if (shownPill is WaitingPill.Reaction && reactionTarget != null) {
                        model.noteSeenMessages(setOf(reactionTarget))
                        jumpTo = reactionTarget
                    } else {
                        if (shownPill is WaitingPill.Draft) draftReveal = draftReveal.notePillJump()
                        isAtNewest = true
                        jumpToNewest?.cancel()
                        jumpToNewest = scope.launch {
                            try {
                                // Not read, he still gets to the foot of what is held, where Try again is.
                                if (model.hasLater) model.goToNewest()
                                state.animateScrollToItem(0)
                            } finally {
                                draftReveal = draftReveal.noteScrollIdle()
                            }
                        }
                    }
                }
                JumpPill(shownPill.label, shownPill.hint, hasArrow = shownPill !is WaitingPill.Reaction, onClick = onPillClick)
            }
        }
    }
    edited?.let { message -> Versions(app, message) { edited = null } }
    focusedMessage?.let { message ->
        val ownTakes = chat.takesFor(message.chat)
        val mine = message.myReactionKey()
        val quick = if (canAct && message.deleted == null && !message.hidden) {
            QuickReactions.of(ownTakes?.reaction, mine)
        } else null
        val acts = messageActs(
            message = message,
            takes = ownTakes,
            now = nowInstant,
            canAct = canAct,
            isUnsureUnsend = message.id in app.chats.unsureUnsends,
        )
        MessageFocusOverlay(
            time = clock.moment(message.at),
            quick = quick,
            mine = mine,
            acts = acts,
            onReact = { key -> reactOrUnreact(message, key) },
            onMoreEmoji = { emojiPickerFor = message },
            onAct = { act ->
                when (act) {
                    MessageAct.Reply -> app.chats.replyTo(activeTarget, message)
                    is MessageAct.Unsend -> confirmUnsend = message to act.windowSeconds
                    MessageAct.CopyWords -> message.copyableText()?.let {
                        copyWordsToClipboard(context, it)
                        app.toasts.say("Copied")
                    }
                    MessageAct.CopyPhoto -> message.copyablePhoto()?.let { photo ->
                        app.store.scope.launch {
                            val ok = copyPhotoToClipboard(context, app.chats.media, photo)
                            app.toasts.say(if (ok) "Photo copied" else "Couldn’t copy that photo.")
                        }
                    }
                    is MessageAct.Hide -> hide(message, act.toHidden)
                    MessageAct.Edit -> app.chats.edit(activeTarget, message)
                    MessageAct.Forward -> {
                        forwarding = message
                        forwardingId = message.id
                        forwardingInto = null
                    }
                }
            },
            onDismiss = { focusedMessage = null },
        )
    }
    confirmUnsend?.let { (message, windowSeconds) ->
        UnsendConfirmDialog(
            windowSeconds = windowSeconds,
            onDismiss = { confirmUnsend = null },
            onConfirm = {
                confirmUnsend = null
                val chatRef = ChatRef.parse(message.chat) ?: return@UnsendConfirmDialog
                val msgRef = MessageRef.parse(message.id) ?: return@UnsendConfirmDialog
                app.store.scope.launch {
                    when (val end = app.chats.unsend(chatRef, msgRef)) {
                        ChatActEnd.Done -> {}
                        ChatActEnd.OutOfReach -> app.toasts.say("Unsend needs your computer.")
                        is ChatActEnd.Unsure -> app.toasts.post(Toast("May have been unsent", detail = end.reason, tone = Toast.Tone.Problem))
                        is ChatActEnd.NotDone -> app.toasts.post(Toast("Message not unsent", detail = end.reason, tone = Toast.Tone.Problem))
                    }
                }
            },
        )
    }
    reactionDetail?.let { reaction -> ReactionWhoSheet(reaction) { reactionDetail = null } }
    emojiPickerFor?.let { message ->
        EmojiPickDialog(
            onPick = { key -> reactOrUnreact(message, key) },
            onDismiss = { emojiPickerFor = null },
        )
    }
    forwarding?.let { message ->
        ForwardSheet(
            app.chats, message, into = forwardingInto?.let { ChatRef.parse(it) },
            isOutOfReach = app.thread.outOfReachSince != null,
            heldSendTo = { app.heldSendNow(it) },
            onRecover = app::openRecovery,
            onPick = { forwardingInto = it?.description },
        ) {
            forwarding = null
            forwardingId = null
            forwardingInto = null
        }
    }
    selectedAnnotation?.let { annotation ->
        PluginAnnotationSheet(
            annotation = annotation,
            isOutOfReach = app.thread.outOfReachSince != null,
            onProposeAction = { action ->
                runCatching {
                    val api = app.store.api() ?: throw LifeError.Refused("Computer not connected")
                    val res = api.proposePluginAction(annotation.pluginId, action.action, action.params)
                    app.refresh()
                    res.id
                }
            },
            onDismiss = { selectedAnnotation = null },
        )
    }
}

/** User-facing toast copy when a reaction send fails, is uncertain, or cannot leave; null when confirmed sent. */
internal fun reactionFailureToast(end: ChatAnswerEnd): String? = when (end) {
    ChatAnswerEnd.OutOfReach -> "Reaction needs your computer."
    is ChatAnswerEnd.NotAsked -> end.reason
    is ChatAnswerEnd.Answered -> end.whyNotSent
}

/**
 * Visible photo attachments across the loaded chat window in chronological order (`#5409`).
 * Excludes hidden/deleted messages and missing files, deduplicating by token.
 */
internal fun chatPhotoItems(
    rowsNewestFirst: List<MessageRow>,
    openFor: (String) -> ChatOpen?,
    tappedToken: String,
    tappedPreview: ImageBitmap?,
): List<ChatFileItem> {
    val seen = mutableSetOf<String>()
    val items = mutableListOf<ChatFileItem>()
    for (row in rowsNewestFirst.asReversed()) {
        val message = row.message
        if (message.hidden || message.deleted != null) continue
        val appLink = openFor(message.chat)
        val openLabel = appLink?.label?.takeIf { appLink.openableUrl != null }
        val openUrl = appLink?.openableUrl
        for (file in message.files) {
            val token = file.token ?: continue
            if (file.kind != "photo" || !file.present || !seen.add(token)) continue
            items += ChatFileItem(
                token = token,
                name = file.name?.ifBlank { null } ?: wordOf(file.kind),
                mime = file.mime,
                preview = if (token == tappedToken) tappedPreview else null,
                openLabel = openLabel,
                openUrl = openUrl,
            )
        }
    }
    return items
}

@Composable
private fun MissingPage(words: String, modifier: Modifier, tryAgain: () -> Unit) = Column(modifier.padding(vertical = 12.dp), Arrangement.spacedBy(12.dp)) {
    QuietNote(words)
    Pill("Try again", primary = false, onClick = tryAgain)
}

private val LazyListState.isAtFoot get() = firstVisibleItemIndex == 0 && firstVisibleItemScrollOffset < 48

private const val ROWS_AHEAD = 10
private const val FLASH_MILLIS = 1_500L

/** Before the chat was read: the one message known of it, and why it does not open. */
@Composable
private fun NothingRead(app: App, model: ChatPageModel, row: ChatRow?, refresh: () -> Unit, modifier: Modifier) {
    val problem = model.problem
    Column(modifier.fillMaxSize().padding(bottom = 12.dp), Arrangement.spacedBy(12.dp, Alignment.Bottom)) {
        when {
            app.thread.outOfReachSince != null -> {
                if (row != null) {
                    val message = ChatMessage("", row.ref ?: "chat:${row.source}|", row.last.at, row.last.fromMe, text = row.last.preview)
                    MessageView(
                        MessageRow(message, newDay = null, opensRun = true, closesRun = true, newNetwork = null, isFirstUnread = false),
                        isGroup = false, delivery = null, hisClock().time(row.last.at), isFlashed = false, app.chats.pictures, jump = {}, openVersions = {}, canHide = false, hide = null,
                    )
                }
                BasicText(
                    (app.thread.outOfReachReason ?: OutOfReachReason.NotAnswering).chatLoadLine,
                    Modifier.fillMaxWidth(),
                    style = small(Brand.current.muted).copy(textAlign = TextAlign.Center),
                )
            }
            problem != null -> {
                QuietNote(problem)
                Pill("Try again", primary = false, onClick = refresh)
            }
            model.chat != null -> QuietNote("No messages here yet")
            else -> QuietNote("Reading this chat…")
        }
    }
}

/** Every text a message had, oldest first. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun Versions(app: App, message: ChatMessage, close: () -> Unit) {
    val brand = Brand.current
    val clock = hisClock()
    var tries by remember { mutableIntStateOf(0) }
    val read by produceState<Result<List<MessageVersion>>?>(null, message.id, tries) {
        value = null
        value = try {
            Result.success((app.store.api() ?: throw LifeError.NotPaired).readMessageVersions(message.id))
        } catch (e: LifeError) {
            Result.failure(e)
        }
    }
    ModalBottomSheet(close, containerColor = brand.page) {
        Column(
            Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(start = 20.dp, end = 20.dp, bottom = 24.dp),
            Arrangement.spacedBy(16.dp),
        ) {
            BasicText("Edited", style = heading(brand.ink))
            val versions = read?.getOrNull()
            when {
                read == null -> QuietNote("Reading…")
                versions == null -> {
                    QuietNote((read?.exceptionOrNull() as? LifeError)?.reason.orEmpty())
                    Pill("Try again", primary = false) { tries++ }
                }
                else -> versions.forEachIndexed { index, version ->
                    val isNow = index == versions.lastIndex
                    Column(Modifier.semantics(mergeDescendants = true) {}, Arrangement.spacedBy(2.dp)) {
                        BasicText(if (isNow) "Now" else "Version ${index + 1}", style = small(if (isNow) brand.ink else brand.muted))
                        SelectionContainer { BasicText(version.text, style = body(if (isNow) brand.ink else brand.muted)) }
                        BasicText(clock.moment(version.at), style = small(brand.muted))
                    }
                }
            }
        }
    }
}
