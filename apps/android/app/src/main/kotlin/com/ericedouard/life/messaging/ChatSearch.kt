package com.ericedouard.life.messaging

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.ericedouard.life.answers.Party
import com.ericedouard.life.answers.wireInstant
import com.ericedouard.life.cards.hisClock
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.search.*
import com.ericedouard.life.shell.READING_WIDTH
import com.ericedouard.life.shell.TabbedPages
import com.ericedouard.life.ui.*
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import java.time.Instant

/** Messaging owns both chat names and individual messages, including words carried over from Search. */
@Composable
internal fun ChatSearch(api: () -> LifeAPI?, chatList: Chats, pages: TabbedPages, words: String, padding: PaddingValues) {
    var reply by remember { mutableStateOf<ChatMessageSearchReply?>(null) }
    var failed by remember { mutableStateOf(false) }
    var attempt by remember { mutableIntStateOf(0) }
    var answered by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(words, attempt) {
        failed = false
        answered = null
        delay(180)
        try {
            reply = api()?.searchChatMessages(words)
            failed = reply == null
            answered = words
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            reply = null
            failed = true
        }
    }
    val tokens = GlobalSearch.tokens(words)
    val local = chatList.list.rows.filter { it.target != null && GlobalSearch.matches(it.name, tokens) }
    // What was found for the letters before stays while it still matches, until these ones are answered.
    fun stillMatches(text: String) = answered == words || GlobalSearch.matches(text, tokens)
    val chats = reply?.chats.orEmpty().filter { chat -> stillMatches(chat.name) && ChatRef.parse(chat.ref) != null && local.none { it.ref == chat.ref } }
    val hits = reply?.hits.orEmpty().filter {
        ChatRef.parse(it.chat.ref) != null && stillMatches("${it.chat.name} ${GlobalSearch.plainSnippet(it.message.snippet)}")
    }
    val clock = hisClock()
    val now = remember { Instant.now() }
    val pictures = chatList.pictures
    LaunchedEffect(reply) {
        val ids = (chats + hits.map { it.chat }).mapNotNull { it.picture?.id }.distinct()
        if (ids.isNotEmpty()) pictures.want(ids)
    }
    Box(Modifier.fillMaxSize().padding(padding), contentAlignment = Alignment.TopCenter) {
        LazyColumn(Modifier.widthIn(max = READING_WIDTH).fillMaxSize(), contentPadding = PaddingValues(16.dp),
            horizontalAlignment = Alignment.CenterHorizontally) {
            if (local.isNotEmpty() || chats.isNotEmpty()) item { SectionHeading("Chats") }
            items(local) { row ->
                SearchRow(row.name, tokens, { row.target?.let { pages.open(ChatPage(it, row.name)) } }, detail = row.previewLine) {
                    SearchChatFace(row.name, row.partyKind == "organization", row.picture?.oneID?.let(pictures::get), row.networks)
                }
            }
            items(chats) { chat ->
                SearchRow(chat.name, tokens, { pages.open(ChatPage(ChatTarget(chat = chat.ref), chat.name)) }) {
                    SearchChatFace(chat.name, chat.partyKind == Party.Kind.ORGANIZATION, chat.picture?.id?.let(pictures::get), listOf(chat.source))
                }
            }
            if (hits.isNotEmpty()) item { SectionHeading("Messages") }
            items(hits) { (chat, message) ->
                val who = if (message.fromMe) "You" else message.senderName?.takeUnless { it == chat.name }
                val snippet = GlobalSearch.excerpt(GlobalSearch.plainSnippet(message.snippet), tokens)
                SearchRow(chat.name, tokens, {
                    pages.open(ChatPage(ChatTarget(chat = chat.ref), chat.name, around = message.id))
                }, wireInstant(message.at)?.let { clock.rowTime(it, now) }, who?.let { "$it: $snippet" } ?: snippet) {
                    SearchChatFace(chat.name, chat.partyKind == Party.Kind.ORGANIZATION, chat.picture?.id?.let(pictures::get), listOf(chat.source))
                }
            }
            item {
                when {
                    failed -> {
                        QuietNote("Couldn’t search your chats.")
                        Pill("Try again", false) { attempt++ }
                    }
                    answered != words -> CircularProgressIndicator(color = Brand.current.muted)
                    local.isEmpty() && chats.isEmpty() && hits.isEmpty() -> QuietNote("Nothing found")
                    else -> Unit
                }
            }
        }
    }
}
