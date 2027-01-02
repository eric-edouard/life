package com.ericedouard.life.messaging

import android.content.ClipData
import android.content.ClipboardManager
import androidx.compose.animation.animateContentSize
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Text
import androidx.compose.material3.minimumInteractiveComponentSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.ericedouard.life.App
import com.ericedouard.life.R
import com.ericedouard.life.answers.ActionState
import com.ericedouard.life.answers.ChatAnswerEnd
import com.ericedouard.life.answers.DraftEdit
import com.ericedouard.life.answers.NetworkName
import com.ericedouard.life.answers.RequestThreadItem
import com.ericedouard.life.answers.canRevise
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.dictation.ComposerOwner
import com.ericedouard.life.dictation.Dictation
import com.ericedouard.life.dictation.DictationMicKey
import com.ericedouard.life.dictation.DictationStatusBar
import com.ericedouard.life.dictation.LiveWords
import com.ericedouard.life.dictation.applyLandedText
import com.ericedouard.life.dictation.liveWords
import com.ericedouard.life.files.AttachKey
import com.ericedouard.life.files.AttachmentTray
import com.ericedouard.life.files.ThreadFile
import com.ericedouard.life.settings.isOn
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.LandingTextField
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.QuietChip
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.chatColours
import com.ericedouard.life.ui.isLargeText
import com.ericedouard.life.ui.isReducedMotion
import com.ericedouard.life.ui.rememberLandedWords
import com.ericedouard.life.ui.small
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch

/**
 * A chat page's composer (`ChatComposer.swift` for M4: typed messages, per-chat memory, network locking, typing
 * indicator, refusal/moved/pair-again banners, and long-press network picker that never sends).
 *
 * A draft's pencil and sparkle put [DraftEditorField] in its place: what he writes there goes to the draft's card alone,
 * never to the person, and his own words wait in their slot meanwhile.
 */
@OptIn(ExperimentalFoundationApi::class)
@Composable
internal fun ChatComposer(
    app: App, model: ChatPageModel, row: ChatRow?,
    /** The draft whose own page this is under, open or closed; null on the chat's page. There the chat's messages are not
     * in front of him: it reads the draft from its card, and his Send opens the chat. */
    ask: RequestThreadItem? = null,
) {
    val activeTarget = model.effectiveTarget
    val pageTarget = activeTarget.toPageTarget() ?: return
    val brand = Brand.current
    val sends = remember(activeTarget) { app.chats.sends(activeTarget) }
    val chat = model.chat
    val list = app.chats.list.newest
    val sendsFromHere = list?.sendsFromHere
    val isLifeOutOfReach = app.thread.outOfReachSince != null
    val gone by app.discards.gone.collectAsState()
    val openDrafts = remember(model.drafts, gone, sends.replaced) { DraftReply.openDrafts(model.drafts, gone, sends.replaced) }
    val newestMsg = model.messages.lastOrNull()
    val replyEntry = DraftReply.findEntry(app.thread.entries, sends.draftAskID, pageTarget, newestMsg, sends.endedAsks)
    val isDrafting = DraftReply.isDrafting(replyEntry)
    val replyChat = DraftReply.chat(pageTarget, newestMsg, model.hasLater, openDrafts, sends.outgoing.isNotEmpty())
    val replyFailure = DraftReply.failure(replyEntry)

    // The drafts he can change here, as the page in front of him shows them.
    val liveDrafts = if (ask == null) model.drafts.map { it.requestForOwner } else listOfNotNull(ask.ref.takeIf { ask.takesHandEdit })
    val edits = app.draftEdits
    val handEdit = edits.activeEdit()?.takeIf { it.ref in liveDrafts }
    val changingRef = edits.changingRef?.takeIf { it in liveDrafts }
    val isEditingDraft = handEdit != null || changingRef != null
    val seenDrafts = remember(pageTarget) { mutableSetOf<String>() }
    // A draft he changes here went: the edit ends, and its words are his to copy, never his own message.
    LaunchedEffect(pageTarget, liveDrafts, edits.activeEdit()?.ref, edits.changingRef, model.chat != null) {
        if (ask == null && model.chat == null) return@LaunchedEffect
        for (ref in seenDrafts - liveDrafts.toSet()) {
            val words = edits.takeGone(ref) ?: continue
            if (ref !in app.discards.gone.value) app.chats.composers.stranded[pageTarget] = words
        }
        seenDrafts += liveDrafts
    }
    DisposableEffect(pageTarget) {
        onDispose {
            if (edits.activeEdit()?.ref in seenDrafts) edits.cancel()
            if (edits.changingRef in seenDrafts) edits.closeChange()
        }
    }

    // Recompose whenever `ComposerStore` mutates (typing, picker, reply/edit from thread, or give-back).
    val revision = app.chats.composers.revision
    val slot = remember(pageTarget, revision) { app.chats.composers[pageTarget] }
    val netState = remember(pageTarget, revision) { app.chats.composers.network(pageTarget) }
    fun writeSlot(next: ComposerStore.Slot<com.ericedouard.life.files.ThreadFile>) {
        app.chats.composers[pageTarget] = next
    }
    fun writeNet(next: ComposerNetworkState) {
        app.chats.composers.setNetwork(pageTarget, next)
    }

    val into = netState.resolveInto(pageTarget, slot, chat, model.messages, row)
    LaunchedEffect(pageTarget, into) {
        if (into == null) app.chats.composers.destinations.remove(pageTarget) else app.chats.composers.destinations[pageTarget] = into
    }
    /** The newest message he has in front of him: on a draft's own page, the last its card shows. */
    fun newestSeen(of: ChatRef): MessageRef? =
        ask?.card?.draft?.recent?.lastOrNull()?.id?.let { MessageRef(of.source, it) } ?: ChatComposerRules.newestIn(of, model.messages, chat)
    // On a draft's own page nothing goes before the chat and his languages are read: they say whether it is translated.
    val isRead = ask == null || (chat != null && list != null)
    val choices = netState.choices(slot, chat, row, into)
    var menuOpen by remember(pageTarget) { mutableStateOf(false) }
    var sendsAsTyped by remember(pageTarget) { mutableStateOf(false) }
    var review by remember(pageTarget) { mutableStateOf<TranslationReview?>(null) }
    var translationJob by remember(pageTarget) { mutableStateOf<Job?>(null) }
    var isImprovingWording by remember(pageTarget) { mutableStateOf(false) }

    val ownerLanguages = list?.ownerLanguages
    val chatLanguage = ChatLanguage.of(chat)
    val isTranslatedChat = ChatLanguage.isTranslated(chatLanguage, ownerLanguages)

    val fileSubject = remember(pageTarget) { ChatFiles.subjectFor(pageTarget) }
    val trayAttachments = app.tray.of(fileSubject)
    val isComposerEmpty = slot.isEmpty && trayAttachments.isEmpty()
    val chatOwner = remember(fileSubject) { ComposerOwner.Chat(fileSubject) }
    val dictation = app.dictationHost.dictation
    val dictationState by dictation.state.collectAsState()
    val activeOwner by app.dictationHost.ownerFlow.collectAsState()
    val isThisChatDictating = activeOwner == chatOwner
    val isDictatingHere = isThisChatDictating &&
        (dictationState.phase == Dictation.Phase.Starting || dictationState.phase == Dictation.Phase.Listening)
    val isWritingHere = isThisChatDictating && dictationState.phase == Dictation.Phase.Writing

    LaunchedEffect(chatOwner) {
        app.dictationHost.focus(chatOwner, recoveryTarget = fileSubject, destination = fileSubject)
    }
    DisposableEffect(chatOwner) {
        app.dictationHost.mount(chatOwner)
        onDispose { app.dictationHost.unmount(chatOwner) }
    }

    // Lock `begunIn` when writing or attaching starts; release only when both text slot and tray are empty.
    // What he says holds its chat from the start, as what he types does.
    val isFree = isComposerEmpty && !isDictatingHere && !isWritingHere
    LaunchedEffect(isFree) {
        val synced = app.chats.composers.network(pageTarget).syncedWithSlot(isFree, into)
        if (synced != app.chats.composers.network(pageTarget)) writeNet(synced)
    }

    // Typing indicator: strictly gated on pairing + owner switch + chat switch, stopping previous chat before switching.
    val typingTracker = remember(pageTarget) {
        TypingTargetTracker { targetChat, isOn ->
            app.store.scope.launch { app.chats.setTyping(targetChat, isOn) }
        }
    }
    val typing = remember(pageTarget) {
        ComposerTyping(scope = app.store.scope) { isOn -> typingTracker.send(isOn) }
    }
    val typingAllowed = isTypingAllowed(chat, into, sendsFromHere)
    LaunchedEffect(typingAllowed, into) {
        typingTracker.sync(into, typingAllowed, typing::stop)
        typing.isAllowed = typingAllowed
    }

    // Give-back handler: preserves each returned send's original destination network (never merges across networks).
    LaunchedEffect(sends, pageTarget, fileSubject) {
        sends.giveBack = { returned ->
            giveBackReturnedSends(
                app.chats.composers,
                pageTarget,
                returned,
                hasTrayFiles = app.tray.of(fileSubject).isNotEmpty(),
            ) { it }
            typing.load(app.chats.composers[pageTarget].text)
        }
    }

    val effectiveNetworks = app.chats.networksForReach(activeTarget, into?.source).orEmpty()
    val canSend = isRead && into != null && MessagingReach.canSend(isLifeOutOfReach, sendsFromHere, effectiveNetworks, into.source)
    val disabledReason = sendDisabledReason(isLifeOutOfReach, sendsFromHere, effectiveNetworks, into?.source)
    // A draft held by the same network offers its way out on its own row, here or on its card.
    val held = app.heldSendNow(into?.source, effectiveNetworks)
        ?.takeIf { ask == null && model.drafts.none { it.draft?.channel == into?.source } }
    val canAttach = ChatFiles.canAttach(chat, into)
    val readyFiles = ChatFiles.readyFiles(trayAttachments.map { it.sent }, slot.attachments)
    for (attachment in trayAttachments) key(attachment.id) {
        LaunchedEffect(attachment.id) {
            app.chats.media.keepPicture(attachment.type, attachment.bytes) { snapshotFlow { attachment.sent }.filterNotNull().first() }
        }
    }
    val hasFiles = trayAttachments.isNotEmpty() || slot.attachments.isNotEmpty()
    val composedCard = remember(slot, into, model.messages, chat, readyFiles) {
        if (into == null || readyFiles == null) null
        else slot.ownerComposedMessage(into, isTranslated = false, files = readyFiles, newest = newestSeen(into))
    }
    val isSendReady = canSend && composedCard != null

    // Never hold queued sends once reach is gone.
    LaunchedEffect(canSend) {
        if (!canSend && isRead) sends.stopHolding()
    }

    // Stop typing and release held sends on backgrounding or leaving the page.
    val lifecycle = LocalLifecycleOwner.current
    DisposableEffect(lifecycle, typing, sends) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_STOP) {
                typing.stop()
                sends.stopHolding()
            }
        }
        lifecycle.lifecycle.addObserver(observer)
        onDispose {
            lifecycle.lifecycle.removeObserver(observer)
            typing.stop()
            // Held sends are the chat page's to give back: it is where they show.
            if (ask == null) sends.stopHolding()
        }
    }
    // A Send he spoke for stops here: his own words land behind the editor, and wait for his Send.
    LaunchedEffect(isEditingDraft) {
        if (isEditingDraft) {
            typing.stop()
            dictation.disarmSend()
        }
    }

    /** After his Send on a draft's own page: where it goes, fails or waits for Try again. */
    fun showWhereItGoes() {
        if (ask != null) app.pages.open(ChatPage(activeTarget, chat?.name))
    }

    /** What Life should change goes to the draft's card. Not taken, his words are back there; the draft gone, his to copy. */
    fun changeDraft(ref: String, cardVersion: String, words: String, isQuick: Boolean) {
        edits.closeChange(asked = !isQuick)
        app.store.scope.launch {
            val end = sends.reviseDraft(ref, words, cardVersion)
            if (isQuick || end is ChatAnswerEnd.Answered && end.state !is ActionState.Failed) return@launch
            val isThere = if (ask == null) model.drafts.any { it.requestForOwner == ref } else app.thread.page?.card(ref)?.isAnswerable == true
            when {
                !isThere -> app.chats.composers.stranded[pageTarget] = words
                edits.changingRef == null && edits.activeEdit() == null -> edits.beginChange(ref, words)
                else -> edits.setChangeWords(ref, words)
            }
        }
    }

    fun startTranslation() {
        val targetChat = into ?: return
        val lang = chatLanguage ?: return
        translationJob?.cancel()
        review = review?.copy(failure = null)
        translationJob = app.store.scope.launch {
            val error = translateComposerBubbles(
                readBubbles = { app.chats.composers[pageTarget].bubbles },
                writeBubble = { idx, updated ->
                    val live = app.chats.composers[pageTarget]
                    if (idx in live.bubbles.indices) {
                        app.chats.composers[pageTarget] = live.copy(bubbles = live.bubbles.toMutableList().apply { set(idx, updated) })
                    }
                    review = review?.let { r ->
                        val liveBubbles = app.chats.composers[pageTarget].bubbles
                        if (r.indices.all { it in liveBubbles.indices }) r.copy(bubbles = r.indices.map { liveBubbles[it] }) else r
                    }
                },
                readPairingId = { app.store.api()?.pairingId },
                translate = { words ->
                    val api = app.store.api() ?: throw LifeError.NotPaired
                    api.adaptMessageToChatLanguage(targetChat.description, lang, words)
                },
            )
            if (error != null) review = review?.copy(failure = error)
        }
    }

    fun sendSlot(targetSlot: ComposerStore.Slot<ThreadFile>) {
        val targetChat = into?.takeIf { isRead } ?: return
        val liveTray = app.tray.of(fileSubject)
        val liveReadyFiles = ChatFiles.readyFiles(liveTray.map { it.sent }, targetSlot.attachments) ?: return
        val liveCard = targetSlot.ownerComposedMessage(
            targetChat,
            isTranslated = false,
            files = liveReadyFiles,
            newest = newestSeen(targetChat),
        )
        val liveNetworks = app.chats.networksForReach(activeTarget, targetChat.source).orEmpty()
        val liveCanSend = MessagingReach.canSend(
            app.thread.outOfReachSince != null,
            app.chats.list.newest?.sendsFromHere,
            liveNetworks,
            targetChat.source,
        )
        if (!liveCanSend || liveCard == null) return
        val liveEditUnchanged = targetSlot.target is ComposerTarget.EditMessage &&
            targetSlot.text == model.messages.firstOrNull { it.id == (targetSlot.target as ComposerTarget.EditMessage).message.description }?.text
        val liveToTranslate = if (liveEditUnchanged) emptyList() else bubbleIndicesToTranslate(targetSlot.bubbles, chatLanguage, isTranslatedChat, sendsAsTyped)
        if (liveToTranslate.isNotEmpty()) {
            val lang = chatLanguage ?: return
            val hisName = ChatLanguage.displayName(ownerLanguages?.firstOrNull())
            val theirName = ChatLanguage.displayName(lang)
            review = TranslationReview(
                his = hisName,
                theirs = theirName,
                channel = targetChat.source,
                indices = liveToTranslate,
                bubbles = liveToTranslate.map { targetSlot.bubbles[it] },
                count = targetSlot.bubbles.size,
            )
            startTranslation()
            return
        }
        val card = tryConsumeSendSlot(
            store = app.chats.composers,
            pageTarget = pageTarget,
            capturedSlot = targetSlot,
            card = liveCard,
            capturedTrayIds = liveTray.map { it.id },
            readLiveTrayIds = { app.tray.of(fileSubject).map { it.id } },
            consumeTray = { app.tray.asked(fileSubject, keepsCopy = false) },
        ) ?: return
        typing.stop()
        app.chats.composers.setNetwork(pageTarget, app.chats.composers.network(pageTarget).afterSend(targetChat, app.chats.composers[pageTarget].isEmpty && app.tray.of(fileSubject).isEmpty()))
        // At once: the drafts leave in the frame his bubble comes.
        val over = DraftReply.replacedBy(card, openDrafts, ask)
        app.store.scope.launch(start = CoroutineStart.UNDISPATCHED) { sends.send(card, over = over) }
        showWhereItGoes()
    }

    fun sendOnce() = sendSlot(slot)

    fun sendStake() = app.chats.composers[pageTarget].sendStake(into, app.tray.of(fileSubject).map { it.id.toString() })
    /** What he pressed Send on, talking. */
    var stakeAtSend by remember(pageTarget) { mutableStateOf<List<Any?>?>(null) }

    val landedWords = rememberLandedWords(slot.text)
    val fadesWords = !isReducedMotion
    val isEditorOpen by rememberUpdatedState(isEditingDraft)
    LaunchedEffect(dictationState.landed?.id) {
        val landed = dictationState.landed ?: return@LaunchedEffect
        if (app.dictationHost.owner != chatOwner) return@LaunchedEffect
        var appliedSlot: ComposerStore.Slot<ThreadFile>? = null
        applyLandedText(
            dictation = dictation,
            landed = landed,
            expectedTarget = fileSubject,
            currentText = app.chats.composers[pageTarget].text,
            onApply = { words ->
                val latestSlot = app.chats.composers[pageTarget]
                val next = ChatComposerRules.onTextChanged(latestSlot, words, into, model.messages, chat)
                applyComposerInput(app.chats.composers, pageTarget, next, into, hasTrayFiles = app.tray.of(fileSubject).isNotEmpty())
                appliedSlot = next
                sends.clearRefusal()
                typingTracker.sync(into, typingAllowed, typing::stop)
                typing.isAllowed = typingAllowed
                typing.changed(words)
            },
            onInserted = { range, text -> landedWords.land(range, text, fadesWords && dictation.state.value.heardSoFar == null) },
            isStillMeant = { stakeAtSend == sendStake() },
            onAutoSend = { if (!isEditorOpen) sendSlot(appliedSlot ?: app.chats.composers[pageTarget]) },
        )
    }

    fun confirmReview() {
        val shown = review ?: return
        val targetChat = into ?: return
        val liveTray = app.tray.of(fileSubject)
        val liveReadyFiles = ChatFiles.readyFiles(liveTray.map { it.sent }, app.chats.composers[pageTarget].attachments)
            ?: return
        val latestList = app.chats.list.newest
        val card = consumeReviewedTranslatedSend(
            store = app.chats.composers,
            pageTarget = pageTarget,
            review = shown,
            sendsAsTyped = sendsAsTyped,
            targetChat = targetChat,
            isLifeOutOfReach = app.thread.outOfReachSince != null,
            sendsFromHere = latestList?.sendsFromHere,
            networks = app.chats.networksForReach(activeTarget, targetChat.source).orEmpty(),
            newest = newestSeen(targetChat),
            files = liveReadyFiles,
            capturedTrayIds = liveTray.map { it.id },
            readLiveTrayIds = { app.tray.of(fileSubject).map { it.id } },
            consumeTray = { app.tray.asked(fileSubject, keepsCopy = false) },
        )
        translationJob?.cancel()
        review = null
        if (card == null) return
        typing.stop()
        app.chats.composers.setNetwork(pageTarget, app.chats.composers.network(pageTarget).afterSend(targetChat, app.chats.composers[pageTarget].isEmpty && app.tray.of(fileSubject).isEmpty()))
        // At once: the drafts leave in the frame his bubble comes.
        val over = DraftReply.replacedBy(card, openDrafts, ask)
        app.store.scope.launch(start = CoroutineStart.UNDISPATCHED) { sends.send(card, over = over) }
        showWhereItGoes()
    }

    fun improveWording() {
        val targetChat = into ?: return
        val lang = chatLanguage ?: ownerLanguages?.firstOrNull() ?: return
        val askedWords = slot.text
        if (askedWords.isBlank() || isImprovingWording || isLifeOutOfReach) return
        val expectedPairing = app.store.api()?.pairingId ?: return
        isImprovingWording = true
        app.store.scope.launch {
            try {
                val api = app.store.api() ?: return@launch
                val result = api.adaptMessageToChatLanguage(targetChat.description, lang, askedWords)
                val live = app.chats.composers[pageTarget]
                val applied = applyBetterWording(
                    askedWords = askedWords,
                    expectedPairing = expectedPairing,
                    currentPairing = app.store.api()?.pairingId,
                    currentWords = live.text,
                    result = result,
                ) { updated ->
                    val nextBubbles = if (live.bubbles.isEmpty()) listOf(updated) else live.bubbles.dropLast(1) + updated
                    app.chats.composers[pageTarget] = live.copy(bubbles = nextBubbles)
                }
                if (applied) sends.clearRefusal()
            } catch (_: LifeError) {
                app.toasts.say("Couldn’t reword that right now.")
            } finally {
                isImprovingWording = false
            }
        }
    }

    val firstName = chat?.name?.substringBefore(' ').orEmpty().ifEmpty { null }
    val prompt = composerPrompt(
        chat?.name ?: row?.name ?: ask?.card?.draft?.to, isGroup = chat?.isGroup ?: row?.isGroup ?: (ask?.card?.draft?.people != null), isLargeText,
    )
    val context = LocalContext.current
    val sizeMod = if (isReducedMotion) Modifier else Modifier.animateContentSize()
    Column(
        Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp).then(sizeMod),
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        // Notices over the field: pair again, humanized refusal, or draft-ask failure.
        when {
            sendsFromHere == false -> ComposerNoticeBanner(
                title = PAIR_AGAIN_TO_SEND,
                subtitle = null,
                isWarning = true,
                onDismiss = null,
                action = "Pair again" to { app.openRecovery(SendRecovery.Pair) },
            )
            app.chats.composers.stranded[pageTarget] != null -> {
                val stranded = app.chats.composers.stranded[pageTarget].orEmpty()
                ComposerNoticeBanner(
                    title = if (liveDrafts.isEmpty()) "This draft is gone" else "This draft changed",
                    subtitle = "Your edit wasn’t sent.",
                    isWarning = false,
                    action = "Copy" to {
                        context.getSystemService(ClipboardManager::class.java)?.setPrimaryClip(ClipData.newPlainText("Draft", stranded))
                        app.chats.composers.stranded.remove(pageTarget)
                    },
                    onDismiss = { app.chats.composers.stranded.remove(pageTarget) },
                )
            }
            sends.refusal != null -> {
                val copy = ChatSends.humanizeRefusal(sends.refusal.orEmpty(), firstName)
                ComposerNoticeBanner(
                    title = copy.title,
                    subtitle = copy.subtitle,
                    isWarning = true,
                    onDismiss = sends::clearRefusal,
                )
            }
            replyFailure != null -> {
                val copy = ChatSends.humanizeRefusal(replyFailure, null)
                ComposerNoticeBanner(
                    title = copy.title,
                    subtitle = copy.subtitle,
                    isWarning = true,
                    onDismiss = { sends.endAsk() },
                )
            }
            disabledReason != null && (!slot.isEmpty || hasFiles) ->
                if (held != null) HeldSendLine(held, onRecover = app::openRecovery) else BasicText(disabledReason, style = small(brand.muted))
        }

        if (isEditingDraft) {
            DraftEditor(
                app, ask, model, handEdit, changingRef, isLifeOutOfReach,
                onChange = ::changeDraft,
                onSaved = { if (ask == null) app.store.scope.launch { model.refresh() } },
            )
            return@Column
        }

        // Attached files uploading via FileTray (photos, camera, files) and already-uploaded files returned on failure.
        AttachmentTray(app.tray, fileSubject)
        if (slot.attachments.isNotEmpty()) {
            ReturnedFilesRow(slot.attachments) { file ->
                writeSlot(ChatFiles.removeReturnedFile(slot, file))
            }
        }

        // Reply / edit target bar with cancel.
        when (val target = slot.target) {
            is ComposerTarget.Reply -> {
                val quoted = model.messages.firstOrNull { it.id == target.message.description }
                val who = when {
                    quoted == null -> ""
                    quoted.fromMe -> "You"
                    else -> quoted.sender?.name ?: chat?.name.orEmpty()
                }
                TargetBar(
                    label = if (who.isEmpty()) "Replying" else "Replying to $who",
                    preview = quoted?.text.orEmpty(),
                ) { writeSlot(slot.copy(target = null)) }
            }
            is ComposerTarget.EditMessage -> {
                val original = model.messages.firstOrNull { it.id == target.message.description }?.text.orEmpty()
                TargetBar(
                    label = "Editing message",
                    preview = original,
                ) { writeSlot(slot.clear()) }
            }
            null -> {}
        }

        // Given-back bubble rows above the field (when a multi-bubble send returned).
        if (slot.rows.isNotEmpty()) {
            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                slot.rows.forEach { line ->
                    Box(
                        Modifier.fillMaxWidth().background(brand.card, RoundedCornerShape(14.dp))
                            .padding(horizontal = 12.dp, vertical = 8.dp),
                    ) {
                        BasicText(line, style = body(brand.ink), maxLines = 2, overflow = TextOverflow.Ellipsis)
                    }
                }
            }
        }

        // Translation toggle + "Better wording" chip (A248 / A249, computer translates only).
        if ((isTranslatedChat || (slot.text.isNotBlank() && chatLanguage != null && !isLifeOutOfReach)) && !isLifeOutOfReach) {
            Row(
                Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                if (isTranslatedChat) {
                    val label = if (sendsAsTyped) "Send as typed" else "Translate to ${ChatLanguage.displayName(chatLanguage)}"
                    BasicText(
                        label,
                        Modifier
                            .clip(RoundedCornerShape(50))
                            .background(if (sendsAsTyped) brand.card else brand.tint)
                            .clickable { sendsAsTyped = !sendsAsTyped }
                            .padding(horizontal = 10.dp, vertical = 5.dp),
                        style = small(brand.ink),
                    )
                }
                if (slot.text.isNotBlank() && chatLanguage != null) {
                    BasicText(
                        if (isImprovingWording) "Rewording…" else "Better wording",
                        Modifier
                            .clip(RoundedCornerShape(50))
                            .background(brand.card)
                            .clickable(enabled = !isImprovingWording) { improveWording() }
                            .padding(horizontal = 10.dp, vertical = 5.dp),
                        style = small(if (isImprovingWording) brand.muted else brand.ink),
                    )
                }
            }
        }

        // Input row + attach (+) + mic + Send button wearing its network badge (long-press opens picker, never sends).
        if (isThisChatDictating) {
            DictationStatusBar(dictation)
        }
        Row(
            Modifier.fillMaxWidth().background(brand.card, RoundedCornerShape(24.dp))
                .padding(start = if (canAttach) 4.dp else 16.dp, end = 6.dp, top = 6.dp, bottom = 6.dp),
            verticalAlignment = Alignment.Bottom,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            if (canAttach) AttachKey(
                subject = fileSubject,
                canCaptureScreen = app.store.settingsModel.view?.setting("phone.composerScreenCapture")?.value?.isOn == true,
                onAttach = app::attach,
                onToast = app.toasts::say,
            )
            Box(Modifier.weight(1f).padding(vertical = 8.dp)) {
                val live = if (isThisChatDictating) dictationState.liveWords else null
                if (slot.text.isEmpty() && live == null) {
                    BasicText(prompt, style = body(brand.muted))
                }
                key(pageTarget) {
                    LandingTextField(
                        slot.text,
                        onTextChange = { words ->
                            val next = ChatComposerRules.onTextChanged(slot, words, into, model.messages, chat)
                            applyComposerInput(app.chats.composers, pageTarget, next, into, hasTrayFiles = trayAttachments.isNotEmpty())
                            sends.clearRefusal()
                            typingTracker.sync(into, typingAllowed, typing::stop)
                            typing.isAllowed = typingAllowed
                            typing.changed(words)
                        },
                        landedWords,
                        modifier = Modifier.alpha(if (live == null) 1f else 0f),
                        maxLines = 5,
                        keyboardOptions = KeyboardOptions(imeAction = ImeAction.Send),
                        keyboardActions = KeyboardActions(onSend = { sendOnce() }),
                    )
                }
                if (live != null) LiveWords(slot.text, live, maxLines = 5)
            }
            if (isThisChatDictating) {
                DictationMicKey(dictation)
            }

            val showSparkle = ask == null && isComposerEmpty && DraftReply.waitingDrafts(openDrafts).isEmpty() && !isDictatingHere
            if (showSparkle) {
                val canDraft = replyChat != null && !isDrafting && !isLifeOutOfReach
                Box(
                    Modifier
                        .clip(CircleShape)
                        .background(if (canDraft) brand.ink else brand.tint)
                        .combinedClickable(
                            enabled = canDraft,
                            onClick = {
                                val targetChat = replyChat ?: return@combinedClickable
                                model.drafts.forEach { app.discards.end(it.requestForOwner) }
                                val entryId = app.thread.ask(DraftReplyAsk.WORDS, from = DraftReplyAsk.screen(targetChat))
                                sends.asked(entryId)
                            },
                        )
                        .padding(10.dp)
                        .alpha(if (canDraft) 1f else 0.45f)
                        .semantics { contentDescription = DraftReplyAsk.WORDS },
                    contentAlignment = Alignment.Center,
                ) {
                    Icon(
                        painterResource(R.drawable.ic_sparkle),
                        contentDescription = null,
                        modifier = Modifier.size(18.dp),
                        tint = if (canDraft) brand.page else brand.muted,
                    )
                }
            } else Box {
                val badge = if (choices.size > 1 && into != null) NetworkName.of(into.source) else null
                val sendDescription = if (badge != null) "Send on $badge" else "Send"
                // The network his words go on: a message of his, never a change to a draft.
                val colours = chatColours(into?.source.orEmpty())
                val canTapSend = !isWritingHere && (isDictatingHere || isSendReady)
                Row(
                    Modifier
                        .clip(CircleShape)
                        .then(if (canTapSend) Modifier.background(colours.sent) else Modifier.background(brand.tint))
                        .combinedClickable(
                            onClick = {
                                if (isDictatingHere) {
                                    stakeAtSend = sendStake()
                                    dictation.send(fileSubject)
                                } else if (isSendReady && !isWritingHere) {
                                    sendOnce()
                                }
                            },
                            onLongClick = { if (choices.size > 1) menuOpen = true },
                            onLongClickLabel = if (choices.size > 1) "Choose network" else null,
                        )
                        .padding(horizontal = if (badge != null) 12.dp else 10.dp, vertical = 10.dp)
                        .alpha(if (canTapSend) 1f else 0.55f)
                        .semantics { contentDescription = sendDescription },
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    if (badge != null) {
                        BasicText(
                            badge,
                            style = small(if (canTapSend) colours.text else brand.muted),
                            maxLines = 1,
                        )
                    }
                    Icon(
                        painterResource(R.drawable.ic_send),
                        contentDescription = null,
                        modifier = Modifier.size(18.dp),
                        tint = if (canTapSend) colours.text else brand.muted,
                    )
                }

                DropdownMenu(expanded = menuOpen, onDismissRequest = { menuOpen = false }) {
                    choices.forEach { option ->
                        val isSelected = option == into
                        DropdownMenuItem(
                            text = {
                                Text(NetworkName.of(option.source) + if (isSelected) " ✓" else "")
                            },
                            onClick = {
                                menuOpen = false
                                writeNet(app.chats.composers.network(pageTarget).picked(option))
                                val nextSlot = ChatComposerRules.onNetworkPicked(app.chats.composers[pageTarget], option, model.messages, chat)
                                writeSlot(nextSlot)
                                sends.clearRefusal()
                            },
                        )
                    }
                }
            }
        }
    }
    review?.let { shown ->
        TranslationReviewOverlay(
            review = shown,
            onEdit = {
                translationJob?.cancel()
                review = null
            },
            onConfirm = ::confirmReview,
            onRetry = ::startTranslation,
        )
    }
}

/** The draft he changes in this chat's composer, over whatever version its page or card shows now. */
@Composable
private fun DraftEditor(
    app: App, ask: RequestThreadItem?, model: ChatPageModel, handEdit: DraftEdit?, changingRef: String?, isOutOfReach: Boolean,
    onChange: (ref: String, cardVersion: String, words: String, isQuick: Boolean) -> Unit,
    onSaved: () -> Unit,
) {
    val edits = app.draftEdits
    if (handEdit != null) {
        DraftEditorField(
            DraftEditKind.ByHand,
            label = if (handEdit.bubbleCount > 1) "Editing message ${handEdit.bubble + 1} of ${handEdit.bubbleCount}" else "Editing draft",
            words = edits.activeWords(),
            onWordsChange = edits::setWords,
            canGo = !isOutOfReach && edits.captureSubmission()?.isComplete == true,
            onGo = { if (edits.isEditing(handEdit.ref)) app.commitDraftEdit(onSaved) },
            onClose = edits::undoBubble,
            dictationHost = app.dictationHost,
            dictationTarget = "draft-edit:${handEdit.ref}:${handEdit.bubble}",
            note = "Saving needs your computer.".takeIf { isOutOfReach },
        )
        return
    }
    val ref = changingRef ?: return
    val shown = model.drafts.firstOrNull { it.requestForOwner == ref }
    val card = ask?.card
    val version = if (ask == null) shown?.cardVersion else card?.cardVersion
    val canChange = !isOutOfReach && version != null && (if (ask == null) shown?.canRevise else card?.canRevise) == true
    val words = edits.changeWords(ref)
    DraftEditorField(
        DraftEditKind.ByWords,
        label = "Life changes the draft",
        words = words,
        onWordsChange = { edits.setChangeWords(ref, it) },
        canGo = canChange && words.isNotBlank(),
        onGo = { if (edits.changingRef == ref && version != null) onChange(ref, version, words, false) },
        onClose = { edits.closeChange() },
        dictationHost = app.dictationHost,
        dictationTarget = "draft-revise:$ref",
        edits = (if (ask == null) shown?.edits else card?.edits).orEmpty(),
        onQuickEdit = { if (canChange && edits.changingRef == ref && version != null) onChange(ref, version, it, true) },
        note = "Changing it needs your computer.".takeIf { isOutOfReach },
    )
}

/** What the composer says about itself, in Messaging and the side chat. */
@Composable
internal fun ComposerNoticeBanner(
    title: String,
    subtitle: String?,
    isWarning: Boolean,
    onDismiss: (() -> Unit)?,
    action: Pair<String, () -> Unit>? = null,
) {
    val brand = Brand.current
    Row(
        Modifier.fillMaxWidth().background(brand.card, RoundedCornerShape(14.dp))
            .padding(start = 12.dp, end = if (onDismiss != null) 4.dp else 12.dp, top = 8.dp, bottom = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Column(
            Modifier.weight(1f).let { if (isWarning) it.semantics { liveRegion = LiveRegionMode.Polite } else it },
            verticalArrangement = Arrangement.spacedBy(2.dp),
        ) {
            BasicText(title, style = small(if (isWarning) brand.flag else brand.ink))
            subtitle?.let { BasicText(it, style = small(brand.muted)) }
        }
        action?.let { (label, act) -> Pill(label, primary = false, onClick = act) }
        onDismiss?.let { dismiss ->
            IconButton(onClick = dismiss, modifier = Modifier.size(48.dp)) {
                Icon(painterResource(R.drawable.ic_close), contentDescription = "Dismiss", modifier = Modifier.size(16.dp), tint = brand.muted)
            }
        }
    }
}

/**
 * What his next words answer or change, with the way out of it: the one card for a reply, his sent message and a draft
 * (`FieldBar` on iPhone). [fill] tells it from the field it stands in; [edits] are a draft's quick changes, one tap each.
 */
@Composable
internal fun TargetBar(
    label: String,
    preview: String = "",
    cancelLabel: String = "Cancel",
    fill: Color = Brand.current.card,
    edits: List<String> = emptyList(),
    areEditsOn: Boolean = true,
    onQuickEdit: (String) -> Unit = {},
    onCancel: () -> Unit,
) {
    val brand = Brand.current
    val areEditsBeside = edits.isNotEmpty() && !isLargeText
    val chips: @Composable (Modifier) -> Unit = { modifier ->
        Row(modifier.horizontalScroll(rememberScrollState()), Arrangement.spacedBy(6.dp, Alignment.End)) {
            edits.forEach { edit ->
                QuietChip(edit, Modifier.minimumInteractiveComponentSize(), areEditsOn, fill = brand.tint) { onQuickEdit(edit) }
            }
        }
    }
    Column(Modifier.fillMaxWidth().background(fill, RoundedCornerShape(14.dp)).padding(start = 12.dp, end = 4.dp, top = 6.dp, bottom = 6.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Column((if (areEditsBeside) Modifier else Modifier.weight(1f)).padding(end = 8.dp).semantics { liveRegion = LiveRegionMode.Polite }) {
                BasicText(label, style = small(brand.ink), maxLines = if (isLargeText) 2 else 1, overflow = TextOverflow.Ellipsis)
                if (preview.isNotBlank()) {
                    BasicText(preview, style = small(brand.muted), maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
            }
            if (areEditsBeside) chips(Modifier.weight(1f))
            IconButton(onClick = onCancel, modifier = Modifier.size(48.dp)) {
                Icon(painterResource(R.drawable.ic_close), cancelLabel, Modifier.size(16.dp), tint = brand.muted)
            }
        }
        if (edits.isNotEmpty() && !areEditsBeside) chips(Modifier)
    }
}

@Composable
private fun ReturnedFilesRow(files: List<ThreadFile>, onRemove: (ThreadFile) -> Unit) {
    val brand = Brand.current
    Row(
        Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        for (file in files) {
            Row(
                Modifier.background(brand.card, RoundedCornerShape(14.dp))
                    .padding(start = 10.dp, end = 2.dp, top = 4.dp, bottom = 4.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                BasicText(file.name, style = small(brand.ink), maxLines = 1, overflow = TextOverflow.Ellipsis)
                IconButton(onClick = { onRemove(file) }, modifier = Modifier.size(48.dp)) {
                    Icon(
                        painterResource(R.drawable.ic_close),
                        contentDescription = "Remove ${file.name}",
                        modifier = Modifier.size(14.dp),
                        tint = brand.muted,
                    )
                }
            }
        }
    }
}
