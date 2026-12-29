package com.ericedouard.life.messaging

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
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.ericedouard.life.App
import com.ericedouard.life.R
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.rememberScrollState
import com.ericedouard.life.answers.DraftEdit
import com.ericedouard.life.answers.NetworkName
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.dictation.ComposerOwner
import com.ericedouard.life.dictation.Dictation
import com.ericedouard.life.dictation.DictationMicKey
import com.ericedouard.life.dictation.DictationStatusBar
import com.ericedouard.life.dictation.applyLandedText
import com.ericedouard.life.files.ThreadFile
import com.ericedouard.life.files.AttachKey
import com.ericedouard.life.settings.isOn
import com.ericedouard.life.files.AttachmentTray
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.isReducedMotion
import com.ericedouard.life.ui.small
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch

/**
 * A chat page's composer (`ChatComposer.swift` for M4: typed messages, per-chat memory, network locking, typing
 * indicator, refusal/moved/pair-again banners, and long-press network picker that never sends).
 */
@OptIn(ExperimentalFoundationApi::class)
@Composable
internal fun ChatComposer(app: App, model: ChatPageModel, row: ChatRow?) {
    val activeTarget = model.effectiveTarget
    val pageTarget = activeTarget.toPageTarget() ?: return
    val brand = Brand.current
    val sends = remember(activeTarget) { app.chats.sends(activeTarget) }
    val chat = model.chat
    val list = app.chats.list.newest
    val sendsFromHere = list?.sendsFromHere
    val isLifeOutOfReach = app.thread.outOfReachSince != null
    val gone by app.discards.gone.collectAsState()
    val openDrafts = remember(model.drafts, gone) { DraftReply.openDrafts(model.drafts, gone) }
    val newestMsg = model.messages.lastOrNull()
    val replyEntry = DraftReply.findEntry(app.thread.entries, sends.draftAskID, pageTarget, newestMsg, sends.endedAsks)
    val isDrafting = DraftReply.isDrafting(replyEntry)
    val replyChat = DraftReply.chat(pageTarget, newestMsg, model.hasLater, openDrafts, sends.outgoing.isNotEmpty())
    val replyFailure = DraftReply.failure(replyEntry)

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
        onDispose { app.dictationHost.leave(chatOwner) }
    }

    // Lock `begunIn` when writing or attaching starts; release only when both text slot and tray are empty.
    LaunchedEffect(isComposerEmpty) {
        val synced = app.chats.composers.network(pageTarget).syncedWithSlot(isComposerEmpty, into)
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
    val chatDraftEdit = app.draftEdits.activeEdit()?.takeIf { edit ->
        (edit.isByHand || edit.kind is DraftEdit.Kind.ByWords) && model.drafts.any { it.requestForOwner == edit.ref }
    }
    fun submitChatDraftEdit() {
        val edit = chatDraftEdit ?: return
        if (isLifeOutOfReach) return
        when (edit.kind) {
            is DraftEdit.Kind.ByHand -> {
                if (app.draftEdits.captureSubmission()?.isComplete == true) {
                    app.commitDraftEdit { app.store.scope.launch { model.refresh() } }
                }
            }
            is DraftEdit.Kind.ByWords -> {
                val trimmed = app.draftEdits.activeWords().trim()
                if (trimmed.isNotEmpty()) {
                    app.draftEdits.cancel()
                    app.store.scope.launch { sends.reviseDraft(edit.ref, trimmed, edit.cardVersion) }
                }
            }
            else -> Unit
        }
    }
    val canSend = into != null && MessagingReach.canSend(isLifeOutOfReach, sendsFromHere, effectiveNetworks, into.source)
    val disabledReason = sendDisabledReason(isLifeOutOfReach, sendsFromHere, effectiveNetworks, into?.source)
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
        else slot.ownerComposedMessage(into, isTranslated = false, files = readyFiles, newest = ChatComposerRules.newestIn(into, model.messages, chat))
    }
    val isSendReady = canSend && composedCard != null

    // Never hold queued sends once reach is gone.
    LaunchedEffect(canSend) {
        if (!canSend) sends.stopHolding()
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
            sends.stopHolding()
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
        val targetChat = into ?: return
        val liveTray = app.tray.of(fileSubject)
        val liveReadyFiles = ChatFiles.readyFiles(liveTray.map { it.sent }, targetSlot.attachments) ?: return
        val liveCard = targetSlot.ownerComposedMessage(
            targetChat,
            isTranslated = false,
            files = liveReadyFiles,
            newest = ChatComposerRules.newestIn(targetChat, model.messages, chat),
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
        app.chats.composers.setNetwork(pageTarget, app.chats.composers.network(pageTarget).afterSend(targetChat))
        app.store.scope.launch { sends.send(card) }
    }

    fun sendOnce() = sendSlot(slot)

    LaunchedEffect(dictationState.landed?.id) {
        val landed = dictationState.landed ?: return@LaunchedEffect
        if (app.dictationHost.owner != chatOwner) return@LaunchedEffect
        if (chatDraftEdit != null) {
            applyLandedText(
                dictation, landed, fileSubject, app.draftEdits.activeWords(),
                onApply = app.draftEdits::setWords, onAutoSend = ::submitChatDraftEdit,
            )
            return@LaunchedEffect
        }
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
            onAutoSend = { sendSlot(appliedSlot ?: app.chats.composers[pageTarget]) },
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
            newest = ChatComposerRules.newestIn(targetChat, model.messages, chat),
            files = liveReadyFiles,
            capturedTrayIds = liveTray.map { it.id },
            readLiveTrayIds = { app.tray.of(fileSubject).map { it.id } },
            consumeTray = { app.tray.asked(fileSubject, keepsCopy = false) },
        )
        translationJob?.cancel()
        review = null
        if (card == null) return
        typing.stop()
        app.chats.composers.setNetwork(pageTarget, app.chats.composers.network(pageTarget).afterSend(targetChat))
        app.store.scope.launch { sends.send(card) }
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
    val sizeMod = if (isReducedMotion) Modifier else Modifier.animateContentSize()
    // Words he did not type (dictated, a draft) leave the caret after them, so a field that scrolls shows their end.
    val activeText = if (chatDraftEdit != null) app.draftEdits.activeWords() else slot.text
    var fieldText by remember(pageTarget, chatDraftEdit) { mutableStateOf(TextFieldValue()) }
    val shownText = fieldText.takeIf { it.text == activeText } ?: TextFieldValue(activeText, TextRange(activeText.length))
    // Kept, so the same words coming back later never bring an old caret with them.
    SideEffect { if (fieldText.text != activeText) fieldText = shownText }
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
            )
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
            disabledReason != null && (!slot.isEmpty || hasFiles) -> BasicText(disabledReason, style = small(brand.muted))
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
        if (chatDraftEdit == null && (isTranslatedChat || (slot.text.isNotBlank() && chatLanguage != null && !isLifeOutOfReach)) && !isLifeOutOfReach) {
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

        // Draft hand-edit / "What should Life change?" bar above the chat composer (moved out of the scroll).
        if (chatDraftEdit != null) {
            val barTitle = when (chatDraftEdit.kind) {
                is DraftEdit.Kind.ByHand -> if (chatDraftEdit.bubbleCount > 1) {
                    "Editing message ${chatDraftEdit.bubble + 1} of ${chatDraftEdit.bubbleCount}"
                } else "Editing draft"
                is DraftEdit.Kind.ByWords -> "Life changes the draft"
                else -> ""
            }
            ComposerNoticeBanner(
                title = barTitle,
                subtitle = null,
                isWarning = false,
                onDismiss = {
                    if (chatDraftEdit.isByHand) app.draftEdits.undoBubble() else app.draftEdits.cancel()
                },
            )
            val byWords = chatDraftEdit.kind as? DraftEdit.Kind.ByWords
            if (byWords != null && byWords.edits.isNotEmpty()) {
                Row(
                    Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    byWords.edits.forEach { chip ->
                        Pill(chip, primary = false) {
                            if (!isLifeOutOfReach) {
                                app.draftEdits.cancel()
                                app.store.scope.launch { sends.reviseDraft(chatDraftEdit.ref, chip, chatDraftEdit.cardVersion) }
                            }
                        }
                    }
                }
            }
        }

        // Input row + attach (+) + mic + Send button wearing its network badge (long-press opens picker, never sends).
        if (isThisChatDictating) {
            DictationStatusBar(dictation)
        }
        val showAttach = canAttach && chatDraftEdit == null
        Row(
            Modifier.fillMaxWidth().background(brand.card, RoundedCornerShape(24.dp))
                .padding(start = if (showAttach) 4.dp else 16.dp, end = 6.dp, top = 6.dp, bottom = 6.dp),
            verticalAlignment = Alignment.Bottom,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            if (showAttach) AttachKey(
                subject = fileSubject,
                canCaptureScreen = app.store.settingsModel.view?.setting("phone.composerScreenCapture")?.value?.isOn == true,
                onAttach = app::attach,
                onToast = app.toasts::say,
            )
            Box(Modifier.weight(1f).padding(vertical = 8.dp)) {
                val placeholder = when (chatDraftEdit?.kind) {
                    is DraftEdit.Kind.ByHand -> "Your message"
                    is DraftEdit.Kind.ByWords -> "What should Life change?"
                    else -> "Message"
                }
                if (activeText.isEmpty()) {
                    BasicText(placeholder, style = body(brand.muted))
                }
                BasicTextField(
                    value = shownText,
                    onValueChange = { changed ->
                        fieldText = changed
                        // The caret alone moved.
                        if (changed.text == activeText) return@BasicTextField
                        val words = changed.text
                        if (chatDraftEdit != null) {
                            app.draftEdits.setWords(words)
                            return@BasicTextField
                        }
                        val next = ChatComposerRules.onTextChanged(slot, words, into, model.messages, chat)
                        applyComposerInput(app.chats.composers, pageTarget, next, into, hasTrayFiles = trayAttachments.isNotEmpty())
                        sends.clearRefusal()
                        typingTracker.sync(into, typingAllowed, typing::stop)
                        typing.isAllowed = typingAllowed
                        typing.changed(words)
                    },
                    textStyle = body(brand.ink),
                    cursorBrush = SolidColor(brand.ink),
                    maxLines = 5,
                    keyboardOptions = KeyboardOptions(imeAction = ImeAction.Send),
                    keyboardActions = KeyboardActions(onSend = {
                        if (chatDraftEdit != null) submitChatDraftEdit() else sendOnce()
                    }),
                    modifier = Modifier.fillMaxWidth(),
                )
            }
            if (isThisChatDictating) {
                DictationMicKey(dictation)
            }

            val showSparkle = chatDraftEdit == null && isComposerEmpty && openDrafts.isEmpty() && !isDictatingHere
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
                val badge = if (chatDraftEdit == null && choices.size > 1 && into != null) NetworkName.of(into.source) else null
                val sendDescription = if (chatDraftEdit != null) {
                    if (chatDraftEdit.isByHand) "Save edit" else "Change draft"
                } else if (badge != null) "Send on $badge" else "Send"
                val canTapSend = if (chatDraftEdit != null) {
                    !isLifeOutOfReach && when (chatDraftEdit.kind) {
                        is DraftEdit.Kind.ByHand -> app.draftEdits.captureSubmission()?.isComplete == true
                        is DraftEdit.Kind.ByWords -> app.draftEdits.activeWords().isNotBlank()
                        else -> false
                    }
                } else {
                    !isWritingHere && (isDictatingHere || isSendReady)
                }
                Row(
                    Modifier
                        .clip(CircleShape)
                        .background(if (canTapSend) brand.ink else brand.tint)
                        .combinedClickable(
                            onClick = {
                                if (chatDraftEdit != null) {
                                    if (canTapSend) submitChatDraftEdit()
                                } else if (isDictatingHere) {
                                    dictation.send(fileSubject)
                                } else if (isSendReady && !isWritingHere) {
                                    sendOnce()
                                }
                            },
                            onLongClick = if (chatDraftEdit == null && choices.size > 1) ({ menuOpen = true }) else null,
                            onLongClickLabel = if (chatDraftEdit == null && choices.size > 1) "Choose network" else null,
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
                            style = small(if (canTapSend) brand.page else brand.muted),
                            maxLines = 1,
                        )
                    }
                    Icon(
                        painterResource(R.drawable.ic_send),
                        contentDescription = null,
                        modifier = Modifier.size(18.dp),
                        tint = if (canTapSend) brand.page else brand.muted,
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

/** What the composer says about itself, in Messaging and the side chat. */
@Composable
internal fun ComposerNoticeBanner(
    title: String,
    subtitle: String?,
    isWarning: Boolean,
    onDismiss: (() -> Unit)?,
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
        onDismiss?.let { dismiss ->
            IconButton(onClick = dismiss, modifier = Modifier.size(48.dp)) {
                Icon(painterResource(R.drawable.ic_close), contentDescription = "Dismiss", modifier = Modifier.size(16.dp), tint = brand.muted)
            }
        }
    }
}

@Composable
private fun TargetBar(label: String, preview: String, onCancel: () -> Unit) {
    val brand = Brand.current
    Row(
        Modifier.fillMaxWidth().background(brand.card, RoundedCornerShape(14.dp))
            .padding(start = 12.dp, end = 4.dp, top = 6.dp, bottom = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Column(Modifier.weight(1f)) {
            BasicText(label, style = small(brand.ink), maxLines = 1, overflow = TextOverflow.Ellipsis)
            if (preview.isNotBlank()) {
                BasicText(preview, style = small(brand.muted), maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
        }
        IconButton(onClick = onCancel, modifier = Modifier.size(48.dp)) {
            Icon(painterResource(R.drawable.ic_close), contentDescription = "Cancel", modifier = Modifier.size(16.dp), tint = brand.muted)
        }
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
