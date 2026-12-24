package com.ericedouard.life.messaging

import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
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
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.ericedouard.life.App
import com.ericedouard.life.R
import com.ericedouard.life.answers.NetworkName
import com.ericedouard.life.connector.ChatRow
import com.ericedouard.life.connector.ThreadFile
import com.ericedouard.life.files.AttachKey
import com.ericedouard.life.files.AttachmentTray
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.small
import kotlinx.coroutines.launch

/**
 * A chat page's composer (`ChatComposer.swift` for M4: typed messages, per-chat memory, network locking, typing
 * indicator, refusal/moved/pair-again banners, and long-press network picker that never sends).
 */
@OptIn(ExperimentalFoundationApi::class)
@Composable
internal fun ChatComposer(app: App, model: ChatPageModel, row: ChatRow?) {
    val pageTarget = model.target.toPageTarget() ?: return
    val brand = Brand.current
    val sends = remember(model.target) { app.chats.sends(model.target) }
    val chat = model.chat
    val list = app.chats.list.newest
    val sendsFromHere = list?.sendsFromHere
    val networks = list?.networks.orEmpty()
    val isLifeOutOfReach = app.thread.outOfReachSince != null
    val gone by app.discards.gone.collectAsState()
    val openDrafts = remember(model.drafts, gone) { DraftReply.openDrafts(model.drafts, gone) }
    val newestMsg = model.messages.lastOrNull()
    val replyEntry = DraftReply.findEntry(app.thread.entries, sends.draftAskID, pageTarget, newestMsg, sends.endedAsks)
    val isDrafting = DraftReply.isDrafting(replyEntry)
    val replyChat = DraftReply.chat(pageTarget, newestMsg, model.hasLater, openDrafts, sends.outgoing.isNotEmpty())
    val replyFailure = DraftReply.failure(replyEntry)
    val isCurrentDraftRedrafting = model.drafts.any { it.requestForOwner in sends.redrafting }

    // Trigger recomposition whenever we mutate the in-memory `ComposerStore` (slot OR network lock).
    var slotVersion by remember(pageTarget) { mutableIntStateOf(0) }
    val slot = remember(pageTarget, slotVersion) { app.chats.composers[pageTarget] }
    val netState = remember(pageTarget, slotVersion) { app.chats.composers.network(pageTarget) }
    fun writeSlot(next: ComposerStore.Slot<com.ericedouard.life.connector.ThreadFile>) {
        app.chats.composers[pageTarget] = next
        slotVersion += 1
    }
    fun writeNet(next: ComposerNetworkState) {
        app.chats.composers.setNetwork(pageTarget, next)
        slotVersion += 1
    }

    val into = netState.resolveInto(pageTarget, slot, chat, model.messages, row)
    val choices = netState.choices(slot, chat, row, into)
    var menuOpen by remember(pageTarget) { mutableStateOf(false) }

    val fileSubject = remember(pageTarget) { ChatFiles.subjectFor(pageTarget) }
    val trayAttachments = app.tray.of(fileSubject)
    val isComposerEmpty = slot.isEmpty && trayAttachments.isEmpty()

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
            slotVersion += 1
        }
    }

    val canSend = into != null && MessagingReach.canSend(isLifeOutOfReach, sendsFromHere, networks, into.source)
    val disabledReason = sendDisabledReason(isLifeOutOfReach, sendsFromHere, networks, into?.source)
    val canAttach = ChatFiles.canAttach(chat, into)
    val readyFiles = ChatFiles.readyFiles(trayAttachments.map { it.sent }, slot.attachments)
    val hasFiles = trayAttachments.isNotEmpty() || slot.attachments.isNotEmpty()
    val composedCard = remember(slot, into, model.messages, chat, readyFiles) {
        if (into == null || readyFiles == null) null
        else slot.ownerComposedMessage(into, isTranslated = false, files = readyFiles, newest = ChatComposerRules.newestIn(into, model.messages, chat))
    }
    val isSendReady = canSend && ChatComposerRules.canSendCard(composedCard)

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

    val capturedTrayIds = trayAttachments.map { it.id }
    fun sendOnce() {
        if (!isSendReady) return
        val targetChat = into ?: return
        val card = tryConsumeSendSlot(
            store = app.chats.composers,
            pageTarget = pageTarget,
            capturedSlot = slot,
            card = composedCard,
            capturedTrayIds = capturedTrayIds,
            readLiveTrayIds = { app.tray.of(fileSubject).map { it.id } },
            consumeTray = { app.tray.asked(fileSubject) },
        ) ?: return
        typing.stop()
        app.chats.composers.setNetwork(pageTarget, app.chats.composers.network(pageTarget).afterSend(targetChat))
        slotVersion += 1
        app.store.scope.launch { sends.send(card) }
    }

    val firstName = chat?.name?.substringBefore(' ').orEmpty().ifEmpty { null }
    Column(
        Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp),
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        // Notices over the field: pair again, thread moved, humanized refusal, or draft-ask failure.
        when {
            sendsFromHere == false -> ComposerNoticeBanner(
                title = PAIR_AGAIN_TO_SEND,
                subtitle = null,
                isWarning = true,
                onDismiss = null,
            )
            sends.movedBy != null && (isCurrentDraftRedrafting || !isComposerEmpty) -> ComposerNoticeBanner(
                title = if (isCurrentDraftRedrafting) "${sends.movedBy} wrote since this draft" else "${sends.movedBy} wrote while you were typing",
                subtitle = if (isCurrentDraftRedrafting) "Life is redrafting…" else "Your text is kept.",
                isWarning = false,
                onDismiss = sends::clearMovedBy,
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

        // Input row + attach (+) + Send button wearing its network badge (long-press opens picker, never sends).
        Row(
            Modifier.fillMaxWidth().background(brand.card, RoundedCornerShape(24.dp))
                .padding(start = if (canAttach) 4.dp else 16.dp, end = 6.dp, top = 6.dp, bottom = 6.dp),
            verticalAlignment = Alignment.Bottom,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            if (canAttach) AttachKey(app, fileSubject)
            Box(Modifier.weight(1f).padding(vertical = 8.dp)) {
                if (slot.text.isEmpty()) {
                    BasicText("Message", style = body(brand.muted))
                }
                BasicTextField(
                    value = slot.text,
                    onValueChange = { words ->
                        val next = ChatComposerRules.onTextChanged(slot, words, into, model.messages, chat)
                        applyComposerInput(app.chats.composers, pageTarget, next, into, hasTrayFiles = trayAttachments.isNotEmpty())
                        slotVersion += 1
                        sends.clearRefusal()
                        typingTracker.sync(into, typingAllowed, typing::stop)
                        typing.isAllowed = typingAllowed
                        typing.changed(words)
                    },
                    textStyle = body(brand.ink),
                    cursorBrush = SolidColor(brand.ink),
                    maxLines = 5,
                    keyboardOptions = KeyboardOptions(imeAction = ImeAction.Send),
                    keyboardActions = KeyboardActions(onSend = { sendOnce() }),
                    modifier = Modifier.fillMaxWidth(),
                )
            }

            val showSparkle = isComposerEmpty && openDrafts.isEmpty()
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
                Row(
                    Modifier
                        .clip(CircleShape)
                        .background(if (isSendReady) brand.ink else brand.tint)
                        .combinedClickable(
                            onClick = { if (isSendReady) sendOnce() },
                            onLongClick = { if (choices.size > 1) menuOpen = true },
                            onLongClickLabel = if (choices.size > 1) "Choose network" else null,
                        )
                        .padding(horizontal = if (badge != null) 12.dp else 10.dp, vertical = 10.dp)
                        .alpha(if (isSendReady) 1f else 0.55f)
                        .semantics { contentDescription = sendDescription },
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    if (badge != null) {
                        BasicText(
                            badge,
                            style = small(if (isSendReady) brand.page else brand.muted),
                            maxLines = 1,
                        )
                    }
                    Icon(
                        painterResource(R.drawable.ic_send),
                        contentDescription = null,
                        modifier = Modifier.size(18.dp),
                        tint = if (isSendReady) brand.page else brand.muted,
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
}

@Composable
private fun ComposerNoticeBanner(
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
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            BasicText(title, style = small(if (isWarning) brand.flag else brand.ink))
            subtitle?.let { BasicText(it, style = small(brand.muted)) }
        }
        onDismiss?.let { dismiss ->
            IconButton(onClick = dismiss, modifier = Modifier.size(32.dp)) {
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
        IconButton(onClick = onCancel, modifier = Modifier.size(32.dp)) {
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
                IconButton(onClick = { onRemove(file) }, modifier = Modifier.size(28.dp)) {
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
