package com.ericedouard.life.matters

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.Icon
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
import androidx.compose.ui.draw.clip
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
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
import com.ericedouard.life.cards.CardPage
import com.ericedouard.life.cards.CardRow
import com.ericedouard.life.cards.hisClock
import com.ericedouard.life.connector.AskedFrom
import com.ericedouard.life.connector.Matter
import com.ericedouard.life.evidence.Evidence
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
import java.net.URI
import java.time.Instant

/** A matter's page, `name` known before it is read: where it stands and who moves next, what waits on him, then what Life
 * knows of it. What was read last shows at once; it is read again on each opening and when the thread changes. */
data class MatterPage(val id: String, val name: String? = null) : Page {
    @Composable override fun Content(app: App) {
        val matter = app.matters[id]
        val name = matter?.name ?: name
        PageFrame(app, "Matter", field = { AskField(app, AskedFrom(open = id, title = name?.take(500)), prompt = "Ask Life about this…") }) { padding ->
            ScrollingColumn(padding) {
                var problem by remember(id) { mutableStateOf<String?>(null) }
                var attempt by remember(id) { mutableIntStateOf(0) }
                LaunchedEffect(id, attempt, app.thread.page) { problem = app.matters.read(id) }
                val clock = hisClock()
                val now = Instant.now()
                Head(matter, name, clock, now)
                problem?.let {
                    QuietNote(it)
                    Pill("Try again", primary = false) { attempt++ }
                }
                if (matter != null) Record(app, matter, clock, now) else if (problem == null) QuietNote("Reading…")
            }
        }
    }
}

@Composable
private fun Head(matter: Matter?, name: String?, clock: HisClock, now: Instant) {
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
            matter.moverDetail(clock, now)?.let { BasicText(it, style = small(brand.muted)) }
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
            if (card != null) CardRow(card, app.store.answers, card.isDiscarded(gone), open) else Opens(request.title ?: request.question ?: request.ref, open)
        }
    }
    matter.goal?.text?.trim()?.ifEmpty { null }?.let {
        Section("The goal") { SelectionContainer { BasicText(it, style = body(brand.ink)) } }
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
    if (matter.situation.isNotEmpty()) Section("Overview") {
        AnswerParts(app, remember(matter.situation) { AnswerPart.of(matter.situation.joinToString("\n\n") { it.markdown }) }, say = null)
    }
    if (matter.steps.isNotEmpty()) Section("Steps") { matter.steps.forEach { Step(it) } }
    if (matter.sources.isNotEmpty()) Section("Evidence") { matter.sources.forEach { Source(it, it.about(clock, now)) { app.openRef(it.ref) } } }
    if (matter.unknowns.isNotEmpty()) Section("Open questions") { matter.unknowns.forEach { BasicText("• $it", style = body(brand.muted)) } }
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

/** Words quoted from a record, which a tap opens. */
@Composable
private fun Source(source: Matter.Source, about: String, onClick: () -> Unit) {
    val brand = Brand.current
    Row(
        Modifier.fillMaxWidth().clip(RoundedCornerShape(Brand.control)).clickable(onClickLabel = "Open the original", role = Role.Button, onClick = onClick)
            .heightIn(min = 48.dp).padding(vertical = 4.dp),
        Arrangement.spacedBy(8.dp), Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f)) {
            source.quote?.trim()?.ifEmpty { null }?.let { BasicText("“$it”", style = body(brand.ink)) }
                ?: BasicText("Open what Life read", style = body(brand.ink))
            BasicText(about, style = small(brand.muted))
        }
    }
}
