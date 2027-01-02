package com.ericedouard.life.cards

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.ericedouard.life.App
import com.ericedouard.life.messaging.heldSendOf
import com.ericedouard.life.messaging.openRecovery
import com.ericedouard.life.thread.AskedFrom
import com.ericedouard.life.thread.AskField
import com.ericedouard.life.R
import com.ericedouard.life.answers.AnswerRequest
import com.ericedouard.life.answers.CardWalk
import com.ericedouard.life.answers.HisClock
import com.ericedouard.life.answers.NetworkName
import com.ericedouard.life.answers.Party
import com.ericedouard.life.answers.RatingMark
import com.ericedouard.life.answers.RequestForOwner
import com.ericedouard.life.answers.RequestForOwnerGroup
import com.ericedouard.life.answers.RequestThreadItem
import com.ericedouard.life.answers.isAboutWho
import com.ericedouard.life.answers.laterEffect
import com.ericedouard.life.answers.namingSuggestions
import com.ericedouard.life.answers.peopleToPick
import com.ericedouard.life.blocks.AnswerPart
import com.ericedouard.life.blocks.AnswerParts
import com.ericedouard.life.people.NetworkIdentityRow
import com.ericedouard.life.screen.BrowserTurnPage
import com.ericedouard.life.screen.ComputerScreenPage
import com.ericedouard.life.settings.SettingsOpening
import com.ericedouard.life.settings.SettingsPath
import com.ericedouard.life.settings.openSettings
import com.ericedouard.life.shell.Page
import com.ericedouard.life.shell.PageFrame
import com.ericedouard.life.shell.ScrollingColumn
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Face
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.QuietNote
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.small
import java.time.Instant

/** Cap matching Swift `PersonPickList.swift:15`. */
internal const val MAX_EVERYONE_SHOWN = 60

/** Result of filtering people candidates for a who-is-it card (`ThreadRequests.swift:namingPeople`). */
data class NamingChoices(
    val suggested: List<Party>,
    val others: List<Party>,
    val newName: String?,
)

/**
 * Splits candidates into Suggested, Everyone (deduplicated, excluding owner & organizations on voice), and an
 * optional new-name creation entry when `query` matches no listed person's exact name.
 */
fun namingPeople(card: RequestForOwner, everyone: List<Party>, query: String): NamingChoices {
    val words = query.trim()
    val suggested = card.namingSuggestions
        .distinctBy { it.ref }
        .filter { !it.isOwner && (words.isEmpty() || it.name.contains(words, ignoreCase = true)) }
    val suggestedRefs = suggested.mapTo(mutableSetOf()) { it.ref }
    val uniqueEveryone = everyone.distinctBy { it.ref }
    val allEligible = card.peopleToPick(uniqueEveryone)
    val others = allEligible
        .filter { it.ref !in suggestedRefs && !it.isOwner && card.namingSuggestions.none { s -> s.ref == it.ref } }
        .filter { words.isEmpty() || it.name.contains(words, ignoreCase = true) || it.line?.contains(words, ignoreCase = true) == true }
    val isExactMatch = (suggested + others).any { it.name.equals(words, ignoreCase = true) }
    return NamingChoices(
        suggested = suggested,
        others = others,
        newName = if (words.isNotEmpty() && !isExactMatch) words else null,
    )
}

/** What typing a name on a who-is-it card resolves to: an exact eligible match (never the owner), or a new name. */
sealed interface TypedName {
    val label: String
    data class Person(val party: Party) : TypedName { override val label get() = party.name }
    data class New(val name: String) : TypedName { override val label get() = name }
}

/** Resolves typed words through `namingPeople`, matching iOS `ThreadRequests.typedName`. */
fun typedName(card: RequestForOwner, everyone: List<Party>, rawWords: String): TypedName? {
    val words = rawWords.trim()
    if (words.isEmpty()) return null
    val choices = namingPeople(card, everyone, words)
    val match = (choices.suggested + choices.others).firstOrNull { it.name.equals(words, ignoreCase = true) }
    return when {
        match != null -> TypedName.Person(match)
        choices.newName != null -> TypedName.New(choices.newName)
        else -> null
    }
}

/**
 * Disambiguation label shown beside/under a candidate's name so two people sharing one name are always told apart.
 * Uses `party.line`; when two visible candidates share the same name and the same/blank line, appends the ref suffix.
 */
fun partyDisambiguationLine(party: Party, visible: List<Party>): String? {
    val duplicates = visible.filter { it.name.equals(party.name, ignoreCase = true) }
    val line = party.line?.takeIf { it.isNotBlank() }
    if (duplicates.size <= 1) return line
    val sameLine = duplicates.count { it.line?.takeIf(String::isNotBlank) == line } > 1
    if (!sameLine && line != null) return line
    val refSuffix = party.ref.substringAfter(':', party.ref)
    return if (line != null) "$line · $refSuffix" else refSuffix
}

/** Spoken and visible word for each rating mark (`RatingRow.swift:56`). */
fun ratingWord(mark: RatingMark): String = when (mark) {
    RatingMark.BAD -> "Not good"
    RatingMark.OKAY -> "Good"
    RatingMark.GOOD -> "Great"
    RatingMark.UNKNOWN -> "Rate"
}

/** Whether the finished-card rating row should render (row A127). */
fun canShowRating(ask: RequestThreadItem, picked: RatingMark?, isDismissed: Boolean): Boolean {
    if (isDismissed || ask.isAnswerable) return false
    if (picked != null) return true
    val rate = ask.closed?.rate ?: return false
    return rate.mark == null
}

/** Whether server-side Undo is available on a card (`AskActionsSection.swift:143`, row A124). */
fun canShowUndo(ask: RequestThreadItem): Boolean =
    ask.undoLine != null || ask.state == RequestThreadItem.State.LATER

/**
 * Subtitle under "Later" in a thread row's long-press menu (row A106, `RequestThreadItem.rowLongPressLaterEffect`):
 * non-null only when answerable, not queued, not about who someone is, and carries a server return time.
 */
fun rowLongPressLaterEffect(
    ask: RequestThreadItem,
    isQueued: Boolean,
    now: Instant,
    clock: HisClock,
): String? {
    if (!ask.isAnswerable || isQueued) return null
    val card = ask.card ?: return null
    if (card.isAboutWho) return null
    return card.laterEffect(now, clock)
}

/** Open non-voice identity-check (`isAboutWho`) card refs eligible for `PeopleWalkPage` (row A128). */
fun openPeopleRefs(cards: List<RequestThreadItem>): List<String> =
    cards.filter { it.isAnswerable && it.card?.isAboutWho == true && it.card.group != RequestForOwnerGroup.VOICE }.map { it.ref }

/** Searchable who-is-it picker (`PersonPickList.swift`, row A121): Suggested, Everyone (max 60), or new person name.
 * The query is typed in the shared composer (`AskField`), never in a card field. */
@Composable
internal fun PersonPickList(
    card: RequestForOwner,
    everyone: List<Party>,
    query: String,
    onLoadPeople: (suspend () -> Unit)?,
    onPick: (Party) -> Unit,
    onCreate: (String) -> Unit,
    onBack: () -> Unit,
) {
    val brand = Brand.current
    LaunchedEffect(card.ref) { onLoadPeople?.invoke() }
    val choices = remember(card, everyone, query) { namingPeople(card, everyone, query) }
    val visible = remember(choices) { choices.suggested + choices.others.take(MAX_EVERYONE_SHOWN) }

    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Pill("Back", primary = false, onClick = onBack)
        choices.newName?.let { name ->
            PersonChoiceRow(
                name = name,
                note = "new person",
                isOrganization = false,
                onClick = { onCreate(name) },
            )
        }
        if (choices.suggested.isNotEmpty()) {
            BasicText("Suggested", style = small(brand.muted), modifier = Modifier.padding(top = 4.dp))
            choices.suggested.forEach { party ->
                PersonChoiceRow(
                    name = party.name,
                    note = partyDisambiguationLine(party, visible),
                    isOrganization = party.kind == Party.Kind.ORGANIZATION,
                    onClick = { onPick(party) },
                )
            }
        }
        if (choices.others.isNotEmpty()) {
            if (choices.suggested.isNotEmpty()) {
                BasicText("Everyone", style = small(brand.muted), modifier = Modifier.padding(top = 4.dp))
            }
            choices.others.take(MAX_EVERYONE_SHOWN).forEach { party ->
                PersonChoiceRow(
                    name = party.name,
                    note = partyDisambiguationLine(party, visible),
                    isOrganization = party.kind == Party.Kind.ORGANIZATION,
                    onClick = { onPick(party) },
                )
            }
        }
    }
}

@Composable
private fun PersonChoiceRow(
    name: String,
    note: String?,
    isOrganization: Boolean,
    onClick: () -> Unit,
) {
    val brand = Brand.current
    Row(
        Modifier
            .fillMaxWidth()
            .heightIn(min = 48.dp)
            .clip(RoundedCornerShape(24.dp))
            .background(brand.tint)
            .clickable(role = Role.Button, onClick = onClick)
            .padding(horizontal = 12.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Face(name, isOrganization, null, 32.dp)
        BasicText(name, style = body(brand.ink), maxLines = 1, overflow = TextOverflow.Ellipsis)
        Box(Modifier.weight(1f))
        if (note != null) {
            BasicText(note, style = small(brand.muted), maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
    }
}

/** Server-side Undo section (`AskActionsSection.swift:135-146`, row A124). Never fakes undo by hiding locally. */
@Composable
internal fun UndoSection(
    undoLine: String?,
    isRunning: Boolean,
    onUndo: () -> Unit,
) {
    var confirming by remember(undoLine) { mutableStateOf(false) }
    val brand = Brand.current
    when {
        isRunning -> BasicText("Undoing…", style = small(brand.muted))
        confirming && !undoLine.isNullOrBlank() -> Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            BasicText(undoLine, style = small(brand.ink))
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Pill("Undo", primary = true) {
                    confirming = false
                    onUndo()
                }
                Pill("Keep", primary = false) { confirming = false }
            }
        }
        else -> Pill("Undo", primary = false) {
            if (!undoLine.isNullOrBlank()) confirming = true else onUndo()
        }
    }
}

/** "How am I doing?" rating row for finished cards (`RatingRow.swift`, row A127). */
@Composable
internal fun RatingRow(
    picked: RatingMark?,
    onPick: (RatingMark) -> Unit,
    onClose: () -> Unit,
) {
    val brand = Brand.current
    val marks = listOf(RatingMark.BAD, RatingMark.OKAY, RatingMark.GOOD)
    Row(
        Modifier
            .fillMaxWidth()
            .alpha(if (picked == null) 1f else 0.6f)
            .clip(RoundedCornerShape(24.dp))
            .background(brand.card)
            .padding(horizontal = 16.dp, vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        BasicText(
            if (picked == null) "How am I doing?" else "Thanks",
            style = small(brand.muted),
            modifier = Modifier.weight(1f),
        )
        for (mark in marks) {
            if (picked == null || picked == mark) {
                val word = ratingWord(mark)
                val glyph = when (mark) {
                    RatingMark.BAD -> "👎"
                    RatingMark.OKAY -> "😐"
                    RatingMark.GOOD -> "👍"
                    RatingMark.UNKNOWN -> "•"
                }
                Box(
                    Modifier
                        .size(48.dp)
                        .clip(RoundedCornerShape(24.dp))
                        .clickable(enabled = picked == null, role = Role.Button) { onPick(mark) }
                        .semantics { contentDescription = word },
                    contentAlignment = Alignment.Center,
                ) {
                    BasicText(glyph, style = body(brand.ink))
                }
            }
        }
        if (picked == null) {
            IconButton(onClick = onClose, modifier = Modifier.size(48.dp)) {
                Icon(
                    painterResource(R.drawable.ic_close),
                    contentDescription = "Close",
                    modifier = Modifier.size(16.dp),
                    tint = brand.muted,
                )
            }
        }
    }
}

/** Thread row launching the sequential people-card walk (`PeopleRow.swift`, row A128). */
@Composable
internal fun PeopleRow(refs: List<String>, open: List<String>, onOpen: (List<String>) -> Unit) {
    if (open.isEmpty()) return
    val brand = Brand.current
    Row(
        Modifier
            .fillMaxWidth()
            .heightIn(min = 48.dp)
            .clip(RoundedCornerShape(16.dp))
            .background(brand.card)
            .clickable(role = Role.Button) { onOpen(open) }
            .padding(horizontal = 16.dp, vertical = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Icon(painterResource(R.drawable.ic_person), contentDescription = null, Modifier.size(18.dp), tint = brand.ink)
        BasicText(
            if (open.size == 1) "Confirm 1 person" else "Confirm ${open.size} people",
            style = body(brand.ink),
            modifier = Modifier.weight(1f),
        )
    }
}

/** Whether the Undo control renders for `ask` (both closed handled cards and open/Later cards). */
internal fun shouldRenderUndoSection(ask: RequestThreadItem?): Boolean = ask != null && canShowUndo(ask)

/** Computes the next `pickedRating` state: adopts `mark` ONLY when `Answers.tell` accepted it (null stays null when offline). */
internal fun applyRatingPick(current: RatingMark?, mark: RatingMark, send: () -> Boolean): RatingMark? =
    if (send()) mark else current

/** Advances a `CardWalk` if the current ref settled while other open refs remain; null only when none are left. */
internal fun resolveWalkStep(walk: CardWalk?, isOpen: (String) -> Boolean): CardWalk? {
    val current = walk ?: return null
    return if (isOpen(current.ref)) current else current.next(isOpen)
}

/** Sequential no-swipe pager walking open people cards one after another with counter and Skip (row A128). */
data class PeopleWalkPage(val initialRefs: List<String>) : Page {
    @Composable override fun Content(app: App) {
        val page = app.thread.page
        val isOpen: (String) -> Boolean = { ref ->
            val latest = page?.let { RequestThreadItem.latestRef(ref, it::card) } ?: ref
            page?.card(latest)?.isAnswerable == true
        }
        var walk by remember(initialRefs) { mutableStateOf(CardWalk.of(initialRefs, isOpen)) }
        val peopleDirectory = app.people.directory.orEmpty()

        val activeWalk = resolveWalkStep(walk, isOpen)
        LaunchedEffect(activeWalk?.ref, walk?.ref) {
            if (activeWalk != null && activeWalk != walk) walk = activeWalk
        }

        val current = activeWalk
        if (current == null) {
            LaunchedEffect(Unit) { app.pages.back() }
            return
        }
        val activeRef = page?.let { RequestThreadItem.latestRef(current.ref, it::card) } ?: current.ref
        val ask = page?.card(activeRef)

        fun advance() {
            val next = current.next(isOpen)
            if (next != null) walk = next else app.pages.back()
        }

        PageFrame(app, current.counter, field = {
            if (app.draftEdits.answer?.ref == activeRef) {
                AskField(app, AskedFrom(open = activeRef))
            }
        }) { padding ->
            ScrollingColumn(padding) {
                if (ask != null && ask.isAnswerable) {
                    ask.card?.networkIdentity?.let { NetworkIdentityRow(app, it) }
                    RequestCard(
                        ask,
                        app.store.answers,
                        cardNow = { app.thread.page.cardToAnswer(activeRef) },
                        check = { app.check(activeRef) },
                        discard = { option -> ask.card?.let { app.discard(option, it) } },
                        signIns = app.store.signIns,
                        refresh = app::refresh,
                        held = app.heldSendOf(ask.card),
                        onRecover = app::openRecovery,
                        onSkip = ::advance,
                        onDone = ::advance,
                        everyone = peopleDirectory,
                        onLoadPeople = { app.people.loadDirectory() },
                        contextContent = { context -> AnswerParts(app, AnswerPart.of(context), say = null) },
                        visualContent = { visual -> AnswerParts(app, listOf(AnswerPart.Block(visual)), say = null) },
                        api = app.store::api,
                        onOpenMedia = { items, idx -> app.pages.open(RequestMediaPagerPage(items, idx)) },
                        adminRuns = app.store.adminRuns,
                        onOpenComputerScreen = { app.pages.open(ComputerScreenPage(it)) },
                        onOpenBrowserTurn = { app.pages.open(BrowserTurnPage(it)) },
                        onOpenEncryption = { app.pages.open(com.ericedouard.life.settings.EncryptionPage) },
                        onSignInNetwork = { net ->
                            app.openSettings(SettingsOpening(listOf(SettingsPath.ReconnectNetwork(net, NetworkName.of(net)))))
                        },
                        draftEdits = app.draftEdits,
                    onCommitEdit = { app.commitDraftEdit() },
                    dictationHost = app.dictationHost,
                    )
                } else {
                    QuietNote("All done here.")
                    Pill("Done", primary = true, onClick = app.pages::back)
                }
            }
        }
    }
}
