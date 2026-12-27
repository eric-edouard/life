package com.ericedouard.life.search

import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.FilledIconButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.ericedouard.life.R
import com.ericedouard.life.answers.HisClock
import com.ericedouard.life.answers.Party
import com.ericedouard.life.answers.wireInstant
import com.ericedouard.life.messaging.ChatRow
import com.ericedouard.life.messaging.networks
import com.ericedouard.life.messaging.previewLine
import com.ericedouard.life.messaging.rowTime
import com.ericedouard.life.settings.SettingsFind
import com.ericedouard.life.settings.SettingsView
import com.ericedouard.life.shell.READING_WIDTH
import com.ericedouard.life.shell.Tab
import com.ericedouard.life.thread.ThreadEntry
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.DesignBasic
import com.ericedouard.life.ui.Face
import com.ericedouard.life.ui.LocalDesign
import com.ericedouard.life.ui.MIN_TOUCH_TARGET_DP
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.heading
import com.ericedouard.life.ui.isReducedMotion
import com.ericedouard.life.ui.small
import kotlinx.coroutines.delay
import java.time.Instant

/**
 * Global search body (ported from iOS `SearchPage.swift`): on-device matches appear as he types,
 * computer matches (messages, Life's answers, spoken transcripts) follow from `store`, and
 * "Ask Life" is always last so whatever a word can't find, Life can.
 */
@Composable
fun SearchScreen(
    origin: Tab,
    query: String,
    store: SearchStore,
    people: List<Party>,
    chats: List<ChatRow>,
    pictureOf: (String) -> ImageBitmap?,
    wantPictures: suspend (List<String>) -> Unit,
    settingsView: SettingsView?,
    threadEntries: List<ThreadEntry>,
    isOutOfReach: Boolean,
    isUpdatingComputer: Boolean = false,
    clock: HisClock,
    padding: PaddingValues,
    onLoadPeopleIfNeeded: suspend () -> Unit,
    onOpenPerson: (Party) -> Unit,
    onOpenChat: (ChatRow) -> Unit,
    onOpenMessage: (ChatMessageSearchReply.Hit) -> Unit,
    onOpenTurn: (SearchTurn) -> Unit,
    onOpenScreen: (PhoneSearchHit) -> Unit,
    onOpenTranscript: (PhoneSearchHit) -> Unit,
    onOpenSetting: (SettingsFind) -> Unit,
    onAskLife: (String) -> Unit,
) {
    val words = query.trim()
    val focusManager = LocalFocusManager.current
    val now by produceState(Instant.now()) {
        while (true) {
            delay(60_000)
            value = Instant.now()
        }
    }

    LaunchedEffect(Unit) { onLoadPeopleIfNeeded() }
    LaunchedEffect(words, isOutOfReach) {
        if (!isOutOfReach && store.hasFailed && words.isNotEmpty()) {
            store.update(query, isOutOfReach = false, isRetry = true)
        } else {
            store.update(query, isOutOfReach = isOutOfReach)
        }
    }

    val local = remember(words, origin, people, chats, settingsView, threadEntries) {
        if (words.isEmpty()) LocalFound.EMPTY
        else GlobalSearch.searchLocal(words, origin, people, chats, settingsView, threadEntries)
    }
    val turns = remember(local.heldTurns, store.turns) { GlobalSearch.mergeTurns(local.heldTurns, store.turns) }
    val transcripts = remember(store.transcripts) { store.transcripts.filter { it.conversationId != null } }

    val pictureIds = remember(local.people, local.chats, store.messages) {
        buildList {
            local.people.mapNotNullTo(this) { it.picture?.id }
            local.chats.mapNotNullTo(this) { it.picture?.oneID }
            store.messages.mapNotNullTo(this) { it.chat.picture?.id }
        }.distinct()
    }
    LaunchedEffect(pictureIds) {
        if (pictureIds.isNotEmpty()) wantPictures(pictureIds)
    }

    if (words.isEmpty()) {
        SearchEmptyState(
            modifier = Modifier.fillMaxSize().padding(padding),
            onDismissKeyboard = { focusManager.clearFocus() },
        )
        return
    }

    val isEmpty = local.people.isEmpty() &&
        local.chats.isEmpty() &&
        store.messages.isEmpty() &&
        turns.isEmpty() &&
        store.screen.isEmpty() &&
        transcripts.isEmpty() &&
        local.settings.isEmpty()
    val brand = Brand.current
    val gutter = LocalDesign.current[DesignBasic.Gutter].dp
    val rowWidth = Modifier.widthIn(max = READING_WIDTH).fillMaxWidth().padding(horizontal = gutter)
    val sections = remember(origin) { GlobalSearch.sectionOrder(origin) }

    LazyColumn(
        Modifier.fillMaxSize(),
        contentPadding = PaddingValues(
            top = padding.calculateTopPadding() + 4.dp,
            bottom = padding.calculateBottomPadding() + 16.dp,
        ),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        for (kind in sections) {
            when (kind) {
                GlobalSearch.SectionKind.People -> if (local.people.isNotEmpty()) {
                    item("head-people") { SearchSectionTitle("People", rowWidth) }
                    items(local.people, key = { "person-${it.ref}" }) { party ->
                        Box(rowWidth) {
                            SearchRow(
                                title = party.name,
                                detail = party.line,
                                tokens = local.tokens,
                                onClick = { onOpenPerson(party) },
                            ) {
                                Face(
                                    name = party.name,
                                    isOrganization = party.kind == Party.Kind.ORGANIZATION,
                                    picture = party.picture?.id?.let(pictureOf),
                                    size = 44.dp,
                                )
                            }
                        }
                    }
                }
                GlobalSearch.SectionKind.Chats -> if (local.chats.isNotEmpty()) {
                    item("head-chats") { SearchSectionTitle("Chats", rowWidth) }
                    items(local.chats, key = { "chat-${it.key}" }) { row ->
                        val detail = row.draft?.let { "Draft: ${it.preview}" } ?: row.previewLine
                        Box(rowWidth) {
                            SearchRow(
                                title = row.name,
                                time = clock.rowTime(row.last.at, now),
                                detail = detail,
                                tokens = local.tokens,
                                onClick = { onOpenChat(row) },
                            ) {
                                SearchChatFace(
                                    name = row.name,
                                    isOrganization = !row.isGroup && row.partyKind == "organization",
                                    picture = row.picture?.oneID?.let(pictureOf),
                                    networks = row.networks,
                                )
                            }
                        }
                    }
                }
                GlobalSearch.SectionKind.Messages -> if (store.messages.isNotEmpty()) {
                    item("head-messages") { SearchSectionTitle("Messages", rowWidth) }
                    items(store.messages, key = { "msg-${it.message.id}" }) { hit ->
                        val who = if (hit.message.fromMe) {
                            "You"
                        } else {
                            hit.message.senderName?.takeIf { it != hit.chat.name }
                        }
                        val snippet = GlobalSearch.excerpt(GlobalSearch.plainSnippet(hit.message.snippet), local.tokens)
                        val detail = who?.let { "$it: $snippet" } ?: snippet
                        val time = wireInstant(hit.message.at)?.let { clock.rowTime(it, now) }
                        Box(rowWidth) {
                            SearchRow(
                                title = hit.chat.name,
                                time = time,
                                detail = detail,
                                tokens = local.tokens,
                                onClick = { onOpenMessage(hit) },
                            ) {
                                SearchChatFace(
                                    name = hit.chat.name,
                                    isOrganization = hit.chat.partyKind == Party.Kind.ORGANIZATION,
                                    picture = hit.chat.picture?.id?.let(pictureOf),
                                    networks = listOf(hit.chat.source),
                                )
                            }
                        }
                    }
                }
                GlobalSearch.SectionKind.Life -> if (turns.isNotEmpty()) {
                    item("head-life") { SearchSectionTitle("Asked Life", rowWidth) }
                    items(turns, key = { "turn-${it.id}" }) { turn ->
                        Box(rowWidth) {
                            SearchRow(
                                title = turn.title,
                                time = turn.at?.let { clock.rowTime(it, now) },
                                detail = turn.detail,
                                tokens = local.tokens,
                                onClick = { onOpenTurn(turn) },
                            ) { SearchMark(R.drawable.ic_mark) }
                        }
                    }
                }
                GlobalSearch.SectionKind.Screen -> if (store.screen.isNotEmpty()) {
                    item("head-screen") { SearchSectionTitle("On your screen", rowWidth) }
                    items(store.screen, key = { "screen-${it.id}" }) { hit ->
                        val time = wireInstant(hit.at)?.let { clock.rowTime(it, now) }
                        Box(rowWidth) {
                            SearchRow(
                                title = hit.title,
                                time = time,
                                detail = GlobalSearch.excerpt(hit.snippet, local.tokens),
                                tokens = local.tokens,
                                onClick = { onOpenScreen(hit) },
                            ) { SearchMark(R.drawable.ic_computer) }
                        }
                    }
                }
                GlobalSearch.SectionKind.Transcripts -> if (transcripts.isNotEmpty()) {
                    item("head-transcripts") { SearchSectionTitle("Said aloud", rowWidth) }
                    items(transcripts, key = { "tx-${it.id}" }) { hit ->
                        val title = hit.title.replace(" · Pendant", "")
                        val time = wireInstant(hit.at)?.let { clock.rowTime(it, now) }
                        Box(rowWidth) {
                            SearchRow(
                                title = title,
                                time = time,
                                detail = GlobalSearch.excerpt(hit.snippet, local.tokens),
                                tokens = local.tokens,
                                onClick = { onOpenTranscript(hit) },
                            ) { SearchMark(R.drawable.ic_wave) }
                        }
                    }
                }
                GlobalSearch.SectionKind.Settings -> if (local.settings.isNotEmpty()) {
                    item("head-settings") { SearchSectionTitle("Settings", rowWidth) }
                    items(local.settings, key = { "setting-${it.key ?: it.title}" }) { item ->
                        Box(rowWidth) {
                            SearchRow(
                                title = item.title,
                                detail = item.detail?.takeIf { it != item.title },
                                tokens = local.tokens,
                                onClick = { onOpenSetting(item) },
                            ) { SearchMark(R.drawable.ic_settings) }
                        }
                    }
                }
            }
        }

        if (isEmpty && !store.isSearching) {
            item("nothing-found") {
                Column(
                    rowWidth.padding(vertical = 32.dp).semantics(mergeDescendants = true) {},
                    verticalArrangement = Arrangement.spacedBy(6.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                ) {
                    Icon(
                        painterResource(R.drawable.ic_search),
                        contentDescription = null,
                        Modifier.size(28.dp),
                        tint = brand.muted,
                    )
                    BasicText("Nothing found", style = heading(brand.ink))
                    BasicText(
                        "Try another word, or ask Life",
                        style = small(brand.muted).copy(textAlign = TextAlign.Center),
                    )
                }
            }
        }

        item("ask-life") {
            AskLifeRow(
                words = words,
                enabled = !isOutOfReach,
                modifier = rowWidth,
                onClick = { onAskLife(words) },
            )
        }

        if (store.isSearching) {
            item("searching") {
                Box(
                    rowWidth.heightIn(min = MIN_TOUCH_TARGET_DP.dp).padding(vertical = 8.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    CircularProgressIndicator(
                        Modifier.size(18.dp).semantics { contentDescription = "Searching" },
                        color = brand.muted,
                        strokeWidth = 2.dp,
                    )
                }
            }
        }

        val notes = if (store.hasFailed) {
            listOf(
                if (isUpdatingComputer) "Your computer is updating. This is what this phone holds."
                else "Your computer isn’t answering. This is what this phone holds."
            )
        } else {
            store.notices
        }
        items(notes, key = { "note-$it" }) { note ->
            BasicText(
                note,
                rowWidth.padding(vertical = 6.dp),
                style = small(brand.muted),
            )
        }
    }
}

/** Bottom search composer matching `AskField`'s pill look and touch targets. */
@Composable
fun SearchComposerBar(
    origin: Tab,
    query: String,
    onQueryChange: (String) -> Unit,
    isOutOfReach: Boolean,
    onAskLife: (String) -> Unit,
) {
    val brand = Brand.current
    val focusRequester = remember { FocusRequester() }
    val prompt = if (origin == Tab.Messaging) "Search chats and Life" else "Search Life"
    val trimmed = query.trim()

    LaunchedEffect(Unit) {
        delay(200)
        runCatching { focusRequester.requestFocus() }
    }

    Box(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 8.dp)) {
        Row(
            Modifier
                .fillMaxWidth()
                .background(brand.tint, RoundedCornerShape(Brand.panel))
                .padding(horizontal = 4.dp),
            horizontalArrangement = Arrangement.spacedBy(4.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Box(Modifier.size(MIN_TOUCH_TARGET_DP.dp), contentAlignment = Alignment.Center) {
                Icon(
                    painterResource(R.drawable.ic_search),
                    contentDescription = null,
                    Modifier.size(20.dp),
                    tint = brand.muted,
                )
            }
            Box(Modifier.weight(1f).padding(vertical = 14.dp)) {
                if (query.isEmpty()) {
                    BasicText(prompt, style = body(brand.muted), maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
                BasicTextField(
                    value = query,
                    onValueChange = onQueryChange,
                    modifier = Modifier
                        .fillMaxWidth()
                        .focusRequester(focusRequester)
                        .semantics { contentDescription = prompt },
                    singleLine = true,
                    textStyle = body(brand.ink),
                    cursorBrush = SolidColor(brand.ink),
                    keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                    keyboardActions = KeyboardActions(onSearch = {
                        if (trimmed.isNotEmpty() && !isOutOfReach) onAskLife(trimmed)
                    }),
                )
            }
            if (query.isNotEmpty()) {
                IconButton({ onQueryChange("") }) {
                    Icon(painterResource(R.drawable.ic_close), contentDescription = "Clear search", tint = brand.muted)
                }
            }
            FilledIconButton(
                onClick = { if (trimmed.isNotEmpty() && !isOutOfReach) onAskLife(trimmed) },
                modifier = Modifier.padding(vertical = 2.dp),
                enabled = trimmed.isNotEmpty() && !isOutOfReach,
            ) {
                Icon(painterResource(R.drawable.ic_send), contentDescription = "Ask Life")
            }
        }
    }
}

@Composable
private fun SearchSectionTitle(title: String, modifier: Modifier) {
    BasicText(
        title,
        modifier.padding(top = 14.dp, bottom = 4.dp).semantics { heading() },
        style = small(Brand.current.muted).copy(fontWeight = FontWeight.SemiBold),
    )
}

@Composable
private fun AskLifeRow(words: String, enabled: Boolean, modifier: Modifier, onClick: () -> Unit) {
    val brand = Brand.current
    Row(
        modifier
            .heightIn(min = MIN_TOUCH_TARGET_DP.dp)
            .alpha(if (enabled) 1f else 0.4f)
            .clickable(enabled = enabled, role = Role.Button, onClick = onClick)
            .padding(vertical = 12.dp)
            .semantics(mergeDescendants = true) {},
        horizontalArrangement = Arrangement.spacedBy(12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        SearchMark(R.drawable.ic_mark)
        BasicText(
            "Ask Life “$words” ↗",
            Modifier.weight(1f),
            maxLines = 2,
            overflow = TextOverflow.Ellipsis,
            style = body(brand.ai).copy(fontWeight = FontWeight.Medium),
        )
    }
}

private val EMPTY_HINTS = listOf(
    "People & organizations",
    "Messages across your apps",
    "What you asked Life",
    "Moments said aloud",
    "Any setting",
)

@Composable
private fun SearchEmptyState(modifier: Modifier, onDismissKeyboard: () -> Unit) {
    val brand = Brand.current
    val reducedMotion = isReducedMotion
    var hintIndex by remember { mutableIntStateOf(0) }
    var visible by remember { mutableStateOf(true) }
    val alpha by animateFloatAsState(if (visible) 1f else 0f, animationSpec = tween(200), label = "hint")

    LaunchedEffect(reducedMotion) {
        if (reducedMotion) return@LaunchedEffect
        while (true) {
            delay(2_600)
            visible = false
            delay(200)
            hintIndex = (hintIndex + 1) % EMPTY_HINTS.size
            visible = true
        }
    }

    Box(
        modifier.clickable(
            interactionSource = remember { MutableInteractionSource() },
            indication = null,
            onClick = onDismissKeyboard,
        ),
        contentAlignment = Alignment.Center,
    ) {
        Column(
            Modifier.padding(horizontal = 24.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            Icon(
                painterResource(R.drawable.ic_search),
                contentDescription = null,
                Modifier.size(28.dp),
                tint = brand.muted,
            )
            BasicText("Search your life", style = heading(brand.ink))
            BasicText(
                EMPTY_HINTS[hintIndex],
                Modifier.alpha(alpha),
                style = body(brand.muted).copy(textAlign = TextAlign.Center),
            )
        }
    }
}
