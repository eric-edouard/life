package com.ericedouard.life.matters

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.ericedouard.life.App
import com.ericedouard.life.R
import com.ericedouard.life.answers.HisClock
import com.ericedouard.life.answers.isDiscarded
import com.ericedouard.life.blocks.AnswerPart
import com.ericedouard.life.blocks.AnswerParts
import com.ericedouard.life.blocks.SealedVisualBlock
import com.ericedouard.life.cards.CardPage
import com.ericedouard.life.cards.CardRow
import com.ericedouard.life.cards.RequestMediaPagerPage
import com.ericedouard.life.screen.ComputerScreenPage
import com.ericedouard.life.cards.cardToAnswer
import com.ericedouard.life.cards.RequestCard
import com.ericedouard.life.cards.hisClock
import com.ericedouard.life.thread.AskedFrom
import com.ericedouard.life.evidence.Evidence
import com.ericedouard.life.settings.AreYouSure
import com.ericedouard.life.settings.HiddenInLifeTarget
import com.ericedouard.life.settings.HiddenInLifeToggleRow
import com.ericedouard.life.settings.HowLifeHandles
import com.ericedouard.life.settings.SettingsRow
import com.ericedouard.life.shell.Page
import com.ericedouard.life.shell.PageFrame
import com.ericedouard.life.shell.ScrollingColumn
import com.ericedouard.life.thread.AskField
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.LocalOpenLink
import com.ericedouard.life.ui.MarkdownWords
import com.ericedouard.life.ui.Panel
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.QuietNote
import com.ericedouard.life.ui.SectionHeading
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.small
import com.ericedouard.life.ui.title
import com.ericedouard.life.voice.ReadAlongPlayButton
import com.ericedouard.life.voice.ReadAlongSource
import com.ericedouard.life.voice.RecordingPlayCoordinator
import com.ericedouard.life.voice.RecordingRef
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.net.URI
import java.time.Instant

/** A matter's page, `name` known before it is read: where it stands and who moves next, what waits on him, then what Life
 * knows of it, and what he tells it. What was read last shows at once; it is read again on each opening and when the thread changes. */
data class MatterPage(val id: String, val name: String? = null) : Page {
    @Composable override fun Content(app: App) {
        val matter = app.matters[id]
        val name = matter?.name ?: name
        var problem by remember(id) { mutableStateOf<String?>(null) }
        var attempt by remember(id) { mutableIntStateOf(0) }
        PageFrame(
            app,
            "Matter",
            field = {
                AskField(
                    app,
                    AskedFrom(open = id, title = name?.take(500)),
                    prompt = "Tell Life about this…",
                    matter = id,
                    isSendBlocked = matter == null && problem == null,
                )
            },
        ) { padding ->
            ScrollingColumn(padding) {
                val isOutOfReach by app.store.answers.isOutOfReach.collectAsStateWithLifecycle()
                // While the answer to his tap is lost, each time Life answers the thread may be the time it can say.
                val lostSince = if (app.matters.isUnsettled(id)) app.thread.pagesRead else 0
                LaunchedEffect(id, attempt, app.thread.page, isOutOfReach, lostSince) { problem = app.matters.read(id) }
                val clock = hisClock()
                val now = Instant.now()
                val hasDraft = matter?.requestsForOwner.orEmpty().any { app.thread.page?.card(it.ref)?.draft != null }
                Head(matter, name, hasDraft, clock, now)
                if (name != null) {
                    HiddenInLifeToggleRow(
                        app = app,
                        target = HiddenInLifeTarget.Matter(id, name),
                        isHidden = app.hiddenInLife?.matterIDs?.contains(id) == true,
                        isEnabled = !isOutOfReach,
                    )
                }
                problem?.let {
                    QuietNote(it)
                    Pill("Try again", primary = false) { attempt++ }
                }
                if (matter != null) {
                    Holder(app, matter)
                    Record(app, matter, clock, now)
                } else if (problem == null) QuietNote("Reading…")
            }
        }
    }
}

@Composable
private fun Head(matter: Matter?, name: String?, hasDraft: Boolean, clock: HisClock, now: Instant) {
    val brand = Brand.current
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        matter?.badge?.let { (words, tone) ->
            val color = when (tone) { MatterTone.Quiet -> brand.muted; MatterTone.Good -> brand.ok; MatterTone.Flag -> brand.flag }
            BasicText(words, Modifier.background(color.copy(alpha = 0.14f), CircleShape).padding(horizontal = 12.dp, vertical = 4.dp), style = small(color))
        }
        name?.let { SelectionContainer { BasicText(it, Modifier.semantics { heading() }, style = title(brand.ink)) } }
        matter?.about(clock, now)?.let { BasicText(it, style = small(brand.muted)) }
        if (matter != null) {
            BasicText(matter.mover, style = body(brand.ink))
            matter.moverDetail(clock, now, hasDraft)?.let { BasicText(it, style = small(brand.muted)) }
        }
    }
}

@Composable
private fun Record(app: App, matter: Matter, clock: HisClock, now: Instant) {
    val brand = Brand.current
    matter.closed?.let { Proof(app, it) }
    val gone by app.discards.gone.collectAsStateWithLifecycle()
    if (matter.requestsForOwner.isNotEmpty()) Section("Waiting on you") {
        for (request in matter.requestsForOwner) {
            val open = { app.pages.open(CardPage(request.ref)) }
            val card = app.thread.page?.card(request.ref)
            // Its draft is read and answered here, as on its own page; one he discarded leaves here too.
            if (card != null && card.isDiscarded(gone)) QuietNote("Draft discarded")
            else if (card?.draft != null) key(request.ref) {
                RequestCard(
                    card, app.store.answers, cardNow = { app.thread.page.cardToAnswer(request.ref) }, check = { app.check(request.ref) },
                    discard = { option -> card.card?.let { app.discard(option, it) } },
                    signIns = app.store.signIns, refresh = app::refresh,
                    api = app.store::api,
                    onOpenMedia = { items, idx -> app.pages.open(RequestMediaPagerPage(items, idx)) },
                    adminRuns = app.store.adminRuns,
                    onOpenComputerScreen = { app.pages.open(ComputerScreenPage) },
                    visualContent = { visual -> AnswerParts(app, listOf(AnswerPart.Block(visual)), say = null) },
                    draftEdits = app.draftEdits,
                    onCommitEdit = { app.commitDraftEdit() },
                    dictationHost = app.dictationHost,
                )
            } else if (card != null) CardRow(card, app.store.answers, onClick = open) else Opens(request.title ?: request.question ?: request.ref, open)
        }
    }
    val visual = matter.activeVisual
    if (visual == null) {
        matter.goal?.text?.trim()?.ifEmpty { null }?.let {
            Section("The goal") { SelectionContainer { BasicText(it, style = body(brand.ink)) } }
        }
    } else {
        SealedVisualBlock(app, visual)
        val featured = matter.featuredSources
        if (featured.isNotEmpty()) Section("Sources") {
            featured.forEach { Source(app, it, it.about(clock, now)) { app.openRef(it.ref) } }
        }
    }
    matter.watch?.let { watch ->
        Section("Waiting for") {
            Panel {
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Icon(painterResource(R.drawable.ic_clock), contentDescription = null, Modifier.padding(top = 4.dp).size(16.dp), tint = brand.muted)
                    Column {
                        BasicText(watch.expects, style = body(brand.ink))
                        watch.detail(clock, now)?.let { BasicText(it, style = small(brand.muted)) }
                    }
                }
            }
        }
    }
    matter.worker?.let { Section(if (it.branch == null) "Agent progress" else "Coding progress") { Worker(matter, it) } }
    if (visual == null && matter.situation.isNotEmpty()) Section("Overview") {
        AnswerParts(app, remember(matter.situation) { AnswerPart.of(matter.situation.joinToString("\n\n") { it.markdown }) }, say = null)
    }
    val asks = matter.newAsks(app.thread.entries)
    if (matter.said.isNotEmpty() || asks.isNotEmpty()) Section("Conversation") {
        matter.said.forEach { Told(it.words, listOfNotNull("Redraft".takeIf { _ -> it.kind == "redraft" }, clock.nearMoment(it.at, now)).joinToString(" · ")) }
        asks.forEach { Told(it.words.ifEmpty { it.files.joinToString { file -> file.name } }, it.standing(app.thread::waitsFor)) }
    }
    if (visual != null) {
        val remaining = matter.remainingSources
        if (matter.steps.isNotEmpty() || remaining.isNotEmpty()) {
            var detailsOpen by rememberSaveable(matter.id) { mutableStateOf(false) }
            Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                Pill(if (detailsOpen) "Hide details" else "Details", primary = false) { detailsOpen = !detailsOpen }
                if (detailsOpen) {
                    if (matter.steps.isNotEmpty()) Section("Steps") { matter.steps.forEach { Step(it) } }
                    if (remaining.isNotEmpty()) Section("Evidence") { remaining.forEach { Source(app, it, it.about(clock, now)) { app.openRef(it.ref) } } }
                }
            }
        }
    } else {
        if (matter.steps.isNotEmpty()) Section("Steps") { matter.steps.forEach { Step(it) } }
        if (matter.sources.isNotEmpty()) Section("Evidence") {
            matter.sources.forEach { Source(app, it, it.about(clock, now)) { app.openRef(it.ref) } }
        }
        if (matter.unknowns.isNotEmpty()) Section("Open questions") { matter.unknowns.forEach { BasicText("• $it", style = body(brand.muted)) } }
    }
    HowLifeHandles(
        app = app,
        title = "How Life handles this",
        own = setOf("matter:${matter.id}"),
        reaching = emptySet(),
        scope = "matter:${matter.id}",
    )
}

@Composable
private fun Section(title: String, content: @Composable () -> Unit) = Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
    SectionHeading(title)
    content()
}

@Composable
private fun Opens(words: String, onClick: () -> Unit) {
    val brand = Brand.current
    BasicText(
        words,
        Modifier.fillMaxWidth().clip(RoundedCornerShape(Brand.block)).background(brand.card).clickable(role = Role.Button, onClick = onClick)
            .heightIn(min = 48.dp).padding(16.dp),
        style = body(brand.ink),
    )
}

/** A matter in a list, its name once known. A tap opens its page. */
@Composable
fun MatterRow(app: App, id: String, name: String?) = Opens(name ?: "Matter") { app.pages.open(MatterPage(id, name)) }

/** Who moves it next is his to change, and so is its end, each asked first. Nothing goes while his computer is out of reach. */
@Composable
private fun Holder(app: App, matter: Matter) {
    val brand = Brand.current
    val isOutOfReach by app.store.answers.isOutOfReach.collectAsStateWithLifecycle()
    var closing by rememberSaveable { mutableStateOf<String?>(null) }
    val isChanging = app.matters.isChanging(matter.id)
    val mayHaveGone = app.matters.mayHaveGone(matter.id)
    val canChange = !matter.isClosed && !isChanging && !isOutOfReach && !mayHaveGone
    // "Are you sure?" never comes back by itself.
    LaunchedEffect(canChange) { if (!canChange) closing = null }
    val problem = app.matters.problem(matter.id)
    val says = when {
        isChanging -> "Saving…"
        mayHaveGone -> "$problem It may have gone through. This page says so once your computer answers."
        // He can tap again, knowing a slow one may still be running.
        app.matters.isUnsettled(matter.id) -> "$problem Life may still be at it."
        else -> problem
    }
    says?.let { BasicText(it, Modifier.semantics { liveRegion = LiveRegionMode.Polite }, style = small(if (isChanging) brand.muted else brand.flag)) }
    if (isOutOfReach && !isChanging && !matter.isClosed) BasicText("Your computer can’t be reached. You can change this once it’s back.", style = small(brand.muted))
    if (!canChange) return
    val isHis = matter.control == "owner"
    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Pill(if (isHis) "Let Life handle it" else "I’m handling it", primary = false) { app.matters.hold(matter.id, !isHis) }
        Pill("Mark matter done", primary = matter.lifecycle == "closing" && matter.requestsForOwner.isEmpty()) { closing = DONE }
        Pill("Drop matter", primary = false) { closing = DROPPED }
    }
    closing?.let { how ->
        val isDropped = how == DROPPED
        AreYouSure(
            if (isDropped) "Drop “${matter.name}”?" else "Close “${matter.name}”?",
            if (isDropped) "Every open step ends as won’t be done, and its to-do items leave your list." else "Every open step ends as done, and its to-do items are ticked.",
            if (isDropped) "Drop it" else "Mark done", isDestructive = true,
        ) { isYes ->
            closing = null
            if (isYes) app.matters.close(matter.id, isDropped)
        }
    }
}

private const val DONE = "done"
private const val DROPPED = "dropped"

/** His words on it, and when, or what they came to. */
@Composable
private fun Told(words: String, note: String) {
    val brand = Brand.current
    Column(Modifier.fillMaxWidth().padding(start = 48.dp), Arrangement.spacedBy(4.dp), Alignment.End) {
        SelectionContainer {
            BasicText(words, Modifier.background(brand.tint, RoundedCornerShape(Brand.block)).padding(horizontal = 12.dp, vertical = 8.dp), style = body(brand.ink))
        }
        BasicText(note, style = small(brand.muted))
    }
}

/** What shows it ended, when that was not his own word: each record in Life's words, at his ask. */
@Composable
private fun Proof(app: App, closed: Matter.Closed) {
    if (closed.proof == "owner" || closed.refs.isEmpty()) return
    var isShown by rememberSaveable { mutableStateOf(false) }
    Pill(if (isShown) "Hide what proved it" else "What proved it", primary = false) { isShown = !isShown }
    if (isShown) closed.refs.map { it.ref }.distinct().forEach { Evidence(app, it) }
}

@Composable
private fun Worker(matter: Matter, agent: Matter.Agent) = Panel {
    val brand = Brand.current
    val open = LocalOpenLink.current
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        BasicText(agent.name ?: agent.title, style = body(brand.ink))
        BasicText(matter.workerStands, style = small(if (matter.workerStands == "Working now") brand.ok else brand.muted))
        agent.branch?.let { BasicText(it, style = small(brand.muted).copy(fontFamily = Brand.mono)) }
        matter.workerSays?.let { MarkdownWords(it) }
        agent.page?.let { page -> Pill(runCatching { URI(page).host }.getOrNull() ?: "Open link", primary = false) { open(page) } }
    }
}

@Composable
private fun Step(step: Matter.Step) {
    val brand = Brand.current
    val isDone = step.ending != null
    Row(
        Modifier.fillMaxWidth().semantics(mergeDescendants = true) { if (isDone) stateDescription = "Done" },
        Arrangement.spacedBy(8.dp),
    ) {
        BasicText(if (isDone) "✓" else "•", style = body(if (isDone) brand.ok else brand.ink))
        Column {
            BasicText(step.text, style = body(if (isDone) brand.muted else brand.ink))
            step.said?.let { BasicText("“$it”", style = small(brand.muted)) }
            BasicText(step.about, style = small(brand.muted))
        }
    }
}

/** Verbatim evidence row (`MatterEvidenceRow.swift`): optional 48dp Play/Pause disc for pendant audio, quote, channel glyph, opens source on tap. */
@Composable
private fun Source(app: App, source: Matter.Source, about: String, onClick: () -> Unit) {
    val brand = Brand.current
    val scope = rememberCoroutineScope()
    val clipSource = remember(source.audio, source.quote) {
        source.audio?.let { audio ->
            RecordingRef.normalizeUuid(audio.jobId)?.let { job ->
                ReadAlongSource(
                    audio = ReadAlongSource.Audio.Clip(job, audio.start, audio.end),
                    text = source.quote.orEmpty(),
                    words = null,
                )
            }
        }
    }
    val playback = app.store.playback
    val pairingId = app.store::currentVoicePairingId
    val coordinator = app.store.recordingPlay
    val playId = clipSource?.playbackID
    val isCurrent = playId != null && playback.playingID == playId
    val isPlaying = isCurrent && playback.isPlaying
    var isFetching by remember(playId) { mutableStateOf(false) }
    var showSpinner by remember(playId) { mutableStateOf(false) }
    var failed by remember(playId) { mutableStateOf(false) }
    var latestAttempt by remember(playId) { mutableStateOf(0L) }
    var isAlive by remember(playId) { mutableStateOf(true) }

    LaunchedEffect(isFetching) {
        if (isFetching) {
            delay(250L)
            showSpinner = true
        } else {
            showSpinner = false
        }
    }

    DisposableEffect(playId, coordinator) {
        isAlive = true
        onDispose {
            isAlive = false
            coordinator.cancel(playId)
        }
    }

    val channelIcon = when (source.channel?.lowercase()) {
        "gmail", "mail", "email" -> R.drawable.ic_mail
        "voice", "pendant", "heard" -> R.drawable.ic_wave
        null -> if (clipSource != null) R.drawable.ic_wave else null
        else -> R.drawable.ic_chat
    }

    Row(
        Modifier.fillMaxWidth(),
        Arrangement.spacedBy(12.dp),
        Alignment.CenterVertically,
    ) {
        if (clipSource != null && playId != null) {
            ReadAlongPlayButton(
                isPlaying = isPlaying,
                isFetching = isFetching,
                showSpinner = showSpinner,
                failed = failed,
                ink = brand.ink,
                discBackground = brand.card,
                onClick = {
                    when {
                        isPlaying -> playback.pause()
                        isCurrent -> scope.launch { playback.resume() }
                        isFetching -> Unit
                        else -> {
                            val expectedPairing = pairingId()
                            if (expectedPairing == null) {
                                failed = true
                            } else {
                                val attempt = coordinator.claim()
                                latestAttempt = attempt
                                isFetching = true
                                failed = false
                                scope.launch {
                                    val played = coordinator.playClip(clipSource, 0.0, attempt, expectedPairing) { isAlive }
                                    if (!isAlive) return@launch
                                    if (attempt == latestAttempt) isFetching = false
                                    if (!played && attempt == latestAttempt && coordinator.isCurrent(attempt, expectedPairing)) failed = true
                                }
                            }
                        }
                    }
                },
            )
        }
        Row(
            Modifier
                .weight(1f)
                .clip(RoundedCornerShape(Brand.control))
                .clickable(onClickLabel = "Open the original", role = Role.Button, onClick = onClick)
                .height(IntrinsicSize.Min)
                .heightIn(min = 48.dp)
                .padding(vertical = 4.dp),
            Arrangement.spacedBy(12.dp),
            Alignment.Top,
        ) {
            if (clipSource == null) {
                Box(
                    Modifier
                        .width(2.dp)
                        .fillMaxHeight()
                        .heightIn(min = 32.dp)
                        .padding(top = 4.dp)
                        .background(brand.muted, CircleShape),
                )
            }
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                source.quote?.trim()?.ifEmpty { null }?.let { BasicText("“$it”", style = body(brand.ink)) }
                    ?: BasicText("Open what Life read", style = body(brand.ink))
                Row(
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    if (channelIcon != null) {
                        Icon(
                            painterResource(channelIcon),
                            contentDescription = null,
                            modifier = Modifier.size(12.dp),
                            tint = brand.muted,
                        )
                    }
                    BasicText(about, style = small(brand.muted))
                }
            }
        }
    }
}
