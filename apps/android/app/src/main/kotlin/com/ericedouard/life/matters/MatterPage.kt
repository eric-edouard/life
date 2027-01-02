package com.ericedouard.life.matters

import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.EnterTransition
import androidx.compose.animation.ExitTransition
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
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
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.ericedouard.life.App
import com.ericedouard.life.R
import com.ericedouard.life.answers.NetworkName
import com.ericedouard.life.answers.Party
import com.ericedouard.life.answers.RequestForOwner
import com.ericedouard.life.answers.RequestThreadItem
import com.ericedouard.life.answers.isDiscarded
import com.ericedouard.life.blocks.AnswerPart
import com.ericedouard.life.blocks.AnswerParts
import com.ericedouard.life.blocks.SealedVisualBlock
import com.ericedouard.life.cards.CALENDAR_SETTING
import com.ericedouard.life.cards.CardPage
import com.ericedouard.life.cards.RechecksCalendar
import com.ericedouard.life.cards.RequestCard
import com.ericedouard.life.cards.RequestMediaPagerPage
import com.ericedouard.life.cards.cardPage
import com.ericedouard.life.cards.cardToAnswerWithMatter
import com.ericedouard.life.cards.hisClock
import com.ericedouard.life.cards.holdsStill
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.connector.proposePluginAction
import com.ericedouard.life.evidence.Evidence
import com.ericedouard.life.messaging.AsideLine
import com.ericedouard.life.messaging.ClippedWords
import com.ericedouard.life.messaging.heldSendOf
import com.ericedouard.life.messaging.openRecovery
import com.ericedouard.life.messaging.ownInPlaceOf
import com.ericedouard.life.messaging.replacing
import com.ericedouard.life.screen.BrowserTurnPage
import com.ericedouard.life.screen.ComputerScreenPage
import com.ericedouard.life.settings.AreYouSure
import com.ericedouard.life.settings.HiddenInLifeTarget
import com.ericedouard.life.settings.HowLifeHandles
import com.ericedouard.life.settings.SettingsOpening
import com.ericedouard.life.settings.SettingsPath
import com.ericedouard.life.settings.openSettings
import com.ericedouard.life.settings.pluginSymbolDrawable
import com.ericedouard.life.settings.phone.AUTOMATION_STEP
import com.ericedouard.life.settings.phone.ComputerStepSheet
import com.ericedouard.life.settings.privacy.GoogleSignIn
import com.ericedouard.life.shell.Page
import com.ericedouard.life.shell.PageFrame
import com.ericedouard.life.shell.ScrollingColumn
import com.ericedouard.life.thread.AskField
import com.ericedouard.life.thread.AskedFrom
import com.ericedouard.life.thread.RequestSettles
import com.ericedouard.life.thread.ThreadRequestPresentation
import com.ericedouard.life.thread.ThreadRequestRowState
import com.ericedouard.life.thread.ThreadRequestVolume
import com.ericedouard.life.thread.isDrawnInline
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.DatedRow
import com.ericedouard.life.ui.Face
import com.ericedouard.life.ui.MIN_TOUCH_TARGET_DP
import com.ericedouard.life.ui.Motion
import com.ericedouard.life.ui.NetworkMarkIcon
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.PluginAnnotation
import com.ericedouard.life.ui.PluginAnnotationPills
import com.ericedouard.life.ui.PluginAnnotationSheet
import com.ericedouard.life.ui.QuietLinkRow
import com.ericedouard.life.ui.QuietNote
import com.ericedouard.life.ui.QuietSectionLabel
import com.ericedouard.life.ui.RowDay
import com.ericedouard.life.ui.RowWords
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.heading
import com.ericedouard.life.ui.headline
import com.ericedouard.life.ui.holdsHeight
import com.ericedouard.life.ui.isReducedMotion
import com.ericedouard.life.ui.rowDayOf

internal data class ProjectPage(val id: String, val name: String) : Page {
    @Composable override fun Content(app: App) {
        var title by remember(id) { mutableStateOf(name) }
        PageFrame(app, title) { padding ->
            ScrollingColumn(padding) {
                ProjectContent(id, app.store::api, app.thread.outOfReachSince != null, app.hiddenInLife?.allHiddenMatterIDs.orEmpty(),
                    app.hidden.showsHiddenInLife, app.pages, app.thread.outOfReachReason) { title = it }
            }
        }
    }
}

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
        var selectedAnnotation by remember(id) { mutableStateOf<PluginAnnotation?>(null) }
        val isOutOfReach by app.store.answers.isOutOfReach.collectAsStateWithLifecycle()
        val isChanging = app.matters.isChanging(id)
        val mayHaveGone = app.matters.mayHaveGone(id)
        val isUnsettled = app.matters.isUnsettled(id)
        val actProblem = app.matters.problem(id)
        val canAct = matter != null && !matter.isClosed && !isChanging && !isOutOfReach && !mayHaveGone
        val isHidden = app.hiddenInLife?.allHiddenMatterIDs?.contains(id) == true
        val isExplicitlyHidden = app.hiddenInLife?.matterIDs?.contains(id) == true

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
                        isHidden = isExplicitlyHidden,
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
                if (matter != null && matter.annotations.isNotEmpty()) {
                    PluginAnnotationPills(
                        annotations = matter.annotations,
                        symbolDrawable = ::pluginSymbolDrawable,
                    ) { selectedAnnotation = it }
                }

                if (matter != null && matter.showsClosingMarkDone && canAct) {
                    Pill("Mark as done", primary = true, Modifier.fillMaxWidth().padding(top = 8.dp)) { confirm = DONE }
                }

                androidx.compose.runtime.LaunchedEffect(problem, matter != null) {
                    if (problem != null) app.store.reportUiFailure("matter", "shown")
                    else if (matter != null) app.store.uiFailures.clear("matter")
                }
                problem?.let {
                    QuietNote(it)
                    Pill("Try again", primary = false) {
                        app.store.reportUiFailure("matter", "retry")
                        attempt++
                    }
                }

                if (matter == null) {
                    if (problem == null) QuietNote("Reading…")
                    return@ScrollingColumn
                }

                matter.activeVisual?.let { visual ->
                    SealedVisualBlock(app, visual)
                }

                val requests = app.requestsOn(matter)
                if (requests.isNotEmpty()) {
                    Spacer(Modifier.height(12.dp))
                    NeedsYouSection(app, requests, clock.zone)
                }

                val parts = matter.openParts
                if (parts.isNotEmpty()) {
                    Spacer(Modifier.height(12.dp))
                    OpenPartsSection(matter.copy(requestsForOwner = requests).openPartsHeading, parts)
                }

                Spacer(Modifier.height(4.dp))
                QuietLinkRow("History") { app.pages.open(MatterHistoryPage(matter.id, matter.name)) }

                confirm?.let { how ->
                    val isDropped = how == DROPPED
                    AreYouSure(
                        if (isDropped) "Drop “${matter.name}”?" else "Mark “${matter.name}” as done?",
                        if (isDropped) "Every open step ends as won’t be done, and its to-do items leave your list." else "Every open step ends as done, and its to-do items are ticked.",
                        if (isDropped) "Drop it" else "Mark done",
                        isDestructive = true,
                    ) { isYes ->
                        confirm = null
                        if (isYes) app.matters.close(matter.id, isDropped)
                    }
                }
                selectedAnnotation?.let { annotation ->
                    PluginAnnotationSheet(
                        annotation = annotation,
                        isOutOfReach = isOutOfReach,
                        onProposeAction = { action ->
                            runCatching {
                                val api = app.store.api() ?: throw LifeError.Refused("Computer not connected")
                                val res = api.proposePluginAction(annotation.pluginId, action.action, action.params)
                                app.refresh()
                                res.id
                            }
                        },
                        onDismiss = { selectedAnnotation = null },
                    )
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
                DropdownMenuItem({ Text("Mark as done") }, { expanded = false; onConfirm(DONE) }, enabled = canAct)
                val isHis = matter.control == "owner"
                DropdownMenuItem({ Text(if (isHis) "Let Life handle it" else "I’ll handle it") }, { expanded = false; app.matters.hold(matter.id, !isHis) }, enabled = canAct)
                if (matter.showsInstructionsInMenu) {
                    DropdownMenuItem({ Text("Instructions") }, { expanded = false; app.pages.open(MatterInstructionsPage(matter.id, matter.name)) }, enabled = !isOutOfReach)
                }
            }
            DropdownMenuItem(
                { Text(if (isHidden) "Show in Life" else "Hide in Life") },
                {
                    expanded = false
                    val target = HiddenInLifeTarget.Matter(matter.id, matter.name)
                    if (isHidden) app.showInLife(target) else app.hideInLife(target)
                },
                enabled = !isOutOfReach,
            )
            if (!matter.isClosed) DropdownMenuItem({ Text("Drop") }, { expanded = false; onConfirm(DROPPED) }, enabled = canAct)
        }
    }
}

/** What waits on him about `matter`, and where it stood each draft his own message just replaced. */
private fun App.requestsOn(matter: Matter): List<Matter.Request> {
    val read = matter.requestsForOwner.associateBy { it.ref }
    return thread.withReplacedInView(matter.requestsForOwner.map { it.ref }, matter.id)
        .map { ref -> read[ref] ?: Matter.Request(ref = ref, title = thread.replacedInView(ref)?.title) }
}

@Composable
private fun NeedsYouSection(app: App, requests: List<Matter.Request>, zone: java.time.ZoneId) {
    val brand = Brand.current
    val gone by app.discards.gone.collectAsStateWithLifecycle()
    val states by app.store.answers.states.collectAsStateWithLifecycle()
    val queued by app.store.answers.queued.collectAsStateWithLifecycle()
    val savingRefs by app.store.answers.savingRefs.collectAsStateWithLifecycle()
    val page = app.thread.shownPage

    fun resolveAsk(ref: String): RequestThreadItem? {
        val latest = page?.let { RequestThreadItem.latestRef(ref, it::card) } ?: ref
        return page?.card(latest) ?: app.matters.askOnAMatter(latest) ?: app.matters.askOnAMatter(ref)
    }

    val resolvedByRef = requests.associate { req -> req.ref to resolveAsk(req.ref) }
    val volumeItems = requests.mapNotNull { req ->
        val ask = resolvedByRef[req.ref] ?: return@mapNotNull null
        val latestRef = page?.let { RequestThreadItem.latestRef(ask.ref, it::card) } ?: ask.ref
        val presentation = ThreadRequestPresentation.evaluate(
            ask = ask,
            latestRef = latestRef,
            isWithdrawn = ask.closed?.withdrawn != null,
            isQueued = queued.any { it.request.ref == ask.ref },
            isDiscarded = ask.isDiscarded(gone),
        )
        ThreadRequestVolume.Item(ask = ask, presentation = presentation)
    }
    val volumeByRef = ThreadRequestVolume.planForMatter(volumeItems).associateBy { it.ref }
    val hasDays = requests.any { req -> resolvedByRef[req.ref]?.card?.deadline != null }

    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(22.dp)) {
        QuietSectionLabel("Needs you")
        for (request in requests) {
            key(request.ref) {
                val resolved = resolvedByRef[request.ref]
                RequestSettles(
                    Triple(resolved, resolved?.let { volumeByRef[it.ref] }, resolved?.isDiscarded(gone) == true),
                    isInline = { (it, entry, isDiscarded) ->
                        !isDiscarded && it?.isDrawnInline(entry) == true && entry?.mode != ThreadRequestVolume.Mode.Row
                    },
                ) { (ask, entry, isDiscarded) ->
                    if (isDiscarded) {
                        QuietNote("Draft discarded")
                    } else if (ask != null && ask.card != null) {
                        val presentation = entry?.presentation ?: ThreadRequestPresentation.Row
                        val plannedMode = entry?.mode ?: ThreadRequestVolume.Mode.Row
                        val day = requestDeadlineDay(ask.card?.deadline, zone)
                        if (plannedMode == ThreadRequestVolume.Mode.Row) {
                            MatterLinkRequestRow(
                                app = app,
                                ask = ask,
                                fallbackTitle = request.title ?: request.question ?: "Request",
                                day = day,
                                hasDays = hasDays,
                            )
                        } else {
                            val isBusy = states[ask.ref]?.isRunning == true || ask.ref in savingRefs
                            MatterInlineRequestRow(
                                app = app,
                                ask = ask,
                                fallbackTitle = request.title ?: request.question ?: "Request",
                                presentation = presentation,
                                plannedMode = plannedMode,
                                day = day,
                                hasDays = hasDays,
                                isBusy = isBusy,
                                isSentOnRecord = resolved?.closed?.sent != null,
                            )
                        }
                    } else {
                        val title = request.title ?: request.question ?: "Request"
                        DatedRow(
                            day = null,
                            hasDayColumn = hasDays,
                            emphasizedDay = true,
                            spokenDescription = title,
                            trailing = {
                                Box(Modifier.size(MIN_TOUCH_TARGET_DP.dp), contentAlignment = Alignment.Center) {
                                    Icon(
                                        painterResource(R.drawable.ic_chevron_right),
                                        contentDescription = null,
                                        modifier = Modifier.size(16.dp),
                                        tint = brand.muted,
                                    )
                                }
                            },
                            modifier = Modifier
                                .heightIn(min = MIN_TOUCH_TARGET_DP.dp)
                                .clickable(role = Role.Button) { app.pages.open(app.cardPage(request.ref)) },
                        ) {
                            RowWords(title, titleColor = brand.ink)
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun MatterLinkRequestRow(
    app: App,
    ask: RequestThreadItem,
    fallbackTitle: String,
    day: RowDay?,
    hasDays: Boolean,
) {
    val brand = Brand.current
    val title = ask.title ?: fallbackTitle
    val spoken = listOfNotNull(day?.let { "Due ${it.spokenDate}" }, title).joinToString(". ")
    val draftChannel = ask.draft?.channel
    val personParty = if (draftChannel == null) ask.card?.networkIdentity?.party else null
    DatedRow(
        day = day,
        hasDayColumn = hasDays,
        emphasizedDay = true,
        spokenDescription = spoken,
        trailing = {
            Box(Modifier.size(MIN_TOUCH_TARGET_DP.dp), contentAlignment = Alignment.Center) {
                Icon(
                    painterResource(R.drawable.ic_chevron_right),
                    contentDescription = null,
                    modifier = Modifier.size(16.dp),
                    tint = brand.muted,
                )
            }
        },
        modifier = Modifier
            .heightIn(min = MIN_TOUCH_TARGET_DP.dp)
            .clickable(role = Role.Button) { app.pages.open(app.cardPage(ask.ref)) },
    ) {
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
            if (draftChannel != null) {
                NetworkMarkIcon(draftChannel, size = 16.dp)
            } else if (personParty != null) {
                Face(personParty.name, personParty.kind == Party.Kind.ORGANIZATION, app.chats.pictures[personParty.picture?.id], 18.dp)
            }
            RowWords(title, titleColor = brand.ink)
        }
    }
}

@Composable
private fun MatterInlineRequestRow(
    app: App,
    ask: RequestThreadItem,
    fallbackTitle: String,
    presentation: ThreadRequestPresentation,
    plannedMode: ThreadRequestVolume.Mode,
    day: RowDay?,
    hasDays: Boolean,
    isBusy: Boolean,
    isSentOnRecord: Boolean,
) {
    val card = ask.card ?: return
    val brand = Brand.current
    val reducedMotion = isReducedMotion
    var rowState by remember(ask.ref) { mutableStateOf(ThreadRequestRowState()) }
    var hasCardLocalState by remember(ask.ref, card.cardVersion) { mutableStateOf(false) }
    val isEditing = app.draftEdits.isEditing(card.ref)
    val isSavingEdit = app.draftEdits.isSavingEdit(card.ref, card.cardVersion)
    val effectiveBusy = isBusy || isSavingEdit
    val hasLocalState = hasCardLocalState || isEditing
    val states by app.store.answers.states.collectAsStateWithLifecycle()
    val isHeld = holdsStill(states[ask.ref], app.store.answers.answerGiven(ask.ref), card)

    RechecksCalendar(card, app.pages, app.store.settingsModel, app.thread, app.matters, app::refresh)
    LaunchedEffect(card.cardVersion) {
        rowState = rowState.onCardVersionChanged()
    }
    LaunchedEffect(plannedMode, effectiveBusy, hasLocalState) {
        rowState = rowState.syncLocalPin(plannedMode, effectiveBusy, hasLocalState)
    }

    val isExpanded = rowState.isExpanded(plannedMode, effectiveBusy, hasLocalState)
    val showsCompactHeader = rowState.showsCompactHeader(plannedMode, effectiveBusy, hasLocalState)
    val defaultGate = when (presentation) {
        is ThreadRequestPresentation.InlineDraft -> presentation.needsExpansionBeforeApproval
        is ThreadRequestPresentation.InlineAction -> presentation.needsExpansionBeforeApproval
        ThreadRequestPresentation.Row -> false
    }
    val requiresExpandGate = rowState.requiresExpandGate(plannedMode, defaultGate)
    // His own message, on its way or gone, took its place.
    val replacing = app.replacing(ask.ref).takeIf { ask.isAnswerable }
    val title = ask.title ?: fallbackTitle
    val preview = when (presentation) {
        is ThreadRequestPresentation.InlineDraft -> presentation.collapsedPreview
        is ThreadRequestPresentation.InlineAction -> presentation.collapsedPreview
        ThreadRequestPresentation.Row -> ""
    }
    val spoken = listOfNotNull(day?.let { "Due ${it.spokenDate}" }, title).joinToString(". ")
    val draftChannel = ask.draft?.channel
    val personParty = if (draftChannel == null) card.networkIdentity?.party else null

    @Composable
    fun ExpandedBody(showHeader: Boolean) {
        Column(Modifier.fillMaxWidth()) {
            if (requiresExpandGate) {
                Column(
                    Modifier
                        .holdsHeight(replacing != null)
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(Brand.block))
                        .background(brand.card)
                        .padding(16.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    if (showHeader) {
                        BasicText(title, style = heading(brand.ink))
                    }
                    if (preview.isNotBlank()) {
                        ClippedWords(preview, own = replacing?.let { app.ownInPlaceOf(ask.ref) })
                    } else {
                        QuietNote("Long content collapsed until opened.")
                    }
                    if (replacing != null) AsideLine(replacing, textAlign = TextAlign.Start) else Pill(
                        text = if (presentation is ThreadRequestPresentation.InlineDraft) "Show full draft" else "Show details",
                        primary = false,
                    ) { rowState = rowState.expandFullContent() }
                }
            } else {
                RequestCard(
                    ask, app.store.answers,
                    cardNow = { app.cardToAnswerWithMatter(ask.ref) },
                    check = { app.check(ask.ref) },
                    discard = { option -> app.discard(option, card) },
                    signIns = app.store.signIns, refresh = app::refresh,
                    everyone = app.people.directory.orEmpty(), onLoadPeople = { app.people.loadDirectory() },
                    contextContent = { context -> AnswerParts(app, AnswerPart.of(context), say = null) },
                    visualContent = { visual -> AnswerParts(app, listOf(AnswerPart.Block(visual)), say = null) },
                    api = app.store::api,
                    onOpenMedia = { items, idx -> app.pages.open(RequestMediaPagerPage(items, idx)) },
                    adminRuns = app.store.adminRuns,
                    onOpenComputerScreen = { app.pages.open(ComputerScreenPage(it)) },
                    onOpenBrowserTurn = { app.pages.open(BrowserTurnPage(it)) },
                    onOpenEncryption = { app.pages.open(com.ericedouard.life.settings.EncryptionPage) },
                    onChooseCalendar = { app.openSettings(CALENDAR_SETTING) },
                    onSignInNetwork = { net -> app.openSettings(SettingsOpening(listOf(SettingsPath.ReconnectNetwork(net, NetworkName.of(net))))) },
                    draftEdits = app.draftEdits,
                    onCommitEdit = { app.commitDraftEdit() },
                    dictationHost = app.dictationHost,
                    onLocalActivityChanged = { active -> hasCardLocalState = active },
                    showHeader = showHeader, framed = false,
                    showDeadlineLine = day == null,
                    isSentOnRecord = isSentOnRecord,
                    isFaded = replacing != null,
                    replacing = replacing,
                    own = app.ownInPlaceOf(ask.ref),
                    onCheckWho = { app.pages.open(CardPage(it)) },
                    held = app.heldSendOf(card),
                    onRecover = app::openRecovery,
                    googleSignIn = { address, close -> GoogleSignIn(app, address, isForDraft = true, close = close) },
                    allowAutomation = { target, close -> ComputerStepSheet(app, AUTOMATION_STEP, automationTarget = target, close = close) },
                )
                if (rowState.isFullContentExpanded && (isHeld || (!isBusy && !hasCardLocalState))) {
                    // Out of sight while his answer runs, its room kept.
                    Pill("Show less", primary = false, if (isHeld) Modifier.alpha(0f).clearAndSetSemantics {} else Modifier) {
                        if (!isHeld) rowState = rowState.collapseFullContent(isBusy = isBusy, isEditing = hasCardLocalState)
                    }
                }
            }
            // His own words and everything else about it are on its page, as on the iPhone.
            QuietLinkRow("View request") { app.pages.open(app.cardPage(ask.ref)) }
        }
    }

    if (showsCompactHeader) {
        Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            DatedRow(
                day = day,
                hasDayColumn = hasDays,
                emphasizedDay = true,
                spokenDescription = spoken,
                trailing = {
                    Box(Modifier.size(MIN_TOUCH_TARGET_DP.dp), contentAlignment = Alignment.Center) {
                        Icon(
                            painterResource(R.drawable.ic_chevron_down),
                            contentDescription = null,
                            modifier = Modifier.size(16.dp).rotate(if (isExpanded) 180f else 0f),
                            tint = brand.muted,
                        )
                    }
                },
                modifier = Modifier
                    .heightIn(min = MIN_TOUCH_TARGET_DP.dp)
                    .clickable(
                        enabled = !(isExpanded && effectiveBusy),
                        role = Role.Button,
                        onClickLabel = if (isExpanded) "Fold" else "Expand",
                    ) {
                        if (isExpanded && !effectiveBusy && isEditing) {
                            app.draftEdits.setAside(card.ref)
                        }
                        rowState = rowState.toggleCompact(plannedMode, effectiveBusy, hasLocalState)
                    },
            ) {
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                    if (draftChannel != null) {
                        NetworkMarkIcon(draftChannel, size = 16.dp)
                    } else if (personParty != null) {
                        Face(personParty.name, personParty.kind == Party.Kind.ORGANIZATION, app.chats.pictures[personParty.picture?.id], 18.dp)
                    }
                    RowWords(title, titleColor = brand.ink)
                }
            }
            AnimatedVisibility(
                visible = isExpanded,
                enter = fadeIn(Motion.finiteSpec(Motion.standardSpec(), reducedMotion)) +
                    expandVertically(Motion.finiteSpec(Motion.standardSpec(), reducedMotion)),
                exit = fadeOut(Motion.finiteSpec(Motion.standardSpec(), reducedMotion)) +
                    shrinkVertically(Motion.finiteSpec(Motion.standardSpec(), reducedMotion)),
            ) {
                // Under its title, never under its day.
                DatedRow(day = null, hasDayColumn = hasDays) {
                    ExpandedBody(showHeader = false)
                }
            }
        }
    } else if (isExpanded) {
        // Initially expanded first request: no collapsible chevron header above it, matching iOS GroupedThread*Row.
        DatedRow(
            day = day,
            hasDayColumn = hasDays,
            emphasizedDay = true,
        ) {
            ExpandedBody(showHeader = true)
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
