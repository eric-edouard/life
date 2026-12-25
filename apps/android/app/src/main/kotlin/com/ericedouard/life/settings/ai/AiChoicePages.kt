package com.ericedouard.life.settings.ai

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.ericedouard.life.App
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Pill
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
import com.ericedouard.life.settings.ChoiceRow
import com.ericedouard.life.settings.Default
import com.ericedouard.life.settings.MacStep
import com.ericedouard.life.settings.ModelChoices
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
import com.ericedouard.life.settings.SettingsPlace
import com.ericedouard.life.settings.SettingsRow
import com.ericedouard.life.settings.SettingsView
import com.ericedouard.life.settings.Standing
import com.ericedouard.life.settings.StepRow
import com.ericedouard.life.settings.TryAgain
import com.ericedouard.life.settings.WhileInFront
import com.ericedouard.life.settings.amount
import com.ericedouard.life.settings.inset
import com.ericedouard.life.settings.privacy.listed
import com.ericedouard.life.settings.openSettings
import com.ericedouard.life.settings.settingNumber
import com.ericedouard.life.settings.text

private val ask = SettingsAsk.of(SettingsArea.AiUsage)

/** The pages under AI usage where one thing is chosen. */
@Composable
internal fun AiChoiceContent(app: App, page: AiPage) = when (page) {
    AiPage.Memory -> SettingsFrame(app, "Memory AI", "Which AI builds your memory?", ask) { MemoryChoice(app, it) }
    AiPage.Agents -> SettingsFrame(app, "Agent AI", "Which AI answers and works for you?", ask) { AgentChoice(app, it) }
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
    RemindAgain(app, "When Life can’t learn", SettingsAlert.MEMORY_AI)
    val setting = view.setting(SettingsMap.MEMORY_AI)
    val shown = app.store.settingsModel.known(setting)
    if (setting == null || shown == null) NotKnown(app)
    else PickAi(memoryChoices(setting), shown.text, setting.value, app.store.memorySwitch, visit) { JsonPrimitive(it) }
    view.aiOverview?.memory?.status?.let { Said(it) }
    SignIns(app, view, "ai")
    view.setting(SettingsMap.MEMORY_EFFORT)?.let { SettingEditorOf(app, view, it, isNamed = true) }
}

@Composable
private fun AgentChoice(app: App, view: SettingsView) {
    val model = app.store.settingsModel
    val visit = rememberSaveable { Random.nextLong() }
    val overview = view.aiOverview
    val setting = view.setting(SettingsMap.AGENT_AI)
    val shown = model.known(setting)
    val choices = setting?.choices.orEmpty()
    if (setting == null || shown == null) {
        NotKnown(app)
    } else {
        val inUse = AISelection.of(shown)?.instanceId ?: overview?.agents?.instanceId
        val accounts = agentAccounts(choices, overview, inUse)
        if (accounts.isEmpty()) Said("No AI account is signed in on your computer.", isLarge = true)
        else PickAi(accounts, inUse, setting.value, app.store.agentSwitch, visit) { AISelection.account(it) }
    }
    overview?.let(::agentNotes)?.forEach { Said(it) }
    SignIns(app, view, "agents")
    if (setting != null) {
        val words = shown?.let { AISelection.of(it)?.words(choices, withAccount = false) ?: overview?.agents?.words }
        SettingsRow("Model and effort", words) { app.pages.open(SettingDetailPage("Model and effort", listOf(setting.key))) }
    }
    view.setting(SettingsMap.ASK_LIFE_AI)?.let { own ->
        SettingsRow(own.label, own.now(model.shown(own))) { app.openSettings(SettingsMap.openingOf(own)) }
    }
    if (overview != null) {
        SettingsHeading("Backup AI")
        PlainRow(overview.backup ?: "None", "When the usual account reaches its limit, agents continue on this one. Choose it in T3 on your computer.")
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
        ModelChoices(draft ?: remember(stored, choices) { AgentMenu.of(choices, stored) }) { draft = it }
        val picked = draft?.draft
        // Every account's start is in one value: only this one's changes.
        if (picked != null && picked != stored) Save { model.changePart(setting) { AccountDefaults(it).setting(id, picked) } }
        Standing(app, view, setting)
    }
}
