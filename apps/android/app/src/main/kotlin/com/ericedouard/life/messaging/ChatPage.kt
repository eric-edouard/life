package com.ericedouard.life.messaging

import com.ericedouard.life.ui.NetworkMark

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.IconButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.ericedouard.life.App
import com.ericedouard.life.answers.RequestThreadItem
import com.ericedouard.life.cards.CardPage
import com.ericedouard.life.connector.OutOfReachReason
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.people.PersonPage
import com.ericedouard.life.shell.Page
import com.ericedouard.life.shell.PageFrame
import com.ericedouard.life.shell.ScrollingColumn
import com.ericedouard.life.shell.Tab
import com.ericedouard.life.shell.TabbedPages
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.LocalOpenLink
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.QuietNote
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** A chat, or a person's chats as one, at the newest or `around` a message. `name`: its row's, shown until it is read. */
data class ChatPage(val target: ChatTarget, val name: String?, val around: String? = null) : Page {
    override val tab get() = Tab.Messaging
    override val hidesTabs get() = false

    @Composable override fun Content(app: App) {
        val model = remember(target, around) { app.chats.page(target, around) }
        val activeTarget = model.effectiveTarget
        val row = app.chats.run { list.rows + archived.rows }.firstOrNull { it.target == activeTarget }
        val openLink = LocalOpenLink.current
        var hasOpened by rememberSaveable { mutableStateOf(false) }
        InFront(app, model) {
            if (!hasOpened || !model.isOpen) model.open(around)
            // Who a draft goes to is answered on a page over this one, and no chat change tells of it.
            else if (model.drafts.any { it.isRecipientGuessed }) model.refresh()
            // Whether it is still asked is on its card.
            if (model.drafts.any { it.isRecipientGuessed }) app.refresh()
            hasOpened = true
            // Not left to the poll, which may be held for most of a minute.
            while (model.problem != null) {
                delay(Chats.RETRY_MILLIS)
                model.refresh()
            }
        }
        DisposableEffect(model) {
            // Another tab, or a page over it, hides it without closing it.
            onDispose { if (!app.pages.hasChat(target, around)) model.close() }
        }
        val chat = model.chat
        val headerTitle = chat?.name ?: name ?: row?.name ?: "Chat"
        val headerPicture = chat?.picture ?: row?.picture
        val headerPartyKind = chat?.partyKind ?: row?.partyKind
        val headerIsGroup = chat?.isGroup ?: row?.isGroup ?: false
        LaunchedEffect(headerPicture) {
            val ids = headerPicture.ids
            if (ids.isNotEmpty()) app.chats.pictures.want(ids)
        }
        var isInfoOpen by rememberSaveable { mutableStateOf(false) }
        val headAction = remember(chat, activeTarget, name, row?.name) { chatHeadAction(chat, activeTarget, name ?: row?.name) }
        val openLinks = remember(chat) { chat?.let(::chatOpenLinks).orEmpty() }
        val about: Pair<String, () -> Unit>? = when (headAction) {
            is ChatHeadAction.OpenPerson -> "Open profile" to {
                app.pages.open(PersonPage(headAction.personRef, headAction.name, chatTarget = activeTarget))
            }
            ChatHeadAction.OpenChatInfo -> chat?.let { "Chat info" to { isInfoOpen = true } }
        }
        PageFrame(
            app, headerTitle, under = chat?.headerSubtitle(app.chats.typingIn(chat.chats)),
            about = about,
            titleFace = {
                ChatFace(headerTitle, headerPicture, headerPartyKind, networks = emptyList(), app.chats.pictures, isGroup = headerIsGroup, size = 34.dp)
            },
            actions = if (openLinks.isEmpty()) null else {
                {
                    openLinks.forEach { item ->
                        val safeUrl = item.open.openableUrl ?: return@forEach
                        IconButton(
                            onClick = { openLink(safeUrl) },
                            modifier = Modifier.semantics { contentDescription = item.open.label },
                        ) {
                            NetworkMark(item.network, Modifier.size(22.dp))
                        }
                    }
                }
            },
            field = { ChatComposer(app, model, row) },
        ) { padding -> ChatPageScreen(app, model, around, hasOpened, row, padding) }
        if (isInfoOpen && chat != null) ChatInfo(app, model, chat) { isInfoOpen = false }
    }
}

/** Whether a page of this chat is open, on top or not. */
internal fun TabbedPages.hasChat(target: ChatTarget, around: String? = null): Boolean = Tab.entries.any { tab ->
    stack(tab).any {
        val page = it.page as? ChatPage ?: return@any false
        page.target == target && (target.chat != null || target.person != null || page.around == around)
    }
}

/** Resolves a draft-ready notification tap through [DraftLanding], then replaces itself with its chat or card page. */
data class DraftLandingPage(val ref: String, val name: String? = null) : Page {
    @Composable override fun Content(app: App) {
        val scope = rememberCoroutineScope()
        val isOutOfReach by app.store.answers.isOutOfReach.collectAsStateWithLifecycle()
        val outOfReach = isOutOfReach || app.thread.outOfReachSince != null
        val landing = remember(ref) {
            DraftLanding<NotifiedDraft>(
                scope = scope,
                read = {
                    if (app.thread.page == null) app.thread.refresh()
                    val page = app.thread.page ?: throw LifeError.Unreachable
                    val activeRef = RequestThreadItem.latestRef(ref, page::card)
                    val ask = page.card(activeRef) ?: return@DraftLanding null
                    val card = ask.card ?: return@DraftLanding NotifiedDraft.Card
                    if (!ask.isAnswerable) NotifiedDraft.Card else NotifiedDraft.of(card)
                },
                whyOutOfReach = {
                    val reason = app.thread.outOfReachReason ?: app.store.answers.outOfReachReason.value
                    if (reason != null || app.thread.outOfReachSince != null || app.store.answers.isOutOfReach.value) {
                        if (app.hostUpdates.isUpdatingComputer) "Your computer is updating right now."
                        else (reason ?: OutOfReachReason.NotAnswering).pageLoadLine
                    } else null
                },
            )
        }
        DisposableEffect(landing) { onDispose { landing.cancel() } }
        val state by landing.state.collectAsStateWithLifecycle()
        LaunchedEffect(outOfReach) {
            if (!outOfReach) landing.noteReach()
        }
        LaunchedEffect(state) {
            val end = landing.end ?: return@LaunchedEffect
            if (app.pages.top.page != this@DraftLandingPage) return@LaunchedEffect
            when (end) {
                is NotifiedDraft.Chat -> {
                    app.pages.back()
                    app.pages.replace(ChatPage(ChatTarget(chat = end.ref), name = end.name))
                }
                NotifiedDraft.Card -> app.pages.replace(CardPage(ref))
            }
        }
        var showSpinner by remember(ref) { mutableStateOf(false) }
        LaunchedEffect(ref, state) {
            if (state is DraftLanding.State.Resolving) {
                delay(300L)
                showSpinner = true
            } else {
                showSpinner = false
            }
        }
        PageFrame(app, name?.takeIf { it.isNotBlank() } ?: "Draft") { padding ->
            ScrollingColumn(padding) {
                when (val current = state) {
                    is DraftLanding.State.OutOfReach -> {
                        QuietNote(current.why)
                        Pill("Try again", primary = false) {
                            scope.launch {
                                app.thread.refresh()
                                landing.noteReach()
                            }
                        }
                    }
                    else -> if (showSpinner) {
                        Box(Modifier.fillMaxWidth().padding(vertical = 24.dp), Alignment.Center) {
                            CircularProgressIndicator(
                                Modifier.size(20.dp).semantics { contentDescription = "Opening draft" },
                                color = Brand.current.muted,
                                strokeWidth = 2.dp,
                            )
                        }
                    }
                }
            }
        }
    }
}
