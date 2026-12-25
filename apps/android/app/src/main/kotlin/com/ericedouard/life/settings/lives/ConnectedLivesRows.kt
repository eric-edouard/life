package com.ericedouard.life.settings.lives

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.Crossfade
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.input.rememberTextFieldState
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.ericedouard.life.answers.Party
import com.ericedouard.life.dictation.DictationHost
import com.ericedouard.life.messaging.dayLine
import com.ericedouard.life.settings.AreYouSure
import com.ericedouard.life.settings.ChoiceRow
import com.ericedouard.life.settings.PlainRow
import com.ericedouard.life.settings.Said
import com.ericedouard.life.settings.SettingField
import com.ericedouard.life.settings.SettingsHeading
import com.ericedouard.life.settings.SettingsPath
import com.ericedouard.life.settings.SettingsRow
import com.ericedouard.life.settings.WhileInFront
import com.ericedouard.life.settings.inset
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.small
import java.time.Instant
import java.time.ZoneId
import kotlinx.coroutines.launch

/** What the pages of connected Lives read and open, wherever one is drawn: Settings, a person's page, the thread. */
class LivesScene(
    val model: ConnectedLivesModel,
    val people: List<Party>,
    val loadPeople: suspend () -> Unit,
    /** His own name, as the other person will see it; null when Life doesn't have it. */
    val called: String?,
    val isOutOfReach: Boolean,
    val dictationHost: DictationHost,
    val face: @Composable (Party, Dp) -> Unit,
    /** A time of day, in his phone's words. */
    val clock: (Instant) -> String,
    val open: (SettingsPath) -> Unit,
    val back: () -> Unit,
) {
    fun person(life: ConnectedLife?): Party? = life?.personRef?.let { ref -> people.firstOrNull { it.ref == ref } }
}

/** A button that does nothing, and shows it, while `isEnabled` is false: his computer is out of reach, or a tap is on its way. */
@Composable
internal fun LifePill(words: String, primary: Boolean, isEnabled: Boolean = true, modifier: Modifier = Modifier, act: () -> Unit) =
    Pill(words, primary, modifier.inset.padding(vertical = 4.dp).fillMaxWidth().alpha(if (isEnabled) 1f else 0.45f)) { if (isEnabled) act() }

@Composable
private fun NotRead(model: ConnectedLivesModel) {
    val scope = rememberCoroutineScope()
    val problem = model.problem ?: return Said("One moment")
    Said(problem, isProblem = true)
    LifePill("Try again", primary = false) { scope.launch { model.refresh() } }
}

/** Settings, Privacy, Connected Lives: whose Life can ask his. */
@Composable
internal fun ConnectedLivesRows(scene: LivesScene) {
    WhileInFront { scene.model.refresh() }
    LaunchedEffect(Unit) { scene.loadPeople() }
    val peers = scene.model.lives?.peers ?: return NotRead(scene.model)
    if (peers.isEmpty()) {
        LifePicture(scene, null, null, LifeLink.Apart)
        Said("When someone close to you has Life too, the two can help each other. Theirs asks when you’re free, yours answers.", isLarge = true)
    } else {
        Said("Whose Life can ask yours?", isLarge = true)
        for (life in peers) {
            PlainRow(
                life.name, life.standing(Instant.now(), ZoneId.systemDefault(), scene.clock),
                Modifier.clickable(role = Role.Button) { scene.open(SettingsPath.ConnectedLife(life.endpointId)) },
                leading = { LifeFace(scene, life.name, scene.person(life), 48.dp) },
            )
        }
    }
    Column(Modifier.padding(top = 12.dp)) {
        LifePill("Invite someone", primary = peers.isEmpty(), !scene.isOutOfReach) { scene.open(SettingsPath.ConnectLife()) }
        LifePill("I have a code", primary = false, !scene.isOutOfReach) { scene.open(SettingsPath.ConnectLife(hasCode = true)) }
    }
}

/** One connected Life in Settings. */
@Composable
internal fun ConnectedLifeRows(scene: LivesScene, id: String) {
    WhileInFront { scene.model.refresh() }
    val read = scene.model.lives ?: return NotRead(scene.model)
    val life = read[id] ?: return Said(GONE, isLarge = true)
    ConnectedLifeControls(scene, life)
}

/** On the person's own page: their connected Life, or the way to connect it. */
@Composable
internal fun PersonLifeSection(scene: LivesScene, party: Party) {
    WhileInFront { scene.model.refresh() }
    val read = scene.model.lives ?: return
    Crossfade(read.lifeOf(party.ref)?.endpointId, label = "life") { id ->
        val life = id?.let { read[it] }
        Column {
            if (life != null) {
                SettingsHeading("${life.name}’s Life")
                ConnectedLifeControls(scene, life, party)
            } else {
                SettingsRow("Connect your Lives", "Theirs and yours can ask each other questions", isEnabled = !scene.isOutOfReach) {
                    scene.open(SettingsPath.ConnectLife(party.ref, party.name))
                }
            }
        }
    }
}

/** All he can set about one connected Life, the same in Settings and on the person's page. */
@Composable
internal fun ConnectedLifeControls(scene: LivesScene, life: ConnectedLife, person: Party? = scene.person(life)) {
    val model = scene.model
    val trust = model.trust(life)
    val canAct = !scene.isOutOfReach && !model.isBusy(life)
    var isLeaving by remember(life.endpointId) { mutableStateOf(false) }
    Column {
        LifePicture(
            scene, life.name, person,
            if (life.paused) LifeLink.Paused else if (trust == LifeTrust.Direct) LifeLink.Direct else LifeLink.Asks,
        )
        AnimatedVisibility(life.paused) {
            Column {
                Said("Life answers nothing from ${life.name}’s Life.")
                LifePill("Resume", primary = true, canAct) { model.pause(life, false) }
            }
        }
        AnimatedVisibility(!life.paused) { LifeTrustChoice(life.name, trust, isEnabled = !scene.isOutOfReach) { model.choose(life, it) } }
        model.refusal(life)?.let { Said(it, isProblem = true) }
        AnimatedVisibility(trust == LifeTrust.Direct && !life.paused) {
            SettingsRow("Instructions", life.instructions?.let { "“$it”" } ?: "None yet. Life decides, and asks you when unsure.", isEnabled = !scene.isOutOfReach) {
                scene.open(SettingsPath.LifeInstructions(life.endpointId))
            }
        }
        SettingsRow("History", "Every question and answer") { scene.open(SettingsPath.ConnectedLifeHistory(life.endpointId)) }
        AnimatedVisibility(!life.paused) {
            SettingsRow("Pause", "Life answers nothing until you resume", isEnabled = canAct) { model.pause(life, true) }
        }
        SettingsRow("Disconnect", "Stops questions both ways", isEnabled = canAct) { isLeaving = true }
        Said("Never shared, whatever you choose: passwords, codes and payment details.")
    }
    if (isLeaving) AreYouSure(
        "Disconnect from ${life.name}?",
        "Questions stop now, both ways. Answers already given stay with each of you. To connect again you need a new invite.",
        "Disconnect", isDestructive = true,
    ) { isYes ->
        isLeaving = false
        if (isYes) model.disconnect(life)
    }
}

/** Whether Life asks him first, with what that means. */
@Composable
internal fun LifeTrustChoice(name: String, trust: LifeTrust, isEnabled: Boolean = true, choose: (LifeTrust) -> Unit) =
    Column(Modifier.selectableGroup()) {
        SettingsHeading("When $name’s Life asks")
        for (one in listOf(LifeTrust.AskFirst, LifeTrust.Direct)) {
            ChoiceRow(one.title, isPicked = one == trust, detail = one.words(name), isEnabled = isEnabled) { choose(one) }
        }
    }

/** What two Lives asked each other, newest first. */
@Composable
internal fun ConnectedLifeHistoryRows(scene: LivesScene, id: String) {
    WhileInFront { scene.model.refresh(id) }
    val read = scene.model.history(id) ?: return NotRead(scene.model)
    val name = (read[id] ?: scene.model.lives?.get(id))?.name ?: return Said(GONE, isLarge = true)
    Said("Between you and $name.", isLarge = true)
    val zone = ZoneId.systemDefault()
    val today = Instant.now().atZone(zone).toLocalDate()
    val days = remember(read, id, zone) { read.questions(id).groupBy { it.at.atZone(zone).toLocalDate() } }
    if (days.isEmpty()) Said("Nothing asked yet.")
    for ((day, questions) in days) {
        SettingsHeading(dayLine(day, today))
        questions.forEach { QuestionRow(it, name, scene.clock(it.at)) }
    }
}

@Composable
private fun QuestionRow(question: LifeQuestion, name: String, at: String) {
    val brand = Brand.current
    val (words, by) = question.end.words(name, question.isTheirs)
    SelectionContainer {
        Column(Modifier.inset.fillMaxWidth().padding(vertical = 12.dp).semantics(mergeDescendants = true) {}, Arrangement.spacedBy(12.dp)) {
            Column {
                BasicText("“${question.words}”", style = body(brand.ink))
                BasicText("${if (question.isTheirs) "$name’s Life" else "You"} asked at $at", style = small(brand.muted))
            }
            Column {
                BasicText(words, style = body(if (question.end is LifeQuestion.End.Answered) brand.ink else brand.muted))
                by?.let { BasicText(it, style = small(brand.muted)) }
            }
        }
    }
}

/** How a question ended, and whose doing that was. */
internal fun LifeQuestion.End.words(name: String, isTheirs: Boolean): Pair<String, String?> = when (this) {
    LifeQuestion.End.Waiting -> "No answer yet" to null
    LifeQuestion.End.WaitingForHim -> "Waiting for you" to null
    is LifeQuestion.End.Answered -> words to if (!isTheirs) "$name’s Life" else if (byHim) "You sent this" else "Answered by Life"
    is LifeQuestion.End.NotShared -> "Not shared" to if (byHim) "You chose this" else null
    LifeQuestion.End.NotDelivered -> "Not delivered" to "$name’s Life could not be reached"
}

/** His instructions for one Life's questions. */
@Composable
internal fun LifeInstructionsRows(scene: LivesScene, id: String) {
    WhileInFront { scene.model.refresh() }
    val life = (scene.model.lives ?: return NotRead(scene.model))[id] ?: return Said(GONE, isLarge = true)
    val scope = rememberCoroutineScope()
    val words = rememberTextFieldState(life.rule.orEmpty())
    var isSaving by remember { mutableStateOf(false) }
    var failure by remember { mutableStateOf<String?>(null) }
    Said("For questions from ${life.name}’s Life.", isLarge = true)
    SettingField(words, "What may Life say, and what stays with you?", dictationHost = scene.dictationHost, dictationTarget = "life-instructions:$id")
    Said("When Life is unsure, it asks you first.")
    failure?.let { Said(it, isProblem = true) }
    LifePill(if (isSaving) "Saving…" else "Save", primary = true, !isSaving && !scene.isOutOfReach) {
        val said = words.text.trim().toString()
        if (said == life.rule.orEmpty()) return@LifePill scene.back()
        if (said.length > LONGEST) {
            failure = "That’s too long. Keep it under $LONGEST letters."
            return@LifePill
        }
        isSaving = true
        failure = null
        scope.launch {
            failure = scene.model.change(LifeChange.trust(life, life.trust, said))
            isSaving = false
            if (failure == null) scene.back()
        }
    }
}

private const val GONE = "This Life is no longer connected."

/** The longest instructions Life keeps (`rule`, `peer-store.ts`). */
private const val LONGEST = 1_000
