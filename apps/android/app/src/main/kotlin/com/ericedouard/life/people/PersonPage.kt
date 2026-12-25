package com.ericedouard.life.people

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.selection.SelectionContainer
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
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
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
import com.ericedouard.life.cards.CardPage
import com.ericedouard.life.cards.CardRow
import com.ericedouard.life.connector.AskedFrom
import com.ericedouard.life.connector.ChatTarget
import com.ericedouard.life.connector.PersonNow
import com.ericedouard.life.evidence.Evidence
import com.ericedouard.life.matters.MatterRow
import com.ericedouard.life.messaging.ChatInfo
import com.ericedouard.life.settings.HiddenInLifeTarget
import com.ericedouard.life.settings.SettingsRow
import com.ericedouard.life.shell.Page
import com.ericedouard.life.shell.PageFrame
import com.ericedouard.life.shell.ScrollingColumn
import com.ericedouard.life.thread.AskField
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Face
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.QuietNote
import com.ericedouard.life.ui.SectionHeading
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.small
import com.ericedouard.life.ui.title

/** A person's or an organization's page, `name` known before it is read. When opened from a chat, exposes "Chat settings". */
data class PersonPage(val ref: String, val name: String? = null, val chatTarget: ChatTarget? = null) : Page {
    @Composable override fun Content(app: App) {
        val read = app.people[ref]
        val name = read?.party?.name ?: name
        val chatModel = remember(chatTarget) { chatTarget?.let(app.chats::page) }
        val chat = chatModel?.chat
        var isChatInfoOpen by rememberSaveable { mutableStateOf(false) }
        PageFrame(app, "Profile", field = { AskField(app, AskedFrom(open = ref, title = name?.take(500))) }) { padding ->
            ScrollingColumn(padding) {
                var problem by remember(ref) { mutableStateOf<String?>(null) }
                var attempt by remember(ref) { mutableIntStateOf(0) }
                LaunchedEffect(ref, attempt) {
                    problem = null
                    problem = app.people.read(ref)
                }
                if (app.people.hasNoPage(ref)) return@ScrollingColumn Evidence(app, ref)
                if (name != null) Head(app, read?.party, name)
                if (chatModel != null && chat != null) {
                    SettingsRow("Chat settings", chat.networks.joinToString(" · ") { NetworkName.of(it) }.ifEmpty { null }) { isChatInfoOpen = true }
                }
                val isOutOfReach by app.store.answers.isOutOfReach.collectAsStateWithLifecycle()
                LaunchedEffect(app.hiddenInLife == null) {
                    if (app.hiddenInLife == null) app.store.settingsModel.refresh()
                }
                if (ref != "person:me" && name != null) {
                    val isHidden = app.hiddenInLife?.personRefs?.contains(ref) == true
                    SettingsRow(
                        if (isHidden) "Show in Life" else "Hide in Life",
                        if (isHidden) "Bring back to lists, widgets, and alerts" else "Keep out of lists, widgets, and alerts",
                        isEnabled = !isOutOfReach,
                    ) {
                        val target = HiddenInLifeTarget.Person(ref, name)
                        if (isHidden) app.showInLife(target) else app.hideInLife(target)
                    }
                }
                problem?.let {
                    QuietNote(it)
                    Pill("Try again", primary = false) { attempt++ }
                }
                if (read != null) Known(app, read) else if (problem == null) QuietNote("Reading…")
            }
        }
        if (isChatInfoOpen && chatModel != null && chat != null) {
            ChatInfo(app, chatModel, chat) { isChatInfoOpen = false }
        }
    }
}

@Composable
private fun Head(app: App, party: Party?, name: String) {
    val brand = Brand.current
    Column(Modifier.fillMaxWidth(), Arrangement.spacedBy(8.dp), Alignment.CenterHorizontally) {
        // Its room is kept until Life says what they are.
        Box(Modifier.heightIn(min = 96.dp)) { if (party != null) PartyFace(app, party, 96.dp) }
        SelectionContainer { BasicText(name, Modifier.semantics { heading() }, style = title(brand.ink).copy(textAlign = TextAlign.Center)) }
        party?.line?.let { BasicText(it, style = body(brand.muted).copy(textAlign = TextAlign.Center)) }
    }
}

/** How to reach them, right under who they are; then what waits on him, their matters, Life's reading and their details. */
@Composable
private fun Known(app: App, read: PersonNow) {
    val brand = Brand.current
    val gone by app.discards.gone.collectAsStateWithLifecycle()
    ReachRow(app, read)
    read.requestsForOwner.mapNotNull { app.thread.page?.card(it.ref) }.forEach { ask ->
        CardRow(ask, app.store.answers, ask.isDiscarded(gone)) { app.pages.open(CardPage(ask.ref)) }
    }
    if (read.open.isNotEmpty()) {
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            SectionHeading("Active matters")
            BasicText("Quiet matters aren’t shown.", style = small(brand.muted))
            read.open.take(MATTERS_SHOWN).forEach { matter ->
                MatterRow(app, matter.id, matter.name)
            }
        }
    }
    if (read.situation.isNotEmpty()) {
        AnswerParts(app, remember(read.situation) { AnswerPart.of(read.situation.joinToString("\n\n") { it.markdown }) }, say = null)
    }
    if (read.details.isNotEmpty()) {
        SelectionContainer {
            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) { read.details.forEach { BasicText(it.text, style = small(brand.muted)) } }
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
