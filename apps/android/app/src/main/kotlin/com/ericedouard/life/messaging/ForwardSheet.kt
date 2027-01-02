package com.ericedouard.life.messaging

import com.ericedouard.life.ui.NetworkMark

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
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.ericedouard.life.R
import com.ericedouard.life.answers.ChatAnswerEnd
import com.ericedouard.life.answers.DraftDelivery
import com.ericedouard.life.answers.NetworkName
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.MIN_TOUCH_TARGET_DP
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.QuietNote
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.chatColours
import com.ericedouard.life.ui.heading
import com.ericedouard.life.ui.small
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch

/**
 * Pure forward target picker (`ForwardSheet.swift`): filters rows by name (case-insensitive) and routes a person's
 * merged row into the member chat written in last.
 */
fun forwardChatChoices(rows: List<ChatRow>, query: String): List<Pair<ChatRow, ChatRef>> {
    val needle = query.trim()
    return rows.mapNotNull { row ->
        if (needle.isNotEmpty() && !row.name.contains(needle, ignoreCase = true)) return@mapNotNull null
        val refString = row.ref ?: row.merged?.maxByOrNull { it.last.at }?.ref ?: return@mapNotNull null
        val ref = ChatRef.parse(refString) ?: return@mapNotNull null
        row to ref
    }
}

/** The message `id` as its chat holds it now, for a forward he comes back to; null once it can't be forwarded as he saw it. */
internal fun forwardable(messages: List<ChatMessage>, id: String?): ChatMessage? =
    messages.firstOrNull { it.id == id && it.deleted == null && !it.hidden }

/** The name over a picked chat, kept by its ref: a person's merged row can lead to another chat meanwhile, his pick stays. */
internal fun forwardTargetName(rows: List<ChatRow>, into: ChatRef): String =
    rows.firstOrNull { row -> row.ref == into.description || row.merged.orEmpty().any { it.ref == into.description } }?.name
        ?: NetworkName.of(into.source)

/** Keeps every message stamped in the newest message's floor epoch second (input is newest-first). */
fun newestSecondOf(messages: List<ChatMessage>): List<ChatMessage> {
    val second = messages.firstOrNull()?.at?.epochSecond ?: return emptyList()
    return messages.takeWhile { it.at.epochSecond == second }
}

/** Formats the picked chat's newest message line for `ForwardPreview`; null while loading. */
fun forwardLastLine(newest: List<ChatMessage>?): String? {
    if (newest == null) return null
    val last = newest.firstOrNull() ?: return "Nothing here yet"
    val words = last.text.ifEmpty { last.files.firstOrNull()?.let { wordOf(it.kind) }.orEmpty() }
    val who = if (last.fromMe) "You" else last.sender?.name
    return if (who != null) "$who: $words" else words
}

/** Builds a forward card stamped with the server-matching `ForwardDigest` and `seenUpTo` + `sameSecond`. */
fun buildForwardCard(
    message: ChatMessage,
    into: ChatRef,
    seen: List<ChatMessage>,
    fileBytes: List<ByteArray>,
): OwnerComposedMessage {
    val msgRef = MessageRef.parse(message.id) ?: MessageRef(into.source, message.id)
    val digest = ForwardDigest.of(message.text, fileBytes)
    val seenUpTo = seen.firstOrNull()?.let { MessageRef.parse(it.id) }
    val base = OwnerComposedMessage.forward(msgRef, digest = digest, into = into, seenUpTo = seenUpTo)
    val others = if (seen.size > 1) seen.drop(1).map { it.id } else null
    return base.copy(sameSecond = others)
}

internal data class ForwardSendOutcome(
    val state: ForwardSendState,
    val shouldDismiss: Boolean = false,
    val shouldReread: Boolean = false,
)

/** Pure send-safety state machine for `ForwardSheet`: double-tap fence, terminal `MayHaveGone`, and stale-cursor clearing. */
internal data class ForwardSendState(
    val newest: List<ChatMessage>? = null,
    val refusal: String? = null,
    val isSending: Boolean = false,
    val isUnsure: Boolean = false,
    /** Why the chat's newest message couldn't be read: Try again stands in its line. */
    val unread: String? = null,
) {
    val lastLine: String? get() = forwardLastLine(newest)

    fun canSend(isReachable: Boolean): Boolean = isReachable && !isSending && !isUnsure && newest != null

    /** Synchronously claims the send slot before launching any coroutine (prevents same-frame double-tap). */
    fun tryBeginSend(isReachable: Boolean): Pair<ForwardSendState, List<ChatMessage>>? {
        val seen = newest ?: return null
        if (!canSend(isReachable)) return null
        return copy(isSending = true, refusal = null) to seen
    }

    /** Handles `Chats.forward`'s result. `MayHaveGone` locks Send permanently; refusals clear `newest` until refreshed. */
    fun afterSend(end: ChatAnswerEnd, appName: String): ForwardSendOutcome {
        if (end is ChatAnswerEnd.Answered && DraftDelivery.of(end.state) is DraftDelivery.MayHaveGone) {
            return ForwardSendOutcome(
                state = copy(isSending = false, isUnsure = true, refusal = "May have gone. Check $appName."),
            )
        }
        val why = end.whyNotSent ?: return ForwardSendOutcome(state = copy(isSending = false), shouldDismiss = true)
        return ForwardSendOutcome(
            state = copy(isSending = false, refusal = why, newest = null),
            shouldReread = true,
        )
    }

    /** Applies `newestSecond`'s result; failures or stale pairings clear `newest` so Send stays disabled. */
    fun afterRefresh(result: Result<List<ChatMessage>>?): ForwardSendState = when {
        result == null -> copy(newest = null)
        result.isSuccess -> copy(newest = result.getOrThrow(), unread = null)
        else -> {
            val err = result.exceptionOrNull()
            val why = (err as? LifeError)?.reason ?: err?.message ?: "Couldn’t read this chat."
            copy(newest = null, unread = why)
        }
    }
}

/**
 * Sheet-level state keyed by target chat so navigating Back to the picker and re-selecting the same chat preserves
 * in-flight sends and terminal `MayHaveGone` locks (never allowing a duplicate forward).
 */
internal data class ForwardSheetState(val byChat: Map<String, ForwardSendState> = emptyMap()) {
    fun of(chat: ChatRef): ForwardSendState = byChat[chat.description] ?: ForwardSendState()

    fun update(chat: ChatRef, transform: (ForwardSendState) -> ForwardSendState): ForwardSheetState =
        copy(byChat = byChat + (chat.description to transform(of(chat))))

    fun canGoBack(chat: ChatRef): Boolean = !of(chat).isSending
}

/** Merges `Chats`' claim on this forward into the sheet's state for a target chat (A230); this sheet's own send still shows as sending. */
internal fun forwardSendStateFor(current: ForwardSendState, persistedUnsureReason: String?): ForwardSendState =
    if (persistedUnsureReason != null && !current.isUnsure && !current.isSending) {
        current.copy(isUnsure = true, refusal = persistedUnsureReason)
    } else {
        current
    }

/**
 * Forward sheet (`ForwardSheet.swift` + `ForwardPreview.swift`): searchable chat picker, then preview showing the
 * target chat's freshly read newest message, exact outgoing bubble(s), and Send. A refusal shows verbatim and re-reads
 * the target chat's newest message before allowing another Send.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun ForwardSheet(
    chats: Chats,
    message: ChatMessage,
    into: ChatRef?,
    isOutOfReach: Boolean,
    heldSendTo: @Composable (source: String) -> HeldSend?,
    onRecover: (SendRecovery) -> Unit,
    onPick: (ChatRef?) -> Unit,
    onDismiss: () -> Unit,
) {
    val brand = Brand.current
    val scope = rememberCoroutineScope()
    var query by remember { mutableStateOf("") }
    var sheetState by remember(message.id) { mutableStateOf(ForwardSheetState()) }

    ModalBottomSheet(onDismissRequest = onDismiss, containerColor = brand.page) {
        if (into == null) {
            val rows = chats.list.rows
            val choices = remember(rows, query) { forwardChatChoices(rows, query) }
            Column(
                Modifier.fillMaxWidth().padding(start = 20.dp, end = 20.dp, bottom = 24.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                BasicText("Forward", style = heading(brand.ink))
                Box(
                    Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(20.dp))
                        .background(brand.card)
                        .padding(horizontal = 16.dp, vertical = 12.dp),
                ) {
                    if (query.isEmpty()) BasicText("Search chats", style = body(brand.muted))
                    BasicTextField(
                        value = query,
                        onValueChange = { query = it },
                        singleLine = true,
                        textStyle = body(brand.ink),
                        cursorBrush = SolidColor(brand.ink),
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
                when {
                    isOutOfReach && rows.isEmpty() ->
                        QuietNote("Forwarding needs your computer.")
                    rows.isEmpty() && chats.list.problem != null -> {
                        QuietNote(chats.list.problem.orEmpty())
                        Pill("Try again", primary = false) { scope.launch { chats.list.refresh() } }
                    }
                    rows.isEmpty() -> QuietNote("Reading chats…")
                    choices.isEmpty() -> QuietNote("No chat named “$query”")
                    else -> {
                        val pictures = chats.pictures
                        LaunchedEffect(choices) {
                            val ids = choices.flatMap { (row, _) -> row.picture.ids }.distinct()
                            if (ids.isNotEmpty()) pictures.want(ids)
                        }
                        LazyColumn(
                            Modifier.fillMaxWidth().heightIn(max = 420.dp),
                            verticalArrangement = Arrangement.spacedBy(2.dp),
                        ) {
                            items(choices, key = { (_, chat) -> chat.description }) { (row, chat) ->
                                ForwardTargetRow(row = row, into = chat, pictures = pictures) { onPick(chat) }
                            }
                        }
                    }
                }
            }
        } else {
            val persistedUnsure = chats.unsureForwardReason(message.id, into)
            val sendState = forwardSendStateFor(sheetState.of(into), persistedUnsure)

            suspend fun readNewest() {
                val result = chats.newestSecond(into)
                sheetState = sheetState.update(into) { it.afterRefresh(result) }
            }

            LaunchedEffect(into, persistedUnsure, isOutOfReach) {
                if (persistedUnsure == null && sheetState.of(into).newest == null && !sheetState.of(into).isUnsure) readNewest()
            }

            val canSend = MessagingReach.canSend(
                isLifeOutOfReach = isOutOfReach,
                sendsFromHere = chats.list.newest?.sendsFromHere,
                networks = chats.list.newest?.networks.orEmpty(),
                source = into.source,
            )
            val appName = NetworkName.of(into.source)
            val held = heldSendTo(into.source)
            ForwardPreviewContent(
                chatName = forwardTargetName(chats.list.rows, into),
                network = into.source,
                lastLine = sendState.lastLine,
                unread = sendState.unread,
                onReadAgain = {
                    sheetState = sheetState.update(into) { it.copy(unread = null) }
                    scope.launch { readNewest() }
                },
                words = message.text.ifEmpty { null },
                files = message.files.map { it.name ?: wordOf(it.kind) },
                refusal = sendState.refusal,
                isSending = sendState.isSending,
                canSend = sendState.canSend(canSend),
                // Nothing leads away from a send under way, and one that may have gone is only checked.
                held = held?.takeUnless { sendState.isSending || sendState.isUnsure },
                onRecover = onRecover,
                onBack = { if (sheetState.canGoBack(into)) onPick(null) },
                onSend = {
                    if (chats.unsureForwardReason(message.id, into) != null) return@ForwardPreviewContent
                    val (started, seen) = sheetState.of(into).tryBeginSend(canSend) ?: return@ForwardPreviewContent
                    sheetState = sheetState.update(into) { started }
                    scope.launch {
                        val end = chats.forward(message, into, seen)
                        // It ran to its end, but this sheet closed meanwhile: another may stand in its place.
                        ensureActive()
                        chats.unsureForwardReason(message.id, into)?.let { why ->
                            sheetState = sheetState.update(into) { forwardSendStateFor(it.copy(isSending = false), why) }
                            return@launch
                        }
                        val outcome = sheetState.of(into).afterSend(end, appName)
                        sheetState = sheetState.update(into) { outcome.state }
                        when {
                            outcome.shouldDismiss -> onDismiss()
                            outcome.shouldReread -> readNewest()
                        }
                    }
                },
            )
        }
    }
}

@Composable
private fun ForwardTargetRow(row: ChatRow, into: ChatRef, pictures: ChatPictures, onClick: () -> Unit) {
    val brand = Brand.current
    Row(
        Modifier
            .fillMaxWidth()
            .heightIn(min = 52.dp)
            .clip(RoundedCornerShape(14.dp))
            .clickable(role = Role.Button, onClick = onClick)
            .padding(horizontal = 8.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        ChatFace(row.name, row.picture, row.partyKind, listOf(into.source), pictures, isGroup = row.isGroup, size = 40.dp)
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            BasicText(row.name, style = body(brand.ink), maxLines = 1, overflow = TextOverflow.Ellipsis)
            BasicText(NetworkName.of(into.source), style = small(brand.muted), maxLines = 1)
        }
    }
}

@Composable
private fun ForwardPreviewContent(
    chatName: String,
    network: String,
    lastLine: String?,
    unread: String?,
    onReadAgain: () -> Unit,
    words: String?,
    files: List<String>,
    refusal: String?,
    isSending: Boolean,
    canSend: Boolean,
    held: HeldSend?,
    onRecover: (SendRecovery) -> Unit,
    onBack: () -> Unit,
    onSend: () -> Unit,
) {
    val brand = Brand.current
    val colours = chatColours(network)
    val sendEnabled = canSend && !isSending && lastLine != null
    Column(
        Modifier
            .fillMaxWidth()
            .verticalScroll(rememberScrollState())
            .padding(start = 20.dp, end = 20.dp, bottom = 28.dp),
        verticalArrangement = Arrangement.spacedBy(20.dp),
    ) {
        Row(
            Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            IconButton(onClick = onBack, modifier = Modifier.size(48.dp)) {
                Icon(painterResource(R.drawable.ic_back), contentDescription = "Back", tint = brand.ink)
            }
            NetworkMark(network, Modifier.size(24.dp))
            BasicText(
                "Forward to $chatName",
                Modifier.weight(1f),
                style = heading(brand.ink),
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
            )
        }

        // Two lines or a button, whichever is taller, from the start: a read that lands or fails moves nothing below it.
        val readRoom = with(LocalDensity.current) { maxOf(MIN_TOUCH_TARGET_DP.dp, body(brand.muted).lineHeight.toDp() * 2) }
        Row(
            Modifier.fillMaxWidth().heightIn(min = readRoom),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            BasicText(
                lastLine ?: unread ?: "Reading newest in $chatName…",
                Modifier.weight(1f).semantics { if (lastLine != null) contentDescription = "Last in this chat: $lastLine" },
                style = body(brand.muted),
                // Why it failed is never cut.
                maxLines = if (lastLine == null && unread != null) Int.MAX_VALUE else 2,
                overflow = TextOverflow.Ellipsis,
            )
            if (lastLine == null && unread != null) Pill("Try again", primary = false, onClick = onReadAgain)
        }

        Column(
            Modifier.fillMaxWidth(),
            horizontalAlignment = Alignment.End,
            verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            files.forEach { name ->
                Row(
                    Modifier
                        .clip(RoundedCornerShape(18.dp))
                        .background(colours.sent)
                        .padding(horizontal = 12.dp, vertical = 8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    Icon(painterResource(R.drawable.ic_doc), contentDescription = null, Modifier.size(16.dp), tint = colours.text)
                    BasicText(name, style = body(colours.text), maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
            }
            if (!words.isNullOrEmpty()) {
                Box(
                    Modifier
                        .clip(RoundedCornerShape(18.dp))
                        .background(colours.sent)
                        .padding(horizontal = 12.dp, vertical = 8.dp),
                ) {
                    BasicText(words, style = body(colours.text))
                }
            }
        }

        Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            refusal?.let { BasicText(it, style = small(brand.flag)) }
            held?.let { HeldSendLine(it, onRecover = onRecover) }
            Box(Modifier.fillMaxWidth().alpha(if (sendEnabled) 1f else 0.45f)) {
                Pill(
                    text = if (isSending) "Sending…" else "Send",
                    primary = true,
                    modifier = Modifier.fillMaxWidth(),
                    onClick = { if (sendEnabled) onSend() },
                )
            }
        }
    }
}
