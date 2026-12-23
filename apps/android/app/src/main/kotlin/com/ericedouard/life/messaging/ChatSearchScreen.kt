package com.ericedouard.life.messaging

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.input.TextFieldLineLimits
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.foundation.text.input.clearText
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextField
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import com.ericedouard.life.App
import com.ericedouard.life.R
import com.ericedouard.life.cards.hisClock
import com.ericedouard.life.connector.ChatSearch
import com.ericedouard.life.connector.ChatTarget
import com.ericedouard.life.settings.fieldColors
import com.ericedouard.life.shell.READING_WIDTH
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.DesignBasic
import com.ericedouard.life.ui.LocalDesign
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.QuietNote
import com.ericedouard.life.ui.heading
import com.ericedouard.life.ui.isLargeText
import com.ericedouard.life.ui.small
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.launch
import java.time.Instant

/** The words he searches his chats for, over the list. Back takes them away before it leaves the tab. */
@Composable
internal fun ChatSearchField(app: App, words: TextFieldState) {
    val brand = Brand.current
    val keyboard = LocalSoftwareKeyboardController.current
    BackHandler(words.text.isNotEmpty() && app.pages.top.page == null) { words.clearText() }
    TextField(
        words,
        Modifier.widthIn(max = READING_WIDTH).fillMaxWidth().padding(horizontal = LocalDesign.current[DesignBasic.Gutter].dp, vertical = 4.dp)
            .semantics { contentDescription = PROMPT },
        placeholder = { Text(PROMPT, maxLines = 1, overflow = TextOverflow.Ellipsis) },
        leadingIcon = { Icon(painterResource(R.drawable.ic_search), contentDescription = null, tint = brand.muted) },
        trailingIcon = if (words.text.isEmpty()) null else {
            { IconButton({ words.clearText() }) { Icon(painterResource(R.drawable.ic_close), contentDescription = "Clear the search", tint = brand.muted) } }
        },
        lineLimits = TextFieldLineLimits.SingleLine, keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search), onKeyboardAction = { keyboard?.hide() },
        shape = RoundedCornerShape(Brand.panel), colors = fieldColors(),
    )
}

private const val PROMPT = "Search chats and messages"

/** What his words found: the chats named like them, then the messages holding them, older ones read as he nears the end.
 * A message opens its own chat around it. What was found stays when the computer goes out of reach. */
@Composable
internal fun ChatSearchResults(app: App, padding: PaddingValues) {
    val search = app.chats.search
    val scope = rememberCoroutineScope()
    val state = rememberLazyListState()
    val keyboard = LocalSoftwareKeyboardController.current
    val clock = hisClock()
    val line = Modifier.widthIn(max = READING_WIDTH).fillMaxWidth().padding(horizontal = LocalDesign.current[DesignBasic.Gutter].dp)
    LaunchedEffect(state) { snapshotFlow { state.isScrollInProgress }.collect { if (it) keyboard?.hide() } }
    LaunchedEffect(state, search) {
        snapshotFlow {
            val last = search.hits.takeLast(FROM_END).map { it.message.id }.toSet()
            search.earlier.takeIf { !search.isEarlierMissing && state.layoutInfo.visibleItemsInfo.any { it.key in last } }
        }.filterNotNull().collect { search.readEarlier() }
    }
    LaunchedEffect(search) {
        snapshotFlow { (search.chats + search.hits.map { it.chat }).flatMap { it.picture.ids }.distinct() }.collect { if (it.isNotEmpty()) app.chats.pictures.want(it) }
    }
    LazyColumn(Modifier.fillMaxSize(), state, contentPadding = PaddingValues(bottom = padding.calculateBottomPadding()), horizontalAlignment = Alignment.CenterHorizontally) {
        if (search.chats.isNotEmpty()) {
            section("Chats", line)
            items(search.chats, key = { it.ref }) { chat ->
                FoundRow(chat, time = null, AnnotatedString(networkName(chat.source)), app.chats.pictures, line) { app.pages.open(ChatPage(search.target(chat), chat.name)) }
            }
        }
        if (search.hits.isNotEmpty()) {
            section("Messages", line)
            items(search.hits, key = { it.message.id }) { hit ->
                FoundRow(hit.chat, clock.rowTime(hit.message.at, Instant.now()), wordsOf(hit), app.chats.pictures, line) {
                    app.pages.open(ChatPage(ChatTarget(chat = hit.chat.ref), hit.chat.name, around = hit.message.id))
                }
            }
        }
        when {
            search.isAnswered -> {
                if (search.chats.isEmpty() && search.hits.isEmpty()) item("nothing") {
                    Empty("Nothing found for “${search.query}”", "Search finds words in messages and chat names", line, R.drawable.ic_search)
                }
                if (search.isReadingEarlier) item("reading") { Reading() }
                if (search.isEarlierMissing) item("missing") {
                    NotRead("Older messages couldn’t be read.", line) { scope.launch { search.readEarlier(isAsked = true) } }
                }
            }
            app.thread.outOfReachSince != null -> item("paused") { Empty("Search paused", "Results will appear when you reconnect", line, R.drawable.ic_search) }
            search.problem != null -> item("failed") { NotRead(search.problem.orEmpty(), line) { scope.launch { search.search() } } }
            else -> item("reading") { Reading() }
        }
    }
}

/** This near its end, the next page is read. */
private const val FROM_END = 5

private fun LazyListScope.section(title: String, modifier: Modifier) = item(title) {
    BasicText(title, modifier.padding(top = 12.dp, bottom = 4.dp).semantics { heading() }, style = small(Brand.current.muted))
}

@Composable
private fun Reading() = CircularProgressIndicator(Modifier.padding(16.dp).size(24.dp).semantics { contentDescription = "Searching" }, color = Brand.current.muted)

@Composable
private fun NotRead(why: String, modifier: Modifier, again: () -> Unit) = Column(modifier.padding(vertical = 12.dp), Arrangement.spacedBy(12.dp)) {
    QuietNote(why)
    Pill("Try again", primary = false, onClick = again)
}

/** "Rui: the words around the **match**"; a 1:1's writer is its chat's own name, said once. */
@Composable
private fun wordsOf(hit: ChatSearch.Hit): AnnotatedString {
    val match = SpanStyle(Brand.current.ink, fontWeight = FontWeight.SemiBold)
    return buildAnnotatedString {
        hit.writer?.let { append("$it: ") }
        runsOf(hit.message.snippet).forEach { (words, isMatch) -> if (isMatch) withStyle(match) { append(words) } else append(words) }
    }
}

internal val ChatSearch.Hit.writer: String? get() = if (message.fromMe) "You" else message.senderName.takeIf { it != chat.name }

/** One answer, as the list's row it opens: its chat's face and name, over the network or the words found. */
@Composable
private fun FoundRow(chat: ChatSearch.Chat, time: String?, words: AnnotatedString, pictures: ChatPictures, modifier: Modifier, open: () -> Unit) {
    val brand = Brand.current
    val isLarge = isLargeText
    Row(
        modifier.clickable(role = Role.Button, onClick = open).padding(vertical = 10.dp), Arrangement.spacedBy(12.dp),
        if (time == null) Alignment.CenterVertically else Alignment.Top,
    ) {
        ChatFace(chat.name, chat.picture, chat.partyKind, listOf(chat.source), pictures)
        Column(Modifier.weight(1f), Arrangement.spacedBy(2.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                BasicText(
                    chat.name, Modifier.weight(1f), maxLines = if (isLarge) 2 else 1, overflow = TextOverflow.Ellipsis,
                    style = heading(brand.ink).copy(fontWeight = FontWeight.Normal),
                )
                if (time != null && !isLarge) BasicText(time, Modifier.padding(start = 6.dp), style = small(brand.muted))
            }
            if (time != null && isLarge) BasicText(time, style = small(brand.muted))
            BasicText(words, maxLines = if (isLarge) 4 else 2, overflow = TextOverflow.Ellipsis, style = small(brand.muted))
        }
    }
}
