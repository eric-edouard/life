package com.ericedouard.life.settings.agents

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.ericedouard.life.App
import com.ericedouard.life.ui.Pill
import java.time.Instant
import com.ericedouard.life.settings.AreYouSure
import com.ericedouard.life.settings.ChoiceRow
import com.ericedouard.life.settings.Said
import com.ericedouard.life.settings.SettingsArea
import com.ericedouard.life.settings.SettingsAsk
import com.ericedouard.life.settings.SettingsFrame
import com.ericedouard.life.settings.SettingsHeading
import com.ericedouard.life.settings.SettingsPath
import com.ericedouard.life.settings.SettingsPlace
import com.ericedouard.life.settings.SettingsRow
import com.ericedouard.life.settings.SwitchRow
import com.ericedouard.life.settings.WhileInFront
import com.ericedouard.life.settings.inset

/** The way to them, with how many there are. */
@Composable
internal fun AgentsRow(app: App) {
    val model = app.store.agents
    WhileInFront { model.refresh() }
    // Not served, Life may name none of them: no count.
    val count = model.view?.takeIf { it.isServed }?.present?.size
    SettingsRow(app, SettingsPath.Agents, "Agents", count?.let { if (it == 0) "None yet" else if (it == 1) "1 agent" else "$it agents" })
}

/** Who works for him, and what each is on now. */
@Composable
internal fun AgentsContent(app: App) {
    val model = app.store.agents
    WhileInFront { model.refresh() }
    WhileInFront { model.refreshWork() }
    SettingsFrame(app, "Agents", "Who is working for you?", SettingsAsk.of(SettingsArea.Automation)) {
        val read = model.view ?: return@SettingsFrame AgentsNotRead(app)
        if (!read.isServed) Said(AgentsModel.NOT_SERVED, isProblem = true)
        else if (read.present.isEmpty()) Said("None yet. Ask Life for one.", isLarge = true)
        val now = Instant.now()
        read.present.forEach { agent ->
            SettingsRow(agent.shownName, listOfNotNull(agent.doing(model.work, now), read.label(agent.runtime)).joinToString("\n")) {
                app.pages.open(AgentPage(agent.id))
            }
        }
    }
}

@Composable
private fun AgentsNotRead(app: App) {
    val model = app.store.agents
    Said(model.problem ?: "One moment", isProblem = model.problem != null)
    if (model.problem != null) Pill("Try again", primary = false, Modifier.inset.padding(vertical = 4.dp)) { model.readAgain() }
}

/** One agent: whether it works, on which account, model and effort. Each pick is one change; what is not kept says why. */
data class AgentPage(val id: String) : SettingsPlace {
    @Composable override fun Content(app: App) {
        val model = app.store.agents
        WhileInFront { model.refresh() }
        if (model.isUnsettled(id)) WhileInFront { model.watch(id) }
        val agent = model.view?.agent(id)?.takeIf { !it.isOver }
        SettingsFrame(app, agent?.shownName ?: "Agent", ask = SettingsAsk.of(SettingsArea.Automation)) {
            when {
                model.view == null -> AgentsNotRead(app)
                agent == null && !model.view!!.isServed -> Said(AgentsModel.NOT_SERVED, isProblem = true)
                agent == null -> Said("Life no longer has this agent.")
                else -> Settings(app, model.view!!, agent)
            }
        }
    }

    @Composable
    private fun Settings(app: App, read: RegisteredAgents, agent: RegisteredAgent) {
        val model = app.store.agents
        var isStopping by rememberSaveable { mutableStateOf(false) }
        val picked = model.picked(id)
        fun change(change: AgentChange) = model.change(id, change)

        val turned = model.turned(id)
        val isActive = turned ?: !agent.isStopped
        SwitchRow("Active", if (isActive) "Handles work" else "Stopped", isActive, isEnabled = turned == null) {
            if (it) change(AgentChange.Activity(true)) else isStopping = true
        }

        model.refusal(id)?.let { Said(it, isProblem = true) }
        val isMoving = model.isMoving(id)
        if (turned != null || picked != null && !isMoving) Said("Saving…")

        val moving = (picked as? AgentChange.Runtime)?.to ?: agent.move?.to.takeIf { isMoving }
        if (read.choices.isNotEmpty()) SettingsHeading("AI account")
        if (moving != null) Said("Moving to ${read.label(moving)}…")
        Choices(app, read.choices, moving ?: agent.runtime, { it.instanceId }, { it.label }) { change(AgentChange.Runtime(it.instanceId, it.label)) }
        Stopping(agent, isStopping) { isStopping = false; if (it) change(AgentChange.Activity(false)) }
        // Until it has moved, another account's models are not its own.
        if (moving != null && moving != agent.runtime) return

        val models = read.choices.firstOrNull { it.instanceId == agent.runtime }?.models.orEmpty()
        val held = (picked as? AgentChange.Model)?.model ?: agent.model
        if (models.isNotEmpty()) SettingsHeading("Model")
        Choices(app, models, held, { it.id }, { it.name }) { change(AgentChange.Model(it.id, it.name)) }

        val reasoning = (models.firstOrNull { it.id == held } ?: models.firstOrNull { it.isDefault })?.reasoning
        if (reasoning != null) {
            SettingsHeading(reasoning.label)
            Choices(app, reasoning.values, (picked as? AgentChange.Effort)?.value ?: agent.picked(reasoning.id), { it.id }, { it.label }) {
                change(AgentChange.Effort(agent.model, reasoning.id, it.id, it.label))
            }
        }
    }

    @Composable
    private fun <T> Choices(app: App, all: List<T>, held: String?, id: (T) -> String, words: (T) -> String, pick: (T) -> Unit) = Column(Modifier.selectableGroup()) {
        all.forEach { choice -> ChoiceRow(words(choice), id(choice) == held, isEnabled = app.store.agents.canChangeRun(this@AgentPage.id)) { if (id(choice) != held) pick(choice) } }
    }

    @Composable
    private fun Stopping(agent: RegisteredAgent, isAsked: Boolean, answer: (Boolean) -> Unit) {
        if (isAsked) AreYouSure("Stop ${agent.shownName}?", "This agent stops handling work until you start it again.", "Stop", isDestructive = true, answer = answer)
    }
}
