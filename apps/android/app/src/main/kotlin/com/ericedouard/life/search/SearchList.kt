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
import com.ericedouard.life.R
import com.ericedouard.life.answers.Party
import com.ericedouard.life.cards.hisClock
import com.ericedouard.life.messaging.ChatPictures
import com.ericedouard.life.messaging.rowTime
import com.ericedouard.life.people.People
import com.ericedouard.life.search.PhoneSearchReply.Tier
import com.ericedouard.life.settings.HiddenInLife
import com.ericedouard.life.settings.hub.SettingsFind
import com.ericedouard.life.settings.SettingsView
import com.ericedouard.life.shell.READING_WIDTH
import com.ericedouard.life.thread.ThreadModel
import com.ericedouard.life.toasts.Toasts
import com.ericedouard.life.ui.*
import java.time.Instant

@Composable
internal fun SearchList(
    lockedCodes: @Composable (String) -> Unit,
    store: SearchStore, thread: ThreadModel, contacts: People, hidden: HiddenInLife?, settings: SettingsView?, pictures: ChatPictures,
    toasts: Toasts,
    padding: PaddingValues,
    pendantPlace: com.ericedouard.life.pendant.ReportedPendant.Place,
    open: (Find) -> Unit,
    ask: (String) -> Unit,
    searchChats: (String) -> Unit,
) {
    val typed = store.field.text.toString().trim().take(500)
    val away = thread.outOfReachSince != null
    val directory = contacts.directory
    val people = remember(directory, hidden) {
        val excluded = hidden?.personRefs.orEmpty()
        directory.orEmpty().filterNot { it.ref in excluded }.associateBy { it.ref }
    }
    var directoryReads by remember { mutableIntStateOf(0) }
    var hasNoDirectory by remember { mutableStateOf(false) }
    val directoryIs = if (directory != null) Directory.Here else if (hasNoDirectory || away) Directory.Missing else Directory.Awaited
    // What is up stays until this phone's own is looked through: his typing never waits for it.
    fun search(retry: Boolean) {
        val entries = thread.entries.toList()
        store.search(typed, away, retry, directoryIs) { words, turns -> GlobalSearch.held(words, people.values, settings, entries, turns, pendantPlace) }
    }
    fun tryAgain() {
        if (directory == null) directoryReads += 1
        search(true)
    }
    LaunchedEffect(Unit) {
        store.loadHistory()
        // Someone new since the last time is found too.
        if (contacts.directory != null) contacts.loadDirectory()
    }
    LaunchedEffect(directory == null, away, directoryReads) {
        hasNoDirectory = false
        if (directory != null || away) return@LaunchedEffect
        contacts.loadDirectory()
        hasNoDirectory = contacts.directory == null
    }
    var wasAway by rememberSaveable { mutableStateOf(away) }
    LaunchedEffect(typed, people, settings == null, away, directoryIs) {
        search(wasAway != away)
        wasAway = away
    }

    val board = store.board
    val words = board.words
    val history = store.recents
    val recent = remember(history, hidden, settings, pendantPlace) {
        history.copy(opened = history.opened.filter {
            when (it.kind) {
                Kind.People -> it.ref !in hidden?.personRefs.orEmpty()
                Kind.Matters -> it.ref !in hidden?.allHiddenMatterIDs.orEmpty()
                Kind.Settings -> SettingsFind.all(settings, true, pendantPlace).any { item -> item.searchID == it.ref && item.isBuilt }
                else -> true
            }
        })
    }
    val wanted = (if (words.isEmpty()) recent.opened.map { it.ref } else board.finds.mapNotNull { it.personRef })
        .mapNotNull { people[it]?.picture?.id }.distinct()
    LaunchedEffect(wanted) { if (wanted.isNotEmpty()) pictures.want(wanted) }
    val brand = Brand.current
    val focus = LocalFocusManager.current
    val clock = hisClock()
    val now = remember(board) { Instant.now() }
    val gutter = LocalDesign.current[DesignBasic.Gutter].dp
    val toastRoom = with(LocalDensity.current) { toasts.room.toDp() }
    val one = board.sections.firstOrNull { it.kind == store.selectedKind }
    fun pick(find: Find) {
        focus.clearFocus()
        store.note(find)
        open(find)
    }
    Box(Modifier.fillMaxSize().padding(padding).padding(top = toastRoom), contentAlignment = Alignment.Center) {
        // Words are in the field and nothing is up yet: what stands before a search is for an empty field.
        val before = if (words.isEmpty()) recent.opened.isEmpty() && recent.searched.isEmpty() else board.tokens.isEmpty()
        if (before && typed.isEmpty()) {
            Statement("Search your life", "People, projects, matters, mail, notes, photos and what was said out loud.")
            return@Box
        }
        Column(Modifier.widthIn(max = READING_WIDTH).fillMaxSize()) {
            // Their room from his first letter: what is found first never slides down under them.
            if (words.isNotEmpty()) {
                LazyRow(
                    Modifier.keepsRoomOnly(board.sections.isEmpty()).fillMaxWidth().padding(top = 16.dp),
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
                    contentPadding = PaddingValues(start = gutter, end = gutter, top = if (words.isEmpty()) 16.dp else 0.dp, bottom = 16.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = if (words.isNotEmpty() && board.sections.isEmpty()) Arrangement.Center else Arrangement.Top,
                ) {
                    if (typed.isNotEmpty()) item { lockedCodes(typed) }
                    if (words.isEmpty() && typed.isNotEmpty()) return@LazyColumn
                    if (words.isEmpty()) {
                        if (recent.opened.isNotEmpty()) item { Heading("Opened last", "Clear", store::clearHistory) }
                        items(recent.opened) { opened ->
                            val find = Find(opened.kind, opened.ref, opened.title, personRef = opened.ref)
                            val detail = if (find.kind == Kind.People) people[find.ref]?.line ?: "Person" else find.kind.heading.removeSuffix("s")
                            SearchRow(find.title, emptyList(), { pick(find) }, detail = detail) {
                                Mark(pictures, find, people[find.ref])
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
                                SearchRow(find.title, board.ink, { pick(find) }, find.at?.let { clock.rowTime(it, now) }, find.detail) {
                                    Mark(pictures, find, people[find.personRef])
                                }
                            }
                        }
                    }
                    item("status") {
                        if (board.isSettled && !board.isWhole && board.sections.isNotEmpty()) Spacer(Modifier.height(16.dp))
                        when {
                            !board.isSettled -> Row(Modifier.arrival().padding(16.dp), verticalAlignment = Alignment.CenterVertically) {
                                CircularProgressIndicator(Modifier.size(18.dp), color = brand.muted, strokeWidth = 2.dp)
                                QuietNote(if (board.pending == setOf(Tier.DEEP) && board.directory != Directory.Awaited) "  Still looking in recordings" else "  Still looking")
                            }
                            board.isPhoneOnly && board.directory == Directory.Here -> {
                                if (board.sections.isEmpty()) Statement("Nothing on this phone", "Your computer gave no answer.")
                                else QuietNote("Only results from this phone.")
                                if (!away) Pill("Try again", false) { tryAgain() }
                            }
                            !board.isWhole -> {
                                if (board.sections.isEmpty()) Statement("Couldn’t look everywhere", board.missed())
                                else QuietNote(board.missed())
                                if (!away) Pill("Try again", false) { tryAgain() }
                            }
                            board.nothingFound -> Statement("Nothing found", "Not in your mail, notes, photos or recordings.")
                        }
                    }
                    if (board.isSettled && !board.isPhoneOnly) item("ends") {
                        Line("Ask Life “$words”", R.drawable.ic_mark, brand.ai) {
                            if (!away) {
                                store.note()
                                ask(words)
                            }
                        }
                        Line("Search your chats for “$words”", R.drawable.ic_chat, brand.ink) {
                            store.note()
                            searchChats(words)
                        }
                    }
                }
            }
        }
    }
}

private fun SearchBoard.missed(): String {
    val places = buildList {
        if (directory == Directory.Missing) add("people")
        if (Tier.FAST in failed) addAll(listOf("matters", "projects", "your screen"))
        if (Tier.MEMORY in failed || Tier.MEANING in failed) addAll(listOf("mail", "notes", "photos"))
        if (Tier.DEEP in failed) add("recordings")
    }
    val named = if (places.size < 2) places.joinToString() else places.dropLast(1).joinToString() + " and " + places.last()
    return (listOfNotNull("No answer from $named.".takeIf { places.isNotEmpty() }) + notices).joinToString(" ")
}

@Composable
private fun Mark(pictures: ChatPictures, find: Find, person: Party?) {
    if (find.kind == Kind.People || (find.kind == Kind.Mail && find.who != null)) {
        SearchChatFace(person?.name ?: find.who?.removePrefix("To ") ?: find.title,
            person?.kind == Party.Kind.ORGANIZATION, person?.picture?.id?.let(pictures::get),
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
