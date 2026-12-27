package com.ericedouard.life.search

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.input.setTextAndPlaceCursorAtEnd
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.TextButton
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.unit.dp
import com.ericedouard.life.App
import com.ericedouard.life.R
import com.ericedouard.life.answers.Party
import com.ericedouard.life.cards.hisClock
import com.ericedouard.life.evidence.EvidencePage
import com.ericedouard.life.matters.MatterPage
import com.ericedouard.life.matters.ProjectPage
import com.ericedouard.life.messaging.rowTime
import com.ericedouard.life.people.PersonPage
import com.ericedouard.life.search.PhoneSearchReply.Tier
import com.ericedouard.life.settings.SettingsFind
import com.ericedouard.life.settings.openSettings
import com.ericedouard.life.shell.PageFrame
import com.ericedouard.life.shell.READING_WIDTH
import com.ericedouard.life.shell.Tab
import com.ericedouard.life.thread.AskedFrom
import com.ericedouard.life.thread.EntryToShow
import com.ericedouard.life.thread.Jump
import com.ericedouard.life.ui.*
import java.time.Instant

@Composable
internal fun SearchRoute(app: App) {
    val store = app.store.search
    val words = store.field.text.toString().trim().take(500)
    val away = app.thread.outOfReachSince != null
    val directory = app.people.directory
    val hidden = app.hiddenInLife
    val people = remember(directory, hidden) {
        val excluded = hidden?.personRefs.orEmpty()
        directory.orEmpty().filterNot { it.ref in excluded }.associateBy { it.ref }
    }
    val settings = app.store.settingsModel.view
    fun search(retry: Boolean) {
        store.search(words, GlobalSearch.local(words, people.values.toList(), settings, app.thread.entries), away, retry)
    }
    LaunchedEffect(Unit) { store.loadHistory() }
    LaunchedEffect(Unit) { app.people.loadDirectory() }
    var wasAway by rememberSaveable { mutableStateOf(away) }
    LaunchedEffect(words, people, settings == null, away) {
        search(wasAway != away)
        wasAway = away
    }

    PageFrame(app, "Search", isRoot = true, field = { SearchField(app, store.field, Tab.Search) }) { padding ->
        val board = store.board
        val history = store.recents
        val recent = remember(history, hidden, settings) {
            history.copy(opened = history.opened.filter {
                when (it.kind) {
                    Kind.People -> it.ref !in hidden?.personRefs.orEmpty()
                    Kind.Matters -> it.ref !in hidden?.allHiddenMatterIDs.orEmpty()
                    Kind.Settings -> SettingsFind.all(settings, true).any { item -> item.searchID == it.ref && item.isBuilt }
                    else -> true
                }
            })
        }
        val pictures = (if (words.isEmpty()) recent.opened.map { it.ref } else board.finds.mapNotNull { it.personRef })
            .mapNotNull { people[it]?.picture?.id }.distinct()
        LaunchedEffect(pictures) { if (pictures.isNotEmpty()) app.chats.pictures.want(pictures) }
        val brand = Brand.current
        val focus = LocalFocusManager.current
        val clock = hisClock()
        val now = remember(board) { Instant.now() }
        val gutter = LocalDesign.current[DesignBasic.Gutter].dp
        val toastRoom = with(LocalDensity.current) { app.toasts.room.toDp() }
        val one = board.sections.firstOrNull { it.kind == store.selectedKind }
        fun open(find: Find) {
            focus.clearFocus()
            store.note(find)
            app.openFind(find)
        }
        Box(Modifier.fillMaxSize().padding(padding).padding(top = toastRoom), contentAlignment = Alignment.Center) {
            if (words != board.words) return@Box
            val before = if (words.isEmpty()) recent.opened.isEmpty() && recent.searched.isEmpty() else board.tokens.isEmpty()
            if (before) {
                Statement("Search your life", "People, projects, matters, mail, notes, photos and what was said out loud.")
                return@Box
            }
            Column(Modifier.widthIn(max = READING_WIDTH).fillMaxSize()) {
                if (board.sections.isNotEmpty()) {
                    LazyRow(
                        Modifier.fillMaxWidth().padding(top = 16.dp),
                        contentPadding = PaddingValues(horizontal = gutter),
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        item { Pill("All", one == null) { store.selectedKind = null } }
                        items(board.sections, key = { it.kind }) { Pill(it.kind.heading, one?.kind == it.kind) { store.selectedKind = it.kind } }
                    }
                }
                key(words, one?.kind) {
                    val list = rememberLazyListState()
                    LaunchedEffect(list.isScrollInProgress) { if (list.isScrollInProgress) focus.clearFocus() }
                    LazyColumn(
                        Modifier.fillMaxSize(), state = list,
                        contentPadding = PaddingValues(start = gutter, end = gutter, top = if (board.sections.isEmpty()) 16.dp else 0.dp, bottom = 16.dp),
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = if (words.isNotEmpty() && board.sections.isEmpty()) Arrangement.Center else Arrangement.Top,
                    ) {
                        if (words.isEmpty()) {
                            if (recent.opened.isNotEmpty()) item { Heading("Opened last", "Clear", store::clearHistory) }
                            items(recent.opened) { opened ->
                                val find = Find(opened.kind, opened.ref, opened.title, personRef = opened.ref)
                                val detail = if (find.kind == Kind.People) people[find.ref]?.line ?: "Person" else find.kind.heading.removeSuffix("s")
                                SearchRow(find.title, emptyList(), { open(find) }, detail = detail) {
                                    Mark(app, find, people[find.ref])
                                }
                            }
                            if (recent.searched.isNotEmpty()) item {
                                Heading("Searched last", "Clear".takeIf { recent.opened.isEmpty() }, store::clearHistory)
                            }
                            items(recent.searched) { query ->
                                Line(query, R.drawable.ic_search, brand.ink) { store.field.setTextAndPlaceCursorAtEnd(query) }
                            }
                            return@LazyColumn
                        }
                        for (section in one?.let { listOf(it) } ?: board.sections) {
                            item(section.kind.name) {
                                val more = one == null && section.finds.size > section.shown
                                Heading(section.kind.heading, if (more) "All ${section.finds.size}" else null) { store.selectedKind = section.kind }
                            }
                            items(if (one == null) section.finds.take(section.shown) else section.finds, key = { "${it.kind}:${it.id}" }) { find ->
                                Box(Modifier.animateItem(placementSpec = null, fadeOutSpec = null)) {
                                    SearchRow(find.title, board.tokens, { open(find) }, find.at?.let { clock.rowTime(it, now) }, find.detail) {
                                        Mark(app, find, people[find.personRef])
                                    }
                                }
                            }
                        }
                        item("status") {
                            when {
                                !board.isSettled -> Row(Modifier.arrival().padding(16.dp), verticalAlignment = Alignment.CenterVertically) {
                                    CircularProgressIndicator(Modifier.size(18.dp), color = brand.muted, strokeWidth = 2.dp)
                                    QuietNote(if (board.pending == setOf(Tier.DEEP)) "  Still looking in recordings" else "  Still looking")
                                }
                                board.isPhoneOnly -> {
                                    if (board.sections.isEmpty()) Statement("Nothing on this phone", "Your computer gave no answer.")
                                    else QuietNote("Only results from this phone.")
                                    if (!away) Pill("Try again", false) { search(true) }
                                }
                                !board.isWhole -> {
                                    if (board.sections.isEmpty()) Statement("Couldn’t look everywhere", board.missed())
                                    else QuietNote(board.missed())
                                    Pill("Try again", false) { search(true) }
                                }
                                board.nothingFound -> Statement("Nothing found", "Not in your mail, notes, photos or recordings.")
                            }
                        }
                        if (board.isSettled && !board.isPhoneOnly) item("ends") {
                            Line("Ask Life “$words”", R.drawable.ic_mark, brand.ai) {
                                if (app.thread.outOfReachSince == null) {
                                    store.note()
                                    app.pages.closeAll(Tab.Life)
                                    app.thread.ask(words, AskedFrom(tab = "life"))
                                }
                            }
                            Line("Search your chats for “$words”", R.drawable.ic_chat, brand.ink) {
                                store.note()
                                store.chats.setTextAndPlaceCursorAtEnd(words)
                                app.pages.closeAll(Tab.Messaging)
                            }
                        }
                    }
                }
            }
        }
    }
}

private fun SearchBoard.missed(): String {
    val places = buildList {
        if (Tier.FAST in failed) addAll(listOf("matters", "projects", "your screen"))
        if (Tier.MEMORY in failed || Tier.MEANING in failed) addAll(listOf("mail", "notes", "photos"))
        if (Tier.DEEP in failed) add("recordings")
    }
    val named = if (places.size < 2) places.joinToString() else places.dropLast(1).joinToString() + " and " + places.last()
    return (listOfNotNull("No answer from $named.".takeIf { places.isNotEmpty() }) + notices).joinToString(" ")
}

private fun App.openFind(find: Find) {
    when (find.kind) {
        Kind.People -> pages.open(PersonPage(find.ref, find.title))
        Kind.Matters -> pages.open(MatterPage(find.ref, find.title))
        Kind.Projects -> pages.open(ProjectPage(find.ref, find.title))
        Kind.Settings -> {
            val view = store.settingsModel.view
            SettingsFind.all(view, true).firstOrNull { it.searchID == find.ref && it.isBuilt }?.openingIn(view)?.let(::openSettings)
        }
        Kind.AskedLife -> {
            pages.closeAll(Tab.Life)
            if (find.entry != null) {
                entryToShow = EntryToShow(find.entry, thread.pagesRead)
                refresh()
            } else thread.go(Jump.Target.Row(find.ref))
        }
        else -> pages.open(EvidencePage(find.ref))
    }
}

@Composable
private fun Mark(app: App, find: Find, person: Party?) {
    if (find.kind == Kind.People || (find.kind == Kind.Mail && find.who != null)) {
        SearchChatFace(person?.name ?: find.who?.removePrefix("To ") ?: find.title,
            person?.kind == Party.Kind.ORGANIZATION, person?.picture?.id?.let(app.chats.pictures::get),
            if (find.kind == Kind.Mail) listOf("mail") else emptyList())
    } else SearchMark(when (find.kind) {
        Kind.Matters -> R.drawable.ic_chat
        Kind.Projects -> R.drawable.ic_archive
        Kind.Mail -> R.drawable.ic_mail
        Kind.Settings -> R.drawable.ic_settings
        Kind.AskedLife -> R.drawable.ic_mark
        Kind.Screen -> R.drawable.ic_computer
        Kind.Photos -> R.drawable.ic_photo
        Kind.SaidAloud -> R.drawable.ic_wave
        else -> R.drawable.ic_doc
    })
}

@Composable
private fun Heading(title: String, action: String?, tap: () -> Unit) {
    Row(Modifier.fillMaxWidth().heightIn(min = 48.dp), verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.weight(1f)) { SectionHeading(title) }
        if (action != null) TextButton(tap) { BasicText(action, style = body(Brand.current.ai)) }
    }
}

@Composable
private fun Line(words: String, mark: Int, ink: Color, tap: () -> Unit) {
    Row(Modifier.fillMaxWidth().heightIn(min = 48.dp).clickable(onClick = tap), verticalAlignment = Alignment.CenterVertically) {
        Icon(painterResource(mark), null, Modifier.padding(12.dp).size(20.dp), tint = ink)
        BasicText(words, Modifier.padding(start = 12.dp), style = body(ink))
    }
}

// Only draw the incoming statement. No exit layer or tap handler can cover a new result.
@Composable
private fun Modifier.arrival(): Modifier {
    val opacity = remember { Animatable(0f) }
    LaunchedEffect(opacity) { opacity.animateTo(1f, tween(150)) }
    return graphicsLayer { alpha = opacity.value }
}

@Composable
private fun Statement(title: String, detail: String) {
    Column(Modifier.arrival().padding(24.dp), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(8.dp)) {
        SectionHeading(title)
        BasicText(detail, style = body(Brand.current.muted).copy(textAlign = androidx.compose.ui.text.style.TextAlign.Center))
    }
}
