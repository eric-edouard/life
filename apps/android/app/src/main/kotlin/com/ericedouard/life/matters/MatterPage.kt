package com.ericedouard.life.matters

import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.EnterTransition
import androidx.compose.animation.ExitTransition
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.ericedouard.life.App
import com.ericedouard.life.R
import com.ericedouard.life.answers.NetworkName
import com.ericedouard.life.answers.isDiscarded
import com.ericedouard.life.blocks.AnswerPart
import com.ericedouard.life.blocks.AnswerParts
import com.ericedouard.life.blocks.SealedVisualBlock
import com.ericedouard.life.cards.CardPage
import com.ericedouard.life.cards.RequestCard
import com.ericedouard.life.cards.RequestMediaPagerPage
import com.ericedouard.life.cards.cardToAnswer
import com.ericedouard.life.cards.hisClock
import com.ericedouard.life.evidence.Evidence
import com.ericedouard.life.screen.ComputerScreenPage
import com.ericedouard.life.settings.AreYouSure
import com.ericedouard.life.settings.HiddenInLifeTarget
import com.ericedouard.life.settings.HowLifeHandles
import com.ericedouard.life.settings.SettingsOpening
import com.ericedouard.life.settings.SettingsPath
import com.ericedouard.life.settings.openSettings
import com.ericedouard.life.shell.Page
import com.ericedouard.life.shell.PageFrame
import com.ericedouard.life.shell.ScrollingColumn
import com.ericedouard.life.thread.AskField
import com.ericedouard.life.thread.AskedFrom
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.DatedRow
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.QuietLinkRow
import com.ericedouard.life.ui.QuietNote
import com.ericedouard.life.ui.QuietSectionLabel
import com.ericedouard.life.ui.RowWords
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.headline
import com.ericedouard.life.ui.isReducedMotion
import com.ericedouard.life.ui.rowDayOf

/**
 * A matter's page, one level above a request: quiet stored name, large DM Sans headline, quiet line when needed,
 * optional drawing, "Needs you" grouped requests, "Also open"/"Still open" pieces, and "History".
 */
data class MatterPage(val id: String, val name: String? = null) : Page {
    @Composable override fun Content(app: App) {
        val matter = app.matters[id]
        val shownName = matter?.name ?: name
        var problem by remember(id) { mutableStateOf<String?>(null) }
        var attempt by remember(id) { mutableIntStateOf(0) }
        var confirm by rememberSaveable(id) { mutableStateOf<String?>(null) }
        val isOutOfReach by app.store.answers.isOutOfReach.collectAsStateWithLifecycle()
        val isChanging = app.matters.isChanging(id)
        val mayHaveGone = app.matters.mayHaveGone(id)
        val isUnsettled = app.matters.isUnsettled(id)
        val actProblem = app.matters.problem(id)
        val canAct = matter != null && !matter.isClosed && !isChanging && !isOutOfReach && !mayHaveGone
        val isHidden = app.hiddenInLife?.matterIDs?.contains(id) == true

        LaunchedEffect(app.hiddenInLife == null) {
            if (app.hiddenInLife == null) app.store.settingsModel.refresh()
        }
        LaunchedEffect(canAct) { if (!canAct) confirm = null }
        val lostSince = if (isUnsettled) app.thread.pagesRead else 0
        LaunchedEffect(id, attempt, app.thread.page, isOutOfReach, lostSince) { problem = app.matters.read(id) }

        PageFrame(
            app,
            title = "",
            actions = {
                if (matter != null) {
                    MatterMenu(
                        app = app,
                        matter = matter,
                        isHidden = isHidden,
                        isOutOfReach = isOutOfReach,
                        canAct = canAct,
                        onConfirm = { confirm = it },
                    )
                }
            },
            field = {
                AskField(
                    app,
                    AskedFrom(open = id, title = shownName?.take(500)),
                    prompt = "Ask or tell Life about this",
                    matter = id,
                    isSendBlocked = matter == null && problem == null,
                )
            },
        ) { padding ->
            ScrollingColumn(padding) {
                val brand = Brand.current
                val clock = hisClock()
                val quiet = matter?.quietLine(clock, isHidden, isChanging, mayHaveGone, isUnsettled, actProblem)
                MatterHead(shownName, matter, quiet)

                if (matter != null && matter.showsClosingMarkDone && canAct) {
                    Pill("Mark as done", primary = true, Modifier.fillMaxWidth().padding(top = 8.dp)) { confirm = DONE }
                }

                problem?.let {
                    QuietNote(it)
                    Pill("Try again", primary = false) { attempt++ }
                }

                if (matter == null) {
                    if (problem == null) QuietNote("Reading…")
                    return@ScrollingColumn
                }

                matter.activeVisual?.let { visual ->
                    SealedVisualBlock(app, visual)
                }

                if (matter.requestsForOwner.isNotEmpty()) {
                    Spacer(Modifier.height(12.dp))
                    NeedsYouSection(app, matter, clock.zone)
                }

                val parts = matter.openParts
                if (parts.isNotEmpty()) {
                    Spacer(Modifier.height(12.dp))
                    OpenPartsSection(matter.openPartsHeading, parts)
                }

                Spacer(Modifier.height(4.dp))
                QuietLinkRow("History") { app.pages.open(MatterHistoryPage(matter.id, matter.name)) }

                confirm?.let { how ->
                    val isDropped = how == DROPPED
                    AreYouSure(
                        if (isDropped) "Drop “${matter.name}”?" else "Close “${matter.name}”?",
                        if (isDropped) "Every open step ends as won’t be done, and its to-do items leave your list." else "Every open step ends as done, and its to-do items are ticked.",
                        if (isDropped) "Drop it" else "Mark done",
                        isDestructive = true,
                    ) { isYes ->
                        confirm = null
                        if (isYes) app.matters.close(matter.id, isDropped)
                    }
                }
            }
        }
    }
}

@Composable
private fun MatterHead(name: String?, matter: Matter?, quiet: QuietLine?) {
    val brand = Brand.current
    val reducedMotion = isReducedMotion
    val nameStyle = TextStyle(fontFamily = Brand.sans, fontSize = 15.sp, lineHeight = 20.sp, color = brand.muted)
    Column(Modifier.fillMaxWidth()) {
        if (matter == null) {
            // The name he tapped stands from the first frame in its quiet slot so arriving with a headline never shifts it.
            name?.let { BasicText(it, style = nameStyle) }
            return
        }
        AnimatedContent(
            targetState = matter.headline,
            transitionSpec = {
                if (reducedMotion) EnterTransition.None togetherWith ExitTransition.None
                else fadeIn(tween(220)) togetherWith fadeOut(tween(180))
            },
            label = "matter-headline",
        ) { headlineText ->
            Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                if (headlineText != null) {
                    name?.let { BasicText(it, style = nameStyle) }
                    SelectionContainer {
                        BasicText(headlineText, Modifier.semantics { heading() }, style = headline(brand.ink))
                    }
                } else {
                    name?.let {
                        SelectionContainer {
                            BasicText(it, Modifier.semantics { heading() }, style = headline(brand.ink))
                        }
                    }
                }
            }
        }
        quiet?.let { line ->
            BasicText(
                line.words,
                Modifier.padding(top = 12.dp).semantics { liveRegion = LiveRegionMode.Polite },
                style = TextStyle(
                    fontFamily = Brand.sans,
                    fontSize = 15.sp,
                    lineHeight = 20.sp,
                    color = if (line.isProblem) brand.flag else brand.muted,
                ),
            )
        }
    }
}

@Composable
private fun MatterMenu(
    app: App,
    matter: Matter,
    isHidden: Boolean,
    isOutOfReach: Boolean,
    canAct: Boolean,
    onConfirm: (String) -> Unit,
) {
    val brand = Brand.current
    var expanded by remember(matter.id) { mutableStateOf(false) }
    Box {
        IconButton(onClick = { expanded = true }, enabled = !isOutOfReach) {
            Icon(
                painterResource(R.drawable.ic_more),
                contentDescription = "More",
                tint = if (isOutOfReach) brand.muted.copy(alpha = 0.4f) else brand.ink,
            )
        }
        DropdownMenu(expanded = expanded, onDismissRequest = { expanded = false }) {
            if (!matter.isClosed) {
                DropdownMenuItem(
                    text = { Text("Mark as done") },
                    enabled = canAct,
                    onClick = {
                        expanded = false
                        onConfirm(DONE)
                    },
                )
                val isHis = matter.control == "owner"
                DropdownMenuItem(
                    text = { Text(if (isHis) "Let Life handle it" else "I’ll handle it") },
                    enabled = canAct,
                    onClick = {
                        expanded = false
                        app.matters.hold(matter.id, !isHis)
                    },
                )
            }
            DropdownMenuItem(
                text = { Text("Instructions") },
                enabled = !isOutOfReach,
                onClick = {
                    expanded = false
                    app.pages.open(MatterInstructionsPage(matter.id, matter.name))
                },
            )
            DropdownMenuItem(
                text = { Text(if (isHidden) "Show in Life" else "Hide in Life") },
                enabled = !isOutOfReach,
                onClick = {
                    expanded = false
                    val target = HiddenInLifeTarget.Matter(matter.id, matter.name)
                    if (isHidden) app.showInLife(target) else app.hideInLife(target)
                },
            )
            if (!matter.isClosed) {
                DropdownMenuItem(
                    text = { Text("Drop") },
                    enabled = canAct,
                    onClick = {
                        expanded = false
                        onConfirm(DROPPED)
                    },
                )
            }
        }
    }
}

@Composable
private fun NeedsYouSection(app: App, matter: Matter, zone: java.time.ZoneId) {
    val brand = Brand.current
    val gone by app.discards.gone.collectAsStateWithLifecycle()
    val requests = matter.requestsForOwner
    var openRef by rememberSaveable(matter.id) { mutableStateOf<String?>(null) }
    var hasToggled by rememberSaveable(matter.id) { mutableStateOf(false) }
    val activeOpenRef = if (!hasToggled) requests.firstOrNull()?.ref else openRef
    val hasDays = requests.any { app.thread.page?.card(it.ref)?.card?.deadline != null }

    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(22.dp)) {
        QuietSectionLabel("Needs you")
        for (request in requests) {
            key(request.ref) {
                val card = app.thread.page?.card(request.ref)
                if (card != null && card.isDiscarded(gone)) {
                    QuietNote("Draft discarded")
                } else if (card != null) {
                    val isOpen = request.ref == activeOpenRef
                    val day = requestDeadlineDay(card.card?.deadline, zone)
                    val title = card.title ?: request.title ?: request.question ?: request.ref
                    val spoken = listOfNotNull(day?.spoken, title).joinToString(". ")
                    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                        DatedRow(
                            day = day,
                            hasDayColumn = hasDays,
                            emphasizedDay = true,
                            spokenDescription = spoken,
                            trailing = {
                                BasicText(
                                    if (isOpen) "⌃" else "⌄",
                                    Modifier.padding(top = 2.dp),
                                    style = TextStyle(fontFamily = Brand.sans, fontSize = 15.sp, color = brand.muted),
                                )
                            },
                            modifier = Modifier
                                .heightIn(min = 48.dp)
                                .clickable(
                                    role = Role.Button,
                                    onClickLabel = if (isOpen) "Fold" else "Expand",
                                ) {
                                    hasToggled = true
                                    openRef = if (isOpen) null else request.ref
                                },
                        ) {
                            RowWords(title, titleColor = brand.ai)
                        }
                        if (isOpen) {
                            RequestCard(
                                card,
                                app.store.answers,
                                cardNow = { app.thread.page.cardToAnswer(request.ref) },
                                check = { app.check(request.ref) },
                                discard = { option -> card.card?.let { app.discard(option, it) } },
                                signIns = app.store.signIns,
                                refresh = app::refresh,
                                everyone = app.people.directory.orEmpty(),
                                onLoadPeople = { app.people.loadDirectory() },
                                contextContent = { context -> AnswerParts(app, AnswerPart.of(context), say = null) },
                                visualContent = { visual -> AnswerParts(app, listOf(AnswerPart.Block(visual)), say = null) },
                                api = app.store::api,
                                onOpenMedia = { items, idx -> app.pages.open(RequestMediaPagerPage(items, idx)) },
                                adminRuns = app.store.adminRuns,
                                onOpenComputerScreen = { app.pages.open(ComputerScreenPage) },
                                onSignInNetwork = { net ->
                                    app.openSettings(SettingsOpening(listOf(SettingsPath.ReconnectNetwork(net, NetworkName.of(net)))))
                                },
                                draftEdits = app.draftEdits,
                                onCommitEdit = { app.commitDraftEdit() },
                                dictationHost = app.dictationHost,
                                showHeader = false,
                                framed = false,
                            )
                        }
                    }
                } else {
                    val title = request.title ?: request.question ?: request.ref
                    DatedRow(
                        day = null,
                        hasDayColumn = hasDays,
                        emphasizedDay = true,
                        spokenDescription = title,
                        trailing = {
                            BasicText("›", style = TextStyle(fontFamily = Brand.sans, fontSize = 16.sp, color = brand.muted))
                        },
                        modifier = Modifier
                            .heightIn(min = 48.dp)
                            .clickable(role = Role.Button) { app.pages.open(CardPage(request.ref)) },
                    ) {
                        RowWords(title, titleColor = brand.ai)
                    }
                }
            }
        }
    }
}

@Composable
private fun OpenPartsSection(title: String, parts: List<Matter.Part>) {
    val hasDays = parts.any { rowDayOf(it.date) != null }
    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(22.dp)) {
        QuietSectionLabel(title)
        parts.forEach { part ->
            DatedRow(
                day = rowDayOf(part.date),
                hasDayColumn = hasDays,
                emphasizedDay = false,
                spokenDescription = part.spoken(),
            ) {
                RowWords(part.title, part.text)
            }
        }
    }
}

/** A matter in a list, its name once known. A tap opens its page. */
@Composable
fun MatterRow(app: App, id: String, name: String?) {
    val brand = Brand.current
    BasicText(
        name ?: "Matter",
        Modifier.fillMaxWidth().clip(RoundedCornerShape(Brand.block)).background(brand.card)
            .clickable(role = Role.Button) { app.pages.open(MatterPage(id, name)) }
            .heightIn(min = 48.dp).padding(16.dp),
        style = body(brand.ink),
    )
}

/** A matter's History page: unified newest-first list, days on the left. */
data class MatterHistoryPage(val id: String, val name: String? = null) : Page {
    @Composable override fun Content(app: App) {
        val matter = app.matters[id]
        LaunchedEffect(id, app.thread.page) { if (matter == null) app.matters.read(id) }
        PageFrame(app, title = "") { padding ->
            ScrollingColumn(padding) {
                MatterHistoryContent(
                    matter = matter,
                    entries = app.thread.entries,
                    waitsFor = app.thread::waitsFor,
                    playback = app.store.playback,
                    recordingPlay = app.store.recordingPlay,
                    pairingId = app.store::currentVoicePairingId,
                    onOpenRef = app::openRef,
                    evidence = { ref -> Evidence(app, ref) },
                )
            }
        }
    }
}

/** A matter's instructions, opened from ••• -> Instructions. */
data class MatterInstructionsPage(val id: String, val name: String? = null) : Page {
    @Composable override fun Content(app: App) {
        PageFrame(app, title = "Instructions") { padding ->
            ScrollingColumn(padding) {
                HowLifeHandles(app, "How Life handles this", setOf("matter:$id"), emptySet(), "matter:$id")
            }
        }
    }
}

private const val DONE = "done"
private const val DROPPED = "dropped"
