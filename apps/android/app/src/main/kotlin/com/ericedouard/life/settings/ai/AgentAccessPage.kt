package com.ericedouard.life.settings.ai

import androidx.compose.foundation.Canvas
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
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.ericedouard.life.App
import com.ericedouard.life.settings.AreYouSure
import com.ericedouard.life.settings.Said
import com.ericedouard.life.settings.Setting
import com.ericedouard.life.settings.SettingSave
import com.ericedouard.life.settings.SettingsArea
import com.ericedouard.life.settings.SettingsAsk
import com.ericedouard.life.settings.SettingsFrame
import com.ericedouard.life.settings.SettingsMap
import com.ericedouard.life.settings.SettingsPlace
import com.ericedouard.life.settings.hasOpenRouterAccount
import com.ericedouard.life.settings.inset
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.MIN_TOUCH_TARGET_DP
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.small
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull

/** The three access modes for new agent work. Absent or unknown values default to Full Access. */
enum class AgentAccessMode(val wire: String, val title: String, val applyLabel: String) {
    FULL("full", "Full Access", "Use Full Access"),
    ASK("ask", "Ask me first", "Ask me first"),
    ISOLATED("isolated", "Isolated", "Use Isolated");

    fun detail(hasOpenRouter: Boolean): String = when (this) {
        FULL -> "Agents never stop to ask"
        ASK -> "Asks on your phone before commands, file changes and app actions"
        ISOLATED ->
            if (hasOpenRouter) "Read only. Agents can’t finish work that changes something"
            else "Read only. Needs OpenRouter"
    }

    val spokenFlow: String
        get() = when (this) {
            FULL -> "Agents read, run commands, change files and use apps without stopping."
            ASK -> "Agents read freely, then stop at your phone before each command, file change and app action."
            ISOLATED -> "Agents read, and stop there."
        }

    companion object {
        fun of(value: JsonElement?): AgentAccessMode = when ((value as? JsonPrimitive)?.contentOrNull) {
            ASK.wire -> ASK
            ISOLATED.wire -> ISOLATED
            else -> FULL
        }

        fun rowDetail(setting: Setting, shown: JsonElement): String =
            if (setting.isUnavailable) "Unknown" else of(shown).title
    }
}

/** 3-way Agent Access picker: choosing updates the diagram first, and the primary button applies the change. */
data object AgentAccessPage : SettingsPlace {
    @Composable
    override fun Content(app: App) = SettingsFrame(app, "Agent access", ask = SettingsAsk.of(SettingsArea.AiUsage)) { view ->
        val model = app.store.settingsModel
        val setting = view.setting(SettingsMap.AGENT_ACCESS)
        if (setting == null || setting.isUnavailable) {
            Said("Unknown")
            return@SettingsFrame
        }
        val current = AgentAccessMode.of(model.shown(setting))
        var selected by remember(setting.value) { mutableStateOf<AgentAccessMode?>(null) }
        var isSaving by remember { mutableStateOf(false) }
        var failure by remember { mutableStateOf<String?>(null) }
        var askOpenRouter by remember { mutableStateOf(false) }
        var isOpenRouterUnready by remember { mutableStateOf(false) }
        val scope = rememberCoroutineScope()
        val acts = app.store.aiAccounts
        val isOpenRouterBusy = acts.busy == AiAccountAct.OPEN_ROUTER
        val active = selected ?: current
        val agentChoices = view.setting(SettingsMap.AGENT_AI)?.choices.orEmpty()
        val hasOpenRouter = hasOpenRouterAccount(agentChoices)
        val needsOpenRouter = active == AgentAccessMode.ISOLATED && !hasOpenRouter
        val isSame = active == current
        val isOutOfReach = !app.isLifeReached

        LaunchedEffect(setting.value) {
            selected = null
            failure = null
            isOpenRouterUnready = false
        }

        Column(Modifier.fillMaxWidth().inset, verticalArrangement = Arrangement.spacedBy(16.dp)) {
            AgentAccessFlowDiagram(active)

            Column(Modifier.fillMaxWidth().selectableGroup(), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                AgentAccessMode.entries.forEach { mode ->
                    AgentAccessOptionRow(
                        mode = mode,
                        isSelected = active == mode,
                        hasOpenRouter = hasOpenRouter,
                        enabled = !isSaving && !isOpenRouterBusy,
                        onSelect = {
                            selected = mode
                            failure = null
                            isOpenRouterUnready = false
                        },
                    )
                }
            }

            BasicText(
                "Applies to new tasks. A task already running keeps the access it started with.",
                style = small(Brand.current.muted),
            )

            val brand = Brand.current
            when {
                needsOpenRouter -> {
                    val isOff = isOutOfReach || isOpenRouterBusy
                    ActionButton(
                        label = "Connect OpenRouter",
                        isPrimary = true,
                        isBusy = isOpenRouterBusy,
                        enabled = !isOff,
                        onClick = { askOpenRouter = true },
                    )
                }
                isSame -> {
                    ActionButton(
                        label = "In use now",
                        isPrimary = false,
                        isBusy = false,
                        enabled = false,
                        onClick = {},
                    )
                }
                else -> {
                    val isOff = isOutOfReach || isSaving
                    ActionButton(
                        label = active.applyLabel,
                        isPrimary = true,
                        isBusy = isSaving,
                        enabled = !isOff,
                        onClick = {
                            isSaving = true
                            failure = null
                            scope.launch {
                                when (val result = model.save(SettingsMap.AGENT_ACCESS, JsonPrimitive(active.wire), confirmed = true)) {
                                    SettingSave.Saved -> {
                                        isSaving = false
                                        app.pages.back()
                                    }
                                    is SettingSave.Refused -> {
                                        isSaving = false
                                        failure = result.why
                                    }
                                }
                            }
                        },
                    )
                }
            }

            (failure ?: acts.unsure(AiAccountAct.OPEN_ROUTER, view.readAt) ?: acts.refusal(AiAccountAct.OPEN_ROUTER)?.reason)?.let { why ->
                BasicText(why, style = small(brand.flag))
            }
        }

        if (isOpenRouterUnready && !hasOpenRouter) OpenRouterNotReady(app)

        if (askOpenRouter) {
            AreYouSure(
                "Turn on OpenRouter?",
                "Ask Life and your agents will use OpenRouter. You pay by use. What you send isn’t normally stored. Some models are marked “May keep a copy”.",
                "Turn on",
                isDestructive = false,
            ) { isYes ->
                askOpenRouter = false
                if (isYes) {
                    isOpenRouterUnready = false
                    acts.turnOnOpenRouter(setting.readFrom, checkedAt = view.readAt) {
                        val updatedChoices = app.store.settingsModel.view?.setting(SettingsMap.AGENT_AI)?.choices.orEmpty()
                        isOpenRouterUnready = !hasOpenRouterAccount(updatedChoices)
                    }
                }
            }
        }
    }
}

@Composable
private fun AgentAccessOptionRow(
    mode: AgentAccessMode,
    isSelected: Boolean,
    hasOpenRouter: Boolean,
    enabled: Boolean,
    onSelect: () -> Unit,
) {
    val brand = Brand.current
    Row(
        Modifier
            .fillMaxWidth()
            .heightIn(min = 64.dp)
            .clip(RoundedCornerShape(Brand.block))
            .clickable(enabled = enabled, role = Role.RadioButton, onClick = onSelect)
            .padding(vertical = 10.dp)
            .semantics(mergeDescendants = true) { selected = isSelected },
        horizontalArrangement = Arrangement.spacedBy(14.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            BasicText(mode.title, style = body(brand.ink).copy(fontWeight = FontWeight.SemiBold))
            BasicText(mode.detail(hasOpenRouter), style = small(brand.muted))
        }
        Box(
            Modifier
                .size(24.dp)
                .clip(CircleShape)
                .background(if (isSelected) brand.ink else brand.tint),
            contentAlignment = Alignment.Center,
        ) {
            if (isSelected) {
                BasicText(
                    "✓",
                    style = TextStyle(fontSize = 13.sp, fontWeight = FontWeight.Bold, color = brand.page),
                )
            }
        }
    }
}

@Composable
private fun ActionButton(
    label: String,
    isPrimary: Boolean,
    isBusy: Boolean,
    enabled: Boolean,
    onClick: () -> Unit,
) {
    val brand = Brand.current
    Box(
        Modifier
            .fillMaxWidth()
            .alpha(if (enabled || isBusy) 1f else 0.55f)
            .clip(RoundedCornerShape(50))
            .background(if (isPrimary) brand.ink else brand.tint)
            .clickable(enabled = enabled && !isBusy, role = Role.Button, onClick = onClick)
            .heightIn(min = MIN_TOUCH_TARGET_DP.dp)
            .padding(horizontal = 20.dp, vertical = 12.dp),
        contentAlignment = Alignment.Center,
    ) {
        if (isBusy) {
            CircularProgressIndicator(
                modifier = Modifier.size(18.dp),
                strokeWidth = 2.dp,
                color = if (isPrimary) brand.page else brand.ink,
            )
        } else {
            BasicText(
                label,
                style = TextStyle(
                    fontWeight = FontWeight.SemiBold,
                    fontSize = 16.sp,
                    textAlign = TextAlign.Center,
                    color = if (isPrimary) brand.page else brand.muted,
                ),
            )
        }
    }
}

@Composable
private fun AgentAccessFlowDiagram(mode: AgentAccessMode) {
    val brand = Brand.current
    val steps = listOf("Read", "Command", "File", "App")
    Column(
        Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(Brand.block))
            .background(brand.card)
            .padding(horizontal = 16.dp, vertical = 18.dp)
            .semantics { contentDescription = mode.spokenFlow },
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Box(Modifier.fillMaxWidth()) {
            Canvas(Modifier.fillMaxWidth().height(58.dp)) {
                val stepW = size.width / 4f
                val y = size.height - 18.dp.toPx()
                val startX = stepW * 0.5f
                val endX = if (mode == AgentAccessMode.ISOLATED) stepW * 1.05f else stepW * 3.5f
                drawLine(
                    color = (if (mode == AgentAccessMode.ISOLATED) brand.muted else brand.ink).copy(alpha = 0.45f),
                    start = Offset(startX, y),
                    end = Offset(endX, y),
                    strokeWidth = 2.5.dp.toPx(),
                    cap = StrokeCap.Round,
                )
            }
            Row(Modifier.fillMaxWidth()) {
                steps.forEachIndexed { index, label ->
                    val isDimmed = mode == AgentAccessMode.ISOLATED && index > 0
                    Column(
                        Modifier.weight(1f).alpha(if (isDimmed) 0.28f else 1f),
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        BasicText(label, style = small(brand.muted).copy(fontSize = 12.sp))
                        Box(
                            Modifier.size(36.dp).clip(CircleShape).background(brand.page),
                            contentAlignment = Alignment.Center,
                        ) {
                            BasicText(
                                label.first().toString(),
                                style = TextStyle(fontSize = 13.sp, fontWeight = FontWeight.SemiBold, color = brand.ink),
                            )
                        }
                    }
                }
            }
        }
        if (mode == AgentAccessMode.ASK) {
            Row(Modifier.fillMaxWidth()) {
                Spacer(Modifier.weight(0.5f))
                repeat(3) {
                    Box(Modifier.weight(1f), contentAlignment = Alignment.Center) {
                        Box(
                            Modifier.size(24.dp).clip(CircleShape).background(brand.flag),
                            contentAlignment = Alignment.Center,
                        ) {
                            BasicText(
                                "?",
                                style = TextStyle(fontSize = 12.sp, fontWeight = FontWeight.Bold, color = brand.page),
                            )
                        }
                    }
                }
                Spacer(Modifier.weight(0.5f))
            }
        }
    }
}
