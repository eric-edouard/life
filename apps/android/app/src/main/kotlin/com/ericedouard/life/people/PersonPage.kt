package com.ericedouard.life.people

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.EnterTransition
import androidx.compose.animation.fadeIn
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.ericedouard.life.App
import com.ericedouard.life.answers.NetworkName
import com.ericedouard.life.answers.Party
import com.ericedouard.life.answers.isDiscarded
import com.ericedouard.life.blocks.AnswerPart
import com.ericedouard.life.blocks.AnswerParts
import com.ericedouard.life.blocks.LifeBlock
import com.ericedouard.life.blocks.SealedVisualBlock
import com.ericedouard.life.cards.CardRow
import com.ericedouard.life.cards.cardPage
import com.ericedouard.life.thread.AskedFrom
import com.ericedouard.life.messaging.ChatTarget
import com.ericedouard.life.evidence.Evidence
import com.ericedouard.life.matters.MatterRow
import com.ericedouard.life.messaging.ChatInfo
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.connector.proposePluginAction
import com.ericedouard.life.settings.HiddenInLifeTarget
import com.ericedouard.life.settings.HiddenInLifeToggleRow
import com.ericedouard.life.settings.HowLifeHandles
import com.ericedouard.life.settings.SettingsRow
import com.ericedouard.life.settings.pluginSymbolDrawable
import com.ericedouard.life.settings.lives.PersonLifeSection
import com.ericedouard.life.settings.hub.livesScene
import com.ericedouard.life.shell.Page
import com.ericedouard.life.shell.PageFrame
import com.ericedouard.life.shell.ScrollingColumn
import com.ericedouard.life.thread.AskField
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.DatedRow
import com.ericedouard.life.ui.Face
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.PluginAnnotation
import com.ericedouard.life.ui.PluginAnnotationPills
import com.ericedouard.life.ui.PluginAnnotationSheet
import com.ericedouard.life.ui.QuietNote
import com.ericedouard.life.ui.RowDay
import com.ericedouard.life.ui.RowWords
import com.ericedouard.life.ui.SectionHeading
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.heading
import com.ericedouard.life.ui.small
import com.ericedouard.life.ui.title
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** A person's or an organization's page, `name` known before it is read. When opened from a chat, exposes "Chat settings". */
data class PersonPage(val ref: String, val name: String? = null, val chatTarget: ChatTarget? = null) : Page {
    @Composable override fun Content(app: App) {
        // Seed disk cache synchronously before reading `app.people[ref]` so cached opens render crisp on frame 0.
        remember(ref) { app.people.seedCached(ref) }
        val read = app.people[ref]
        val party = read?.party ?: app.people.directory?.firstOrNull { it.ref == ref }
        val shownReach = app.people.reach(ref)
        val hasReachRow = shownReach.isNotEmpty() || read?.people?.isNotEmpty() == true
        val displayName = party?.name ?: name
        val subjectRef = read?.party?.ref ?: ref
        val isHidden = app.hiddenInLife?.personRefs?.contains(subjectRef) == true
        val chatModel = remember(chatTarget) { chatTarget?.let(app.chats::page) }
        val chat = chatModel?.chat
        var isChatInfoOpen by rememberSaveable { mutableStateOf(false) }
        var selectedAnnotation by remember(ref) { mutableStateOf<PluginAnnotation?>(null) }
        var problem by remember(ref) { mutableStateOf<String?>(null) }
        var attempt by remember(ref) { mutableIntStateOf(0) }
        val prompt = displayName?.let { "Ask Life about $it…" } ?: "Ask Life about this person…"
        val portraits = remember(ref) { PortraitOpening() }
        var opensOnText by remember(ref) { mutableStateOf(false) }
        // Only animate late arrivals when this opening waited cold; cached opens draw crisp on frame 0.
        var didWaitForLate by remember(ref) { mutableStateOf(read == null && !app.people.hasNoPage(ref)) }
        var didWaitForReach by remember(ref) { mutableStateOf(read == null && !hasReachRow && !app.people.hasNoPage(ref)) }
        LaunchedEffect(read?.top == null, read != null) {
            if (read != null && read.top == null) opensOnText = true
        }
        LaunchedEffect(read?.portrait, read != null) {
            if (read != null) portraits.take(read.portrait)
        }
        LaunchedEffect(read == null) {
            if (read == null && !app.people.hasNoPage(ref)) didWaitForLate = true
        }
        LaunchedEffect(read == null, hasReachRow) {
            if (read == null && !hasReachRow && !app.people.hasNoPage(ref)) didWaitForReach = true
        }
        PageFrame(
            app,
            "Profile",
            field = {
                AskField(
                    app,
                    AskedFrom(open = ref, title = displayName?.take(500)),
                    prompt = prompt,
                    isSendBlocked = read == null && problem == null && !app.people.hasNoPage(ref),
                )
            },
        ) { padding ->
            ScrollingColumn(padding) {
                LaunchedEffect(ref, attempt) {
                    problem = null
                    if (app.people[ref] == null && !app.people.hasNoPage(ref)) {
                        coroutineScope {
                            launch { app.people.readReach(ref) }
                            launch { problem = app.people.read(ref) }
                        }
                    } else {
                        problem = app.people.read(ref)
                    }
                }
                if (app.people.hasNoPage(ref)) return@ScrollingColumn Evidence(app, ref)
                if (displayName != null) Head(app, party, displayName, facts = read?.facts(), isHidden = isHidden)
                if (read != null && read.annotations.isNotEmpty()) {
                    PluginAnnotationPills(
                        annotations = read.annotations,
                        symbolDrawable = ::pluginSymbolDrawable,
                    ) { selectedAnnotation = it }
                }
                AnimatedVisibility(
                    visible = hasReachRow,
                    enter = if (didWaitForReach) fadeIn() else EnterTransition.None,
                ) {
                    ReachRow(app, shownReach, read?.people.orEmpty(), name = displayName)
                }
                problem?.let {
                    QuietNote(it)
                    Pill("Try again", primary = false) { attempt++ }
                }
                if (read == null && problem == null) {
                    var showSpinner by remember(ref) { mutableStateOf(false) }
                    LaunchedEffect(ref) {
                        delay(PAGE_LOADING_WAIT_MS)
                        showSpinner = true
                    }
                    if (showSpinner) {
                        Box(Modifier.fillMaxWidth().padding(vertical = 16.dp), Alignment.Center) {
                            CircularProgressIndicator(
                                Modifier.size(20.dp).semantics { contentDescription = "Loading details" },
                                color = Brand.current.muted,
                                strokeWidth = 2.dp,
                            )
                        }
                    }
                }
                AnimatedVisibility(
                    visible = read != null,
                    enter = if (didWaitForLate) fadeIn() else EnterTransition.None,
                ) {
                    read?.let { loaded ->
                        val top = if (opensOnText) null else loaded.top
                        val portrait = portraits.showing(loaded.portrait)
                        Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(16.dp)) {
                            Known(app, loaded, top, portrait)
                        }
                    }
                }
                val isOutOfReach by app.store.answers.isOutOfReach.collectAsStateWithLifecycle()
                if (subjectRef != "person:me") {
                    party?.takeIf { it.kind == Party.Kind.PERSON }?.let { PersonLifeSection(livesScene(app), it) }
                    HowLifeHandles(
                        app = app,
                        title = "How Life handles this",
                        own = setOf(subjectRef),
                        reaching = emptySet(),
                        scope = subjectRef,
                    )
                    if (displayName != null) {
                        HiddenInLifeToggleRow(
                            app = app,
                            target = HiddenInLifeTarget.Person(subjectRef, displayName),
                            isHidden = isHidden,
                            isEnabled = !isOutOfReach,
                        )
                    }
                }
                if (chatModel != null && chat != null) {
                    SettingsRow("Chat settings", chat.networks.joinToString(" · ") { NetworkName.of(it) }.ifEmpty { null }) { isChatInfoOpen = true }
                }
            }
        }
        if (isChatInfoOpen && chatModel != null && chat != null) {
            ChatInfo(app, chatModel, chat) { isChatInfoOpen = false }
        }
        selectedAnnotation?.let { annotation ->
            PluginAnnotationSheet(
                annotation = annotation,
                isOutOfReach = app.thread.outOfReachSince != null,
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

@Composable
private fun Head(app: App, party: Party?, name: String, facts: String? = null, isHidden: Boolean = false) {
    val brand = Brand.current
    Column(Modifier.fillMaxWidth(), Arrangement.spacedBy(8.dp), Alignment.CenterHorizontally) {
        // Its room is kept until Life says what they are.
        Box(Modifier.heightIn(min = 96.dp)) { if (party != null) PartyFace(app, party, 96.dp) }
        SelectionContainer { BasicText(name, Modifier.semantics { heading() }, style = title(brand.ink).copy(textAlign = TextAlign.Center)) }
        party?.line?.let { BasicText(it, style = body(brand.muted).copy(textAlign = TextAlign.Center)) }
        facts?.let { BasicText(it, style = small(brand.muted).copy(textAlign = TextAlign.Center)) }
        if (isHidden) BasicText("Hidden in Life", style = small(brand.muted))
    }
}

/** Pending cards, where things stand, lately (private days covered), portrait, matters, and details. */
@Composable
private fun Known(app: App, read: PersonNow, top: PersonNow.Top?, portrait: PersonNow.Portrait?) {
    val brand = Brand.current
    val gone by app.discards.gone.collectAsStateWithLifecycle()
    read.requestsForOwner.mapNotNull { app.thread.page?.card(it.ref) }.forEach { ask ->
        CardRow(ask, app.store.answers, ask.isDiscarded(gone)) { app.pages.open(app.cardPage(ask.ref)) }
    }
    if (top != null) {
        WhereThingsStand(top)
        if (top.lately.isNotEmpty()) RecentDays(top)
        if (portrait != null && !portrait.isEmpty) PersonPortraitView(app, portrait, read)
        ActiveMatters(app, read)
    } else {
        ActiveMatters(app, read)
        if (read.situation.isNotEmpty()) {
            AnswerParts(app, remember(read.situation) { AnswerPart.of(read.situation.joinToString("\n\n") { it.markdown }) }, say = null)
        }
        if (portrait != null && !portrait.isEmpty) PersonPortraitView(app, portrait, read)
    }
    if (read.detailsBelow.isNotEmpty()) {
        SelectionContainer {
            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                read.detailsBelow.forEach { BasicText(it.text, style = small(brand.muted)) }
            }
        }
    }
}

@Composable
private fun ActiveMatters(app: App, read: PersonNow) {
    if (read.open.isEmpty()) return
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        SectionHeading("Active matters")
        BasicText("Quiet matters aren’t shown.", style = small(Brand.current.muted))
        read.open.take(MATTERS_SHOWN).forEach { matter ->
            MatterRow(app, matter.id, matter.name)
        }
    }
}

@Composable
private fun WhereThingsStand(top: PersonNow.Top) {
    val brand = Brand.current
    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
            BasicText(top.headline, Modifier.semantics { heading() }, style = heading(brand.ink))
            if (top.text.isNotBlank()) BasicText(top.text, style = body(brand.ink))
        }
        if (top.rows.isNotEmpty()) {
            Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                top.rows.forEach { row ->
                    Row(
                        Modifier.fillMaxWidth().semantics(mergeDescendants = true) { contentDescription = row.spoken() },
                        verticalAlignment = Alignment.Top,
                    ) {
                        BasicText(row.label(), Modifier.width(68.dp), style = small(brand.muted))
                        Spacer(Modifier.width(12.dp))
                        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                            BasicText(row.title, style = body(brand.ink).copy(fontWeight = FontWeight.SemiBold))
                            if (row.text.isNotBlank()) BasicText(row.text, style = small(brand.muted))
                        }
                    }
                }
            }
        }
    }
}

/** Recent days with private days covered until explicitly tapped (keyed by full day record so rewrites re-cover). */
@Composable
private fun RecentDays(top: PersonNow.Top) {
    val brand = Brand.current
    var uncovered by remember(top.lately) { mutableStateOf(emptySet<PersonNow.Top.RecentDay>()) }
    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(16.dp)) {
        BasicText("Lately", Modifier.semantics { heading() }, style = heading(brand.ink))
        top.lately.forEach { day ->
            val isCovered = day.isPrivate && day !in uncovered
            val rowDay = RowDay(day.number(), day.month().takeIf { top.spansMonths && it.isNotBlank() }, day.spoken(isCovered))
            DatedRow(
                day = rowDay,
                hasDayColumn = true,
                spokenDescription = if (isCovered) null else day.spoken(isCovered = false),
            ) {
                if (isCovered) {
                    Box(
                        Modifier
                            .fillMaxWidth()
                            .heightIn(min = 48.dp)
                            .clickable(role = Role.Button) { uncovered = uncovered + day }
                            .clearAndSetSemantics { contentDescription = day.spoken(isCovered = true) },
                        contentAlignment = Alignment.CenterStart,
                    ) {
                        BasicText(PersonNow.Top.RecentDay.COVER, style = small(brand.muted))
                    }
                } else {
                    RowWords(day.title, day.text)
                }
            }
        }
    }
}

@Composable
private fun PersonPortraitView(app: App, portrait: PersonNow.Portrait, person: PersonNow) {
    val brand = Brand.current
    var openYears by remember(portrait.shownSince) { mutableStateOf(emptySet<Int>()) }
    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(20.dp)) {
        portrait.picture?.takeIf { it.html.isNotBlank() }?.let { picture ->
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    BasicText(picture.title, Modifier.semantics { heading() }, style = heading(brand.ink))
                    BasicText(picture.caption, style = small(brand.muted))
                }
                SealedVisualBlock(
                    app = app,
                    visual = LifeBlock.Visual(
                        html = picture.html,
                        fallback = "The picture isn’t showing right now.",
                        title = picture.title,
                        refs = emptyList(),
                    ),
                )
            }
        }
        portrait.about?.let { about ->
            Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                BasicText(about.title, Modifier.semantics { heading() }, style = heading(brand.ink))
                about.lines.forEach { line ->
                    Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                        BasicText(line.title, style = body(brand.ink).copy(fontWeight = FontWeight.SemiBold))
                        if (line.text.isNotBlank()) BasicText(line.text, style = small(brand.muted))
                    }
                }
                about.quote?.let { quote ->
                    Column(Modifier.padding(top = 4.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        BasicText("“${quote.text}”", style = body(brand.ink))
                        BasicText(quote.source(), style = small(brand.muted))
                    }
                }
            }
        }
        if (portrait.years.isNotEmpty()) {
            Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                BasicText("Your years", Modifier.semantics { heading() }, style = heading(brand.ink))
                portrait.years.forEach { year ->
                    val isOpen = year.from in openYears
                    val days = person.daysInTouch(year)
                    Column(
                        Modifier
                            .fillMaxWidth()
                            .heightIn(min = 48.dp)
                            .clickable(role = Role.Button) {
                                openYears = if (isOpen) openYears - year.from else openYears + year.from
                            }
                            .padding(vertical = 6.dp),
                        verticalArrangement = Arrangement.spacedBy(4.dp),
                    ) {
                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                            BasicText(year.label, style = body(brand.ink).copy(fontWeight = FontWeight.SemiBold))
                            if (days != null) BasicText(days, style = small(brand.muted))
                        }
                        if (isOpen && year.text.isNotBlank()) {
                            BasicText(year.text, style = small(brand.muted))
                        }
                    }
                }
            }
        }
    }
}

/** Their picture once it is read, else their initial. */
@Composable
fun PartyFace(app: App, party: Party, size: Dp, modifier: Modifier = Modifier) {
    val picture = party.picture?.id
    if (picture != null) LaunchedEffect(picture) { app.chats.pictures.want(listOf(picture)) }
    Face(party.name, party.kind == Party.Kind.ORGANIZATION, app.chats.pictures[picture], size, modifier)
}

private const val MATTERS_SHOWN = 3
private const val PAGE_LOADING_WAIT_MS = 300L
