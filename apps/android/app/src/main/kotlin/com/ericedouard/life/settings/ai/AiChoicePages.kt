package com.ericedouard.life.settings.ai

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.ericedouard.life.App
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.isLargeText
import com.ericedouard.life.ui.small
import java.time.YearMonth
import java.time.format.TextStyle
import java.util.Locale
import kotlin.random.Random
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import com.ericedouard.life.settings.agents.AISelection
import com.ericedouard.life.settings.agents.AgentMenu
import com.ericedouard.life.settings.AiPage
import com.ericedouard.life.settings.AnyNumber
import com.ericedouard.life.settings.AreYouSure
import com.ericedouard.life.settings.ChoiceRow
import com.ericedouard.life.settings.Default
import com.ericedouard.life.settings.MacStep
import com.ericedouard.life.settings.ModelChoices
import com.ericedouard.life.settings.OneAIPick
import com.ericedouard.life.settings.PlainRow
import com.ericedouard.life.settings.RemindAgain
import com.ericedouard.life.settings.Said
import com.ericedouard.life.settings.Save
import com.ericedouard.life.settings.Setting
import com.ericedouard.life.settings.SettingDetailPage
import com.ericedouard.life.settings.SettingEditorOf
import com.ericedouard.life.settings.SettingSwitch
import com.ericedouard.life.settings.SettingsAlert
import com.ericedouard.life.settings.SettingsArea
import com.ericedouard.life.settings.SettingsAsk
import com.ericedouard.life.settings.SettingsFrame
import com.ericedouard.life.settings.SettingsHeading
import com.ericedouard.life.settings.SettingsMap
import com.ericedouard.life.settings.SettingsModel
import com.ericedouard.life.settings.SettingsPath
import com.ericedouard.life.settings.SettingsPlace
import com.ericedouard.life.settings.SettingsRow
import com.ericedouard.life.settings.SettingsView
import com.ericedouard.life.settings.Standing
import com.ericedouard.life.settings.StepRow
import com.ericedouard.life.settings.TryAgain
import com.ericedouard.life.settings.WhileInFront
import com.ericedouard.life.settings.amount
import com.ericedouard.life.settings.countCustomAgentScopes
import com.ericedouard.life.settings.differentAiSummary
import com.ericedouard.life.settings.hasOpenRouterAccount
import com.ericedouard.life.settings.inset
import com.ericedouard.life.settings.privacy.listed
import com.ericedouard.life.settings.openSettings
import com.ericedouard.life.settings.parts
import com.ericedouard.life.settings.settingNumber
import com.ericedouard.life.settings.text

private val ask = SettingsAsk.of(SettingsArea.AiUsage)

/** The pages under AI usage where one thing is chosen. */
@Composable
internal fun AiChoiceContent(app: App, page: AiPage) = when (page) {
    AiPage.Memory -> SettingsFrame(app, "Memory AI", "Which AI builds your memory?", ask) { MemoryChoice(app, it) }
    AiPage.Agents -> SettingsFrame(app, "AI models", "Which AI runs Life?", ask) { AgentChoice(app, it) }
    AiPage.SpendingLimit -> {
        WhileInFront { app.store.spending.refresh() }
        SettingsFrame(app, "Spending limit", "How much can Life spend each month?", ask) { SpendingLimit(app, it) }
    }
    AiPage.Limits -> SettingsFrame(app, "Limits", "How much background and agent work may use.", ask) { view ->
        val model = app.store.settingsModel
        val limits = SettingsMap.limits.mapNotNull(view::setting)
        if (limits.isEmpty()) Said("Your computer doesn’t have these settings.")
        limits.forEach { limit ->
            val now = limit.now(model.shown(limit))
            SettingsRow(limit.label, if (limit.isChanged && now != null) "Set by you: $now" else now) { app.openSettings(SettingsMap.openingOf(limit)) }
        }
    }
    AiPage.Models -> SettingsFrame(app, "Models by account", "What does each account start with?", ask) { ModelsByAccount(app, it) }
}

/** "2 of 5 set by you". */
internal fun limitsSummary(view: SettingsView): String? {
    val limits = SettingsMap.limits.mapNotNull(view::setting).ifEmpty { return null }
    val own = limits.count { it.isChanged }
    return if (own == 0) "${limits.size} settings" else "$own of ${limits.size} set by you"
}

/** Every AI for one job side by side, with what it keeps and costs; the one he marks is used once he says so. */
@Composable
private fun PickAi(choices: List<AiChoice>, now: String?, held: JsonElement, switch: SettingSwitch, visit: Long, valueOf: (String) -> JsonElement) {
    // What Life holds next is where the page starts again.
    var marked by rememberSaveable(held.toString()) { mutableStateOf<String?>(null) }
    val shown = marked ?: now
    Column(Modifier.selectableGroup()) {
        choices.forEach { ChoiceRow(it.name, it.id == shown, it.terms) { marked = it.id } }
    }
    val picked = choices.firstOrNull { it.id == shown }
    if (switch.isBusy) {
        Said("Saving…")
    } else if (picked != null && picked.id != now) {
        Pill("Use ${picked.name}", primary = true, Modifier.inset.padding(vertical = 8.dp)) { switch.use(valueOf(picked.id), picked.name, visit) }
        choices.firstOrNull { it.id == now }?.let { Said("${it.name} is in use until then.") }
    }
    SwitchOutcome(switch, visit)
}

/** Not known, as after a change whose answer was lost: said, with the way to ask Life again. */
@Composable
private fun NotKnown(app: App) {
    Said(Setting.CANT_TELL, isLarge = true)
    TryAgain(app, "Check again")
}

/** What `setting` holds as its row shows it; null when that isn't known. */
private fun SettingsModel.known(setting: Setting?): JsonElement? = setting?.let { held -> shown(held)?.takeIf(held::isKnown) }

/** The sign-ins a choice waits for, finished at his computer. */
@Composable
private fun SignIns(app: App, view: SettingsView, section: String) =
    view.macSteps.filter { it.section == section && (it.needsHim || it.status == MacStep.Status.Waiting) }.forEach { StepRow(app, view, it) }

@Composable
private fun MemoryChoice(app: App, view: SettingsView) {
    val visit = rememberSaveable { Random.nextLong() }
    var pickingModel by remember { mutableStateOf(false) }
    RemindAgain(app, "When Life can’t learn", SettingsAlert.MEMORY_AI)
    val setting = view.setting(SettingsMap.MEMORY_AI)
    val shown = app.store.settingsModel.known(setting)
    val modelSetting = view.setting(SettingsMap.OPENROUTER_MODEL)
    val currentModelShown = modelSetting?.let(app.store.settingsModel::known)
    val currentId = currentModelShown?.text
    val catalog = view.openRouterModels
    val isRecommendedModel = currentId == null || catalog.firstOrNull { it.id == currentId }?.isRecommended == true
    val openRouterRetention = view.memoryOpenRouterRetention(currentModelShown)
    if (setting == null || shown == null) NotKnown(app)
    else PickAi(memoryChoices(setting, openRouterRetention, isRecommendedModel), shown.text, setting.value, app.store.memorySwitch, visit) { JsonPrimitive(it) }
    val memoryPause = view.openRouterPause("memory")
    if (memoryPause != null) {
        OpenRouterPauseCard(
            pause = memoryPause,
            onKeepUsing = {
                if (modelSetting != null) {
                    val valueToKeep = modelSetting.value.takeIf { it != JsonNull } ?: JsonPrimitive(memoryPause.model)
                    app.store.settingsModel.change(
                        modelSetting,
                        valueToKeep,
                        isConfirmed = true,
                        acceptsRetention = memoryPause.model,
                    )
                }
            },
            onChooseAnother = { pickingModel = true },
        )
    }
    val isOpenRouter = shown?.text == "openrouter"
    if (isOpenRouter && openRouterRetention == com.ericedouard.life.settings.OpenRouterRetention.Nothing) {
        Said("Your words are gone once it answers.")
    }
    view.aiOverview?.memory?.status?.let { Said(it) }
    SignIns(app, view, "ai")
    if (isOpenRouter) {
        val modelName = currentModelSummary(
            savedId = currentId,
            models = catalog,
            fallbackWhenNull = catalog.firstOrNull { it.isRecommended }?.name ?: "DeepSeek V4.1 Flash",
        )
        if (modelSetting != null) {
            SettingsRow("Model", modelName, isEnabled = catalog.isNotEmpty()) { pickingModel = true }
            if (pickingModel && catalog.isNotEmpty()) {
                OpenRouterModelPickerDialog(
                    models = catalog,
                    currentId = currentId,
                    job = OpenRouterPickerJob.Memory,
                    isCurrentPaused = memoryPause != null,
                    onPick = { picked, acceptsRetention ->
                        val next: JsonElement = if (picked.isRecommended && acceptsRetention == null) JsonNull else JsonPrimitive(picked.id)
                        app.store.settingsModel.change(
                            modelSetting,
                            next,
                            isConfirmed = acceptsRetention != null,
                            acceptsRetention = acceptsRetention,
                        )
                    },
                    onDismiss = { pickingModel = false },
                )
            }
        }
        view.setting(SettingsMap.OPENROUTER_SPEED)?.let { SettingEditorOf(app, view, it, isNamed = true) }
    } else {
        view.setting(SettingsMap.MEMORY_EFFORT)?.let { SettingEditorOf(app, view, it, isNamed = true) }
    }
}

/**
 * One AI screen (`AgentAIPage.swift` + `OneAIPick.swift`):
 * Tap an account card to move everything (`Ask Life`, every agent, every project) to it, then pick its real model
 * and thinking effort (no Fast/Normal/Deep presets, per `#5477`). Separate overrides live under `"Different AI for one thing"`.
 */
@Composable
private fun AgentChoice(app: App, view: SettingsView) {
    val model = app.store.settingsModel
    val visit = rememberSaveable { Random.nextLong() }
    val overview = view.aiOverview
    val setting = view.setting(SettingsMap.AGENT_AI)
    val shown = model.known(setting)
    val choices = setting?.choices.orEmpty()
    val switch = app.store.agentSwitch
    val acts = app.store.aiAccounts
    var askOpenRouter by remember { mutableStateOf(false) }
    var openRouterNotice by remember { mutableStateOf<String?>(null) }

    val askLifeSetting = view.setting(SettingsMap.ASK_LIFE_AI)
    val askLifeCustom = askLifeSetting?.let(model::shown)?.takeIf(askLifeSetting::isKnown)
        ?.let(AISelection::of)?.words(choices)
    val scopeCount = countCustomAgentScopes(view.setting("agentService.scopes")?.let(model::shown))
    val canUndoSwitch = askLifeCustom == null && scopeCount == 0

    if (setting == null || shown == null) {
        NotKnown(app)
    } else {
        val pick = OneAIPick(
            choices = choices,
            value = shown,
            accountDefaults = view.setting(SettingsMap.ACCOUNT_DEFAULTS)?.let(model::shown) ?: JsonNull,
            running = overview?.agents?.instanceId,
        )
        val accounts = agentAccounts(choices, overview, pick.instanceId)
        val shares = overview?.let { AccountShare.all(it, app.store.spending.now, choices) }.orEmpty()
        val hasOpenRouter = hasOpenRouterAccount(choices)
        val openRouterBusy = acts.busy == AiAccountAct.OPEN_ROUTER
        val anyAccountBusy = acts.busy != null
        val openRouterUnsure = acts.unsure(AiAccountAct.OPEN_ROUTER, view.readAt)

        if (accounts.isEmpty()) Said("No AI account is signed in on your computer.", isLarge = true)
        OneAiAccountTiles(
            accounts = accounts,
            selectedId = pick.instanceId,
            shares = shares,
            showOpenRouterTurnOn = !hasOpenRouter,
            openRouterBusy = openRouterBusy,
            enabled = !switch.isBusy && !anyAccountBusy,
            onPickAccount = { account ->
                if (account.id != pick.instanceId) {
                    val accountName = if (account.id == AiAccountAct.OPEN_ROUTER) "OpenRouter" else account.name
                    switch.use(pick.valueForAccount(account.id), accountName, visit, canUndo = canUndoSwitch)
                }
            },
            onTurnOnOpenRouter = {
                if (openRouterUnsure == null) askOpenRouter = true
            },
        )
        SwitchOutcome(switch, visit)
        openRouterUnsure?.let {
            Said(it, isProblem = true)
            TryAgain(app, "Check again")
        }
        acts.refusal(AiAccountAct.OPEN_ROUTER)?.let { Said(it, isProblem = true) }
        openRouterNotice?.let { Said(it, isProblem = true) }

        if (askOpenRouter) {
            AreYouSure(
                "Turn on OpenRouter?",
                "Ask Life and your agents will use OpenRouter. You pay by use. Models keep nothing you send, unless marked.",
                "Turn on",
                isDestructive = false,
            ) { isYes ->
                askOpenRouter = false
                if (isYes) {
                    openRouterNotice = null
                    acts.turnOnOpenRouter(setting.readFrom, checkedAt = view.readAt) {
                        val updatedChoices = app.store.settingsModel.view?.setting(SettingsMap.AGENT_AI)?.choices.orEmpty()
                        if (!hasOpenRouterAccount(updatedChoices)) {
                            openRouterNotice = "OpenRouter isn’t ready yet. Set it up in Life on your computer."
                        }
                    }
                }
            }
        }

        val agentsPauses = view.openRouterPauses("agents")
        var openAgentPicker by remember { mutableStateOf(false) }
        val rawMenu = AgentMenu.of(choices, shown)
        val menu = if (pick.instanceId != null && rawMenu.account == null) AgentMenu.of(choices, AISelection.account(pick.instanceId)) else rawMenu
        val currentAgentCatalogId = if (menu.account == AiAccountAct.OPEN_ROUTER) {
            agentOpenRouterOptions(menu.models, view.openRouterModels).firstOrNull { it.modelId == menu.model }?.catalog?.id
                ?: menu.model?.removePrefix("openrouter/")
        } else null
        agentsPauses.forEach { agentsPause ->
            val isCurrentModel = pick.instanceId == AiAccountAct.OPEN_ROUTER && (
                currentAgentCatalogId == agentsPause.model ||
                    menu.model == "openrouter/${agentsPause.model}" ||
                    menu.model == agentsPause.model
                )
            OpenRouterPauseCard(
                pause = agentsPause,
                onKeepUsing = {
                    switch.use(
                        shown,
                        agentsPause.name,
                        visit,
                        canUndo = false,
                        isConfirmed = true,
                        acceptsRetention = agentsPause.model,
                    )
                },
                onChooseAnother = if (isCurrentModel) ({ openAgentPicker = true }) else null,
            )
        }

        if (accounts.isNotEmpty() && pick.instanceId != null) {
            ModelChoices(
                menu,
                openRouterModels = view.openRouterModels,
                isOpenRouterPaused = agentsPauses.any {
                    currentAgentCatalogId == it.model || menu.model == "openrouter/${it.model}" || menu.model == it.model
                },
                openPickerNow = openAgentPicker,
                onPickerOpened = { openAgentPicker = false },
            ) { next, acceptsRetention ->
                val chosen = next.selected
                    ?: (if (next.model != menu.model) next.model?.let(pick::valueForModel) else null)
                    ?: next.draft
                if (chosen != null && (chosen != shown || acceptsRetention != null)) {
                    val label = AISelection.of(chosen)?.words(choices, withAccount = false) ?: "it"
                    switch.use(
                        chosen,
                        label,
                        visit,
                        isConfirmed = acceptsRetention != null,
                        acceptsRetention = acceptsRetention,
                    )
                }
            }
            if (pick.instanceId == AiAccountAct.OPEN_ROUTER) {
                view.setting(SettingsMap.OPENROUTER_SPEED)?.let { SettingEditorOf(app, view, it, isNamed = true) }
            }
        }
    }

    SettingsRow(
        app,
        SettingsPath.AiScopes,
        "Different AI for one thing",
        differentAiSummary(askLifeCustom, scopeCount),
    )
    view.setting(SettingsMap.MEMORY_AI)?.let { memory ->
        SettingsRow(app, SettingsPath.Ai(AiPage.Memory), memory.label, memory.now(model.shown(memory)))
    }
    if (overview != null) {
        PlainRow(
            "When it runs out",
            overview.backup?.let { "$it takes over" } ?: "Nobody takes over",
        )
    }
    overview?.let(::agentNotes)?.forEach { Said(it) }
    SignIns(app, view, "agents")
}

@Composable
private fun OneAiAccountTiles(
    accounts: List<AiChoice>,
    selectedId: String?,
    shares: List<AccountShare>,
    showOpenRouterTurnOn: Boolean,
    openRouterBusy: Boolean,
    enabled: Boolean,
    onPickAccount: (AiChoice) -> Unit,
    onTurnOnOpenRouter: () -> Unit,
) {
    val entries = accounts.map { account ->
        val isRouter = account.id == AiAccountAct.OPEN_ROUTER
        val share = shares.firstOrNull { it.id == account.id }
        val line = share?.left?.let { left ->
            if (share.isUsedUp) "Used up" else "${AccountShare.percent(left)}% left"
        } ?: if (isRouter) "Pay as you go" else "Limit unknown"
        Triple(account.id, if (isRouter) "OpenRouter" else account.name, line)
    } + if (showOpenRouterTurnOn) {
        listOf(Triple(AiAccountAct.OPEN_ROUTER, "OpenRouter", if (openRouterBusy) "Turning on" else "Turn on"))
    } else emptyList()

    val columns = if (isLargeText) 1 else minOf(3, entries.size.coerceAtLeast(1))
    Column(Modifier.fillMaxWidth().inset.padding(vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        entries.chunked(columns).forEach { rowItems ->
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                rowItems.forEach { (id, name, line) ->
                    val isSelected = id == selectedId && !(showOpenRouterTurnOn && id == AiAccountAct.OPEN_ROUTER)
                    val isRouterTurnOn = showOpenRouterTurnOn && id == AiAccountAct.OPEN_ROUTER
                    val onClick: () -> Unit = if (isRouterTurnOn) onTurnOnOpenRouter else ({
                        accounts.firstOrNull { it.id == id }?.let(onPickAccount)
                    })
                    OneAiTile(
                        name = name,
                        line = line,
                        isSelected = isSelected,
                        enabled = enabled,
                        modifier = Modifier.weight(1f),
                        onClick = onClick,
                    )
                }
                repeat(columns - rowItems.size) {
                    Spacer(Modifier.weight(1f))
                }
            }
        }
    }
}

@Composable
private fun OneAiTile(
    name: String,
    line: String,
    isSelected: Boolean,
    enabled: Boolean,
    modifier: Modifier = Modifier,
    onClick: () -> Unit,
) {
    val brand = Brand.current
    val bg = if (isSelected) brand.ink else brand.card
    val fg = if (isSelected) brand.page else brand.ink
    val sub = if (isSelected) brand.page else brand.muted
    Column(
        modifier
            .heightIn(min = 84.dp)
            .clip(RoundedCornerShape(Brand.block))
            .background(bg)
            .clickable(enabled = enabled, role = Role.Button, onClick = onClick)
            .padding(horizontal = 10.dp, vertical = 14.dp)
            .semantics(mergeDescendants = true) {
                selected = isSelected
                contentDescription = "$name, $line"
            },
        verticalArrangement = Arrangement.spacedBy(4.dp, Alignment.CenterVertically),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        BasicText(name, style = body(fg).copy(fontWeight = FontWeight.SemiBold, textAlign = TextAlign.Center))
        BasicText(line, style = small(sub).copy(textAlign = TextAlign.Center))
    }
}

/** Separate overrides for Ask Life and per-project/area scopes (`AIScopesSheet` in Swift). */
@Composable
internal fun AiScopesRows(app: App, view: SettingsView) {
    val model = app.store.settingsModel
    val askSetting = view.setting(SettingsMap.ASK_LIFE_AI)
    val askChoices = askSetting?.choices.orEmpty().filter { it.value != JsonNull }
    SettingsHeading("Ask Life")
    if (askSetting != null && askChoices.isNotEmpty()) {
        val stored = model.known(askSetting) ?: JsonNull
        var edited by remember(stored, askChoices) { mutableStateOf<AgentMenu?>(null) }
        var pendingAcceptsRetention by remember(stored, askChoices) { mutableStateOf<String?>(null) }
        val menu = edited ?: remember(stored, askChoices) { AgentMenu.of(askChoices, stored) }
        Column(Modifier.selectableGroup()) {
            ChoiceRow("Same as the rest", menu.account == null) {
                edited = AgentMenu(askChoices)
                pendingAcceptsRetention = null
            }
            menu.accounts.forEach { choice ->
                val id = choice.agent?.instanceId ?: return@forEach
                ChoiceRow(choice.agent.account, id == menu.account) {
                    edited = menu.chooseAccount(id)
                    pendingAcceptsRetention = null
                }
            }
        }
        if (menu.account != null) ModelChoices(menu, openRouterModels = view.openRouterModels) { next, accepts ->
            edited = next
            pendingAcceptsRetention = accepts
        }
        val draftMenu = edited
        if (draftMenu != null) {
            val next = if (draftMenu.account == null) JsonNull else draftMenu.draft?.let(AISelection::forAskLife)
            if (next != null && next != stored) {
                Save {
                    model.change(
                        askSetting,
                        next,
                        isConfirmed = pendingAcceptsRetention != null,
                        acceptsRetention = pendingAcceptsRetention,
                    )
                }
            }
        }
        Standing(app, view, askSetting)
    } else {
        Said("Unknown")
    }

    val scopesSetting = view.setting("agentService.scopes")
    if (scopesSetting != null) {
        val scopesValue = model.known(scopesSetting)
        val totalCount = scopesValue?.parts?.size ?: 0
        val customCount = countCustomAgentScopes(scopesValue)
        SettingsHeading(scopesSetting.label)
        when {
            scopesValue == null -> Said("Unknown")
            totalCount == 0 -> Said("Every area and project uses your usual AI.")
            else -> {
                var askReset by remember { mutableStateOf(false) }
                val summary = when {
                    customCount == 1 -> "1 project has its own AI"
                    customCount > 1 -> "$customCount projects have their own AI"
                    totalCount == 1 -> "1 project has its own rules"
                    else -> "$totalCount projects have their own rules"
                }
                PlainRow(summary)
                Pill("Same for every project", primary = false, Modifier.inset.padding(vertical = 4.dp)) { askReset = true }
                if (askReset) {
                    AreYouSure(
                        "Same AI for every project?",
                        "Each area and project goes back to your usual AI, and every AI may see its work.",
                        "Use default",
                        isDestructive = true,
                    ) { isYes ->
                        askReset = false
                        if (isYes) model.change(scopesSetting, JsonNull, isConfirmed = true)
                    }
                }
            }
        }
        Standing(app, view, scopesSetting)
    }
}

@Composable
private fun SpendingLimit(app: App, view: SettingsView) {
    val model = app.store.settingsModel
    val spending = app.store.spending
    val setting = view.setting(SettingsMap.SPENDING_LIMIT)
    val shown = model.known(setting)
    SpentThisMonth(MonthSpending.of(spending.now), spending.hasRead, shown?.amount)
    if (setting == null || shown == null) {
        NotKnown(app)
    } else {
        Column(Modifier.selectableGroup()) {
            spendingAmounts(shown.amount).forEach { amount ->
                ChoiceRow(Money(amount).short, amount == shown.amount) { model.change(setting, settingNumber(amount)) }
            }
            ChoiceRow("No limit", shown == JsonNull) { model.change(setting, JsonNull) }
        }
        AnyNumber("Any amount", setting, shown.amount) { model.change(setting, it) }
    }
    setting?.let { Standing(app, view, it) }
    Said(
        if (view.isSpendingCounted(spending.now) == false) "Your plans have a fixed price, so Life spends nothing extra. This limit applies when you pay as you go."
        else "At the limit, background work pauses and Life asks you.",
    )
}

/** What the month cost so far, against the limit when there is one. */
@Composable
private fun SpentThisMonth(spent: MonthSpending?, hasRead: Boolean, limit: Double?) {
    val brand = Brand.current
    val month = YearMonth.now().month.getDisplayName(TextStyle.FULL, Locale.ENGLISH)
    val figure = spent?.words ?: if (hasRead) "Spending unknown" else "Reading"
    val cap = limit?.let { "Limit: ${Money(it).short}" }
    val spoken = listOfNotNull(month, figure, spent?.endWords, cap).joinToString(", ")
    Column(Modifier.fillMaxWidth().semantics(mergeDescendants = true) { contentDescription = spoken }.inset.padding(vertical = 12.dp), Arrangement.spacedBy(8.dp)) {
        val isOver = spent != null && limit != null && spent.spent >= limit
        Beside(month, cap, figure, spent?.endWords, if (isOver) brand.flag else brand.ink)
        if (spent != null && limit != null && limit > 0) UsageBar((spent.spent / limit).coerceAtMost(1.0), if (isOver) brand.flag else brand.ink, pace = null)
    }
}

@Composable
private fun ModelsByAccount(app: App, view: SettingsView) {
    val model = app.store.settingsModel
    val setting = view.setting(SettingsMap.ACCOUNT_DEFAULTS) ?: return Said("Your computer doesn’t have this setting.")
    val shown = model.known(setting) ?: return NotKnown(app)
    val choices = view.setting(SettingsMap.AGENT_AI)?.choices.orEmpty()
    val defaults = AccountDefaults(shown)
    val listed = agentAccounts(choices, view.aiOverview, null).map { it.id to it.name }
    // One he set and T3 no longer lists stays, to change or clear.
    val gone = defaults.accounts.filter { id -> listed.none { it.first == id } }.map { it to (view.aiOverview?.account(it)?.label ?: it) }
    (listed + gone).forEach { (id, name) ->
        SettingsRow(name, AISelection.of(defaults.selection(id))?.words(choices, withAccount = false)) { app.pages.open(AccountModelPage(id, name)) }
    }
    if (listed.isEmpty() && gone.isEmpty()) Said("No AI account is signed in on your computer.", isLarge = true)
    Default(model, setting, shown)
    Standing(app, view, setting)
}

/** The model and effort one account starts with. */
data class AccountModelPage(val id: String, val name: String) : SettingsPlace {
    @Composable override fun Content(app: App) = SettingsFrame(app, name, "What does this account start with?", ask) { Models(app, it) }

    @Composable
    private fun Models(app: App, view: SettingsView) {
        val model = app.store.settingsModel
        val setting = view.setting(SettingsMap.ACCOUNT_DEFAULTS) ?: return Said("Your computer doesn’t have this setting.")
        val shown = model.known(setting) ?: return NotKnown(app)
        val choices = view.setting(SettingsMap.AGENT_AI)?.choices.orEmpty()
        val stored = AccountDefaults(shown).selection(id)
        var draft by remember(stored, choices) { mutableStateOf<AgentMenu?>(null) }
        var pendingAcceptsRetention by remember(stored, choices) { mutableStateOf<String?>(null) }
        ModelChoices(draft ?: remember(stored, choices) { AgentMenu.of(choices, stored) }, openRouterModels = view.openRouterModels) { next, accepts ->
            draft = next
            pendingAcceptsRetention = accepts
        }
        val picked = draft?.draft
        // Every account's start is in one value: only this one's changes.
        if (picked != null && picked != stored) Save {
            model.changePart(
                setting,
                isConfirmed = pendingAcceptsRetention != null,
                acceptsRetention = pendingAcceptsRetention,
            ) { AccountDefaults(it).setting(id, picked) }
        }
        Standing(app, view, setting)
    }
}
