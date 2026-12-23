package com.ericedouard.life.settings

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.ericedouard.life.App
import com.ericedouard.life.cards.hisClock
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.isLargeText
import com.ericedouard.life.ui.small
import java.time.Instant
import java.time.YearMonth
import java.time.format.TextStyle
import java.util.Locale
import kotlin.random.Random
import kotlinx.serialization.json.JsonElement

/** What Life's own reads say of his AI accounts, for a page. */
private fun App.shares(view: SettingsView, all: Boolean = false): List<AccountShare> = view.aiOverview?.let {
    val choices = view.setting(SettingsMap.AGENT_AI)?.choices.orEmpty()
    if (all) AccountShare.all(it, store.spending.now, choices) else AccountShare.of(it, store.spending.now, choices)
}.orEmpty()

/** What is left on each AI account, what Life itself used month by month, and the way to every choice about both. */
@Composable
internal fun AiUsageArea(app: App) {
    val spending = app.store.spending
    WhileInFront {
        spending.refresh()
        spending.refreshEarlier()
    }
    val visit = rememberSaveable { Random.nextLong() }
    val dry = app.store.settingsModel.view?.let { app.shares(it) }?.firstOrNull { it.isUsedUp }
    SettingsFrame(app, SettingsArea.AiUsage.title, dry?.let { "${it.name} is used up" }, SettingsAsk.of(SettingsArea.AiUsage)) { view ->
        val overview = view.aiOverview
        if (overview == null) {
            Said("Usage unknown.", isLarge = true)
        } else {
            val shares = app.shares(view)
            shares.forEach { share ->
                val isReading = share.id == AccountShare.MEMORY && share.left == null && !spending.hasRead
                AccountUse(share, isReading) { app.pages.open(AiAccountPage(share.id)) }
            }
            Said("Whole accounts, including your own chats.")
            UsedUp(app, view, overview, shares, visit)
        }
        UsedByLife(spending)
        AiUsageRows(app, view)
        AreaRows(app, view, SettingsArea.AiUsage)
    }
}

/** What stopped, and the one tap that starts it again on another account. */
@Composable
private fun UsedUp(app: App, view: SettingsView, overview: AiOverview, shares: List<AccountShare>, visit: Long) {
    val switch = app.store.agentSwitch
    AccountShare.paused(shares, overview.backup)?.let { Said(it, isLarge = true) }
    AccountShare.offer(shares, overview, view.setting(SettingsMap.AGENT_AI)?.choices.orEmpty())?.let { offer ->
        Pill(if (switch.isBusy) "Saving…" else "Use ${offer.name}", primary = true, Modifier.inset.padding(vertical = 8.dp)) {
            switch.use(AISelection.account(offer.id), offer.name, visit)
        }
    }
    SwitchOutcome(switch, visit)
}

/** What a switch did, with Undo, or why it didn't. */
@Composable
internal fun SwitchOutcome(switch: SettingSwitch, visit: Long) {
    val outcome = switch.outcome(visit) ?: return
    outcome.words?.let { words ->
        val isOffered = outcome.undo != null && !switch.isBusy
        PlainRow(words, trailing = if (isOffered) { { RowButton("Undo", "the change") { switch.undo(visit) } } } else null)
    }
    outcome.problem?.let { Said(it, isProblem = true) }
}

/** The choices under the picture, each with what it is now. */
@Composable
private fun AiUsageRows(app: App, view: SettingsView) {
    val model = app.store.settingsModel
    view.setting(SettingsMap.MEMORY_AI)?.let { SettingsRow(app, SettingsPath.Ai(AiPage.Memory), it.label, it.now(model.shown(it))) }
    view.setting(SettingsMap.AGENT_AI)?.let { SettingsRow(app, SettingsPath.Ai(AiPage.Agents), it.label, view.agentAiWords(model::shown)) }
    val limit = view.setting(SettingsMap.SPENDING_LIMIT) ?: return
    val spending = app.store.spending.now
    // With plans alone a limit counts nothing.
    if (view.isSpendingCounted(spending) == false && !limit.isChanged) return
    val shown = model.shown(limit)?.takeIf(limit::isKnown)
    SettingsRow(app, SettingsPath.Ai(AiPage.SpendingLimit), limit.label, shown?.let { spendingWords(spending?.month, it.amount) })
}

/** Whether a spending limit counts anything with the AIs he uses now; null when that isn't known. */
internal fun SettingsView.isSpendingCounted(spending: ModelSpending?): Boolean? {
    val providers = listOf(SettingsMap.MEMORY_AI, "backfillEngine").map { setting(it)?.value?.text } +
        aiOverview?.users.orEmpty().map { (_, user) -> user.instanceId?.let { aiOverview?.account(it) }?.driver }
    return isPaidByUse(providers, spending)
}

/** "Claude, Opus, high effort", then Ask Life's when it has its own; null when it isn't known. */
internal fun SettingsView.agentAiWords(shown: (Setting) -> JsonElement?): String? {
    fun held(key: String) = setting(key)?.let { setting -> shown(setting)?.takeIf(setting::isKnown) }?.let(AISelection::of)
    val choices = setting(SettingsMap.AGENT_AI)?.choices.orEmpty()
    val agents = held(SettingsMap.AGENT_AI)?.words(choices)
    val ask = held(SettingsMap.ASK_LIFE_AI)?.words(choices)
    val usual = agents ?: aiOverview?.agents?.words ?: return null
    return if (ask == null || ask == agents) usual else "$usual. Ask Life: $ask"
}

/** One account: what is left, whose work it does, when it is full again. */
@Composable
private fun AccountUse(share: AccountShare, isReading: Boolean, open: () -> Unit) {
    val brand = Brand.current
    val now = Instant.now()
    val pace = share.window?.pace(now)
    val foot = share.foot(now, hisClock())
    val figure = if (isReading) "Reading" else share.figure
    val spoken = listOfNotNull(share.name, share.jobWords, figure, foot, pace?.spoken).joinToString(", ")
    Column(
        Modifier.fillMaxWidth().clickable(role = Role.Button, onClick = open).semantics(mergeDescendants = true) { contentDescription = spoken }
            .heightIn(min = 48.dp).inset.padding(vertical = 12.dp),
        Arrangement.spacedBy(8.dp),
    ) {
        Beside(share.name, share.jobWords, figure, foot, if (share.isUsedUp) brand.flag else brand.ink)
        UsageBar(share.left, if (AccountShare.Job.Memory in share.jobs) brand.ink else brand.ai, pace)
        pace?.let { PaceWords(it) }
    }
}

/** A name with a line under it, and a figure with one under it; stacked in large text. */
@Composable
internal fun Beside(name: String, under: String?, figure: String, foot: String?, color: Color) {
    val brand = Brand.current
    val strong = body(color).copy(fontWeight = FontWeight.SemiBold)
    if (isLargeText) {
        Column(Modifier.clearAndSetSemantics {}) {
            BasicText(name, style = body(brand.ink))
            under?.let { BasicText(it, style = small(brand.muted)) }
            BasicText(figure, style = strong)
            foot?.let { BasicText(it, style = small(brand.muted)) }
        }
        return
    }
    Row(Modifier.fillMaxWidth().clearAndSetSemantics {}, Arrangement.spacedBy(12.dp)) {
        Column(Modifier.weight(1f)) {
            BasicText(name, style = body(brand.ink))
            under?.let { BasicText(it, style = small(brand.muted)) }
        }
        Column(horizontalAlignment = Alignment.End) {
            BasicText(figure, style = strong)
            foot?.let { BasicText(it, style = small(brand.muted)) }
        }
    }
}

/** What is left, as a flat bar with the pace marked across it. Not known or used up, the track stays empty: the words beside it
 * tell the two apart. Ahead of pace, the stretch he went too far is tinted. */
@Composable
internal fun UsageBar(left: Double?, color: Color, pace: UsagePace?) {
    val brand = Brand.current
    Canvas(Modifier.fillMaxWidth().height(18.dp).clearAndSetSemantics {}) {
        val bar = 10.dp.toPx()
        val top = (size.height - bar) / 2
        val round = CornerRadius(bar / 2)
        drawRoundRect(brand.tint, Offset(0f, top), Size(size.width, bar), round)
        val filled = if (left != null && left > 0) maxOf(bar, size.width * left.toFloat()) else 0f
        val mark = pace?.let { size.width * it.place.toFloat() }
        if (mark != null && pace.state == UsagePace.State.Ahead && mark > filled) {
            drawRect(color.copy(alpha = 0.3f), Offset(filled - bar / 2, top), Size(mark - filled + bar / 2, bar))
        }
        if (filled > 0) drawRoundRect(color, Offset(0f, top), Size(filled, bar), round)
        if (mark != null) {
            val (width, gap) = 3.dp.toPx() to 2.dp.toPx()
            drawRect(brand.page, Offset(mark - width / 2 - gap, top), Size(width + gap * 2, bar))
            drawRoundRect(brand.ink, Offset(mark - width / 2, 0f), Size(width, size.height), CornerRadius(width / 2))
        }
    }
}

/** The pace in words, centred under its mark and whole at both ends. */
@Composable
private fun PaceWords(pace: UsagePace) {
    val brand = Brand.current
    val isAhead = pace.state == UsagePace.State.Ahead
    Layout({
        BasicText(pace.words, style = small(if (isAhead) brand.ink else brand.muted).copy(fontWeight = if (isAhead) FontWeight.SemiBold else FontWeight.Normal))
    }, Modifier.fillMaxWidth().clearAndSetSemantics {}) { measurables, constraints ->
        val words = measurables.single().measure(constraints.copy(minWidth = 0))
        val x = (constraints.maxWidth * pace.place - words.width / 2.0).toInt().coerceIn(0, (constraints.maxWidth - words.width).coerceAtLeast(0))
        layout(constraints.maxWidth, words.height) { words.place(x, 0) }
    }
}

/** Life's own part of it: this month in words, then the last months as bars. */
@Composable
private fun UsedByLife(spending: SpendingModel) {
    val brand = Brand.current
    val current = remember { YearMonth.now() }
    val months = spending.months(current)
    val now = months.last()
    SettingsHeading("Used by Life in ${current.month.getDisplayName(TextStyle.FULL, Locale.ENGLISH)}")
    Column(Modifier.inset.padding(vertical = 4.dp).fillMaxWidth(), Arrangement.spacedBy(4.dp)) {
        Legend("Memory", now.memory, brand.ink, CircleShape, spending.hasRead)
        Legend("Agents", now.agents, brand.ai, RoundedCornerShape(3.dp), spending.hasRead)
        val shown = AiMonth.shown(months)
        if (shown.isNotEmpty()) MonthBars(shown)
    }
}

@Composable
private fun Legend(name: String, tokens: Long?, color: Color, shape: Shape, hasRead: Boolean) {
    Row(Modifier.semantics(mergeDescendants = true) {}, Arrangement.spacedBy(8.dp), Alignment.CenterVertically) {
        Box(Modifier.size(10.dp).background(color, shape))
        BasicText("$name: ${if (hasRead) AiMonth.words(tokens) else "Reading"}", style = small(Brand.current.ink))
    }
}

/** A bar for each month, the memory's part under the agents'; one not known has none, and says so when spoken. */
@Composable
private fun MonthBars(months: List<AiMonth>) {
    val brand = Brand.current
    val most = months.maxOf { (it.memory ?: 0) + (it.agents ?: 0) }.coerceAtLeast(1)
    Row(Modifier.fillMaxWidth().padding(top = 12.dp), Arrangement.spacedBy(12.dp), Alignment.Bottom) {
        months.forEach { month ->
            val name = month.month.month
            val spoken = "${name.getDisplayName(TextStyle.FULL, Locale.ENGLISH)}. Memory: ${AiMonth.words(month.memory)}. Agents: ${AiMonth.words(month.agents)}"
            Column(Modifier.weight(1f).clearAndSetSemantics { contentDescription = spoken }, Arrangement.spacedBy(4.dp), Alignment.CenterHorizontally) {
                Column(Modifier.fillMaxWidth().height(96.dp), Arrangement.spacedBy(2.dp, Alignment.Bottom)) {
                    listOf(month.agents to brand.ai, month.memory to brand.ink).forEach { (tokens, color) ->
                        // A use too small to draw still shows.
                        if (tokens != null && tokens > 0) Box(Modifier.fillMaxWidth().height((92.dp * (tokens.toFloat() / most)).coerceAtLeast(2.dp)).background(color, RoundedCornerShape(4.dp)))
                    }
                }
                BasicText(name.getDisplayName(TextStyle.SHORT, Locale.ENGLISH), maxLines = 1, style = small(brand.muted))
            }
        }
    }
}

/** One account: each of its limits, and its saved resets. */
data class AiAccountPage(val id: String) : SettingsPlace {
    @Composable override fun Content(app: App) {
        val spending = app.store.spending
        WhileInFront { spending.refresh() }
        val share = app.store.settingsModel.view?.let { app.shares(it, all = true) }?.firstOrNull { it.id == id }
        SettingsFrame(app, share?.name ?: "AI account", ask = SettingsAsk.of(SettingsArea.AiUsage)) { view ->
            val overview = view.aiOverview
            val account = overview?.account(id)
            val price = priceOf(if (id == AccountShare.MEMORY) view.setting(SettingsMap.MEMORY_AI)?.value?.text else account?.driver)
            listOfNotNull(share?.jobWords, price).joinToString(" ") { "$it." }.ifEmpty { null }?.let { Said(it, isLarge = true) }
            when {
                overview == null -> Said("Usage unknown.", isLarge = true)
                id == AccountShare.MEMORY -> MemoryUse(overview.memory, spending)
                account != null -> Limits(account, ModelsInUse(id, overview, view.setting(SettingsMap.AGENT_AI)?.choices.orEmpty()))
                else -> Said("Usage unknown.", isLarge = true)
            }
        }
    }

    @Composable
    private fun MemoryUse(memory: AiOverview.Memory, spending: SpendingModel) {
        val usage = memory.usage
        if (memory.engine == "openrouter") {
            val router = spending.now?.openRouter
            val unknown = if (spending.hasRead) "Unknown" else "Reading"
            PlainRow("Credit left", router?.creditLeft?.words ?: unknown)
            PlainRow("Spent this month", router?.memoryAndVoice?.meteredUsageCost?.words ?: unknown)
        } else if (usage != null) {
            LimitUse("Plan", null, AccountShare.room(usage.usedPercent), usage.resetsAt, null, Brand.current.ink)
        } else {
            Said("Usage unknown.", isLarge = true)
        }
        memory.status?.let { Said(it) }
    }

    @Composable
    private fun Limits(account: AiAccount, models: ModelsInUse) {
        if (account.needsUsageAccess) Said("T3 needs your permission to read this account’s usage. You can give it on your computer.", isLarge = true)
        else if (account.windows.isEmpty()) Said("Usage unknown.", isLarge = true)
        else account.windows.forEach { window ->
            val isInUse = models.isCounted(window) != false
            val color = Brand.current.ai.let { if (isInUse) it else it.copy(alpha = 0.5f) }
            LimitUse(window.label, "Not the model in use".takeIf { !isInUse }, window.left, window.resetsAt, window.pace(Instant.now()), color)
        }
        val saved = account.savedResets?.takeIf { it.count > 0 } ?: return
        SettingsHeading("Saved resets")
        val clock = hisClock()
        val options = saved.options.orEmpty()
        if (options.size > 1) {
            options.forEach { PlainRow(if (it.count > 1) "${it.count} ${it.label}" else it.label, it.expiresAt?.let { end -> "Use before ${clock.wholeDay(end)}" } ?: it.description) }
        } else {
            PlainRow(if (saved.count == 1) "1 saved reset" else "${saved.count} saved resets", saved.nextExpiresAt?.let { "Use before ${clock.wholeDay(it)}" } ?: "Fills your limits again")
        }
    }

    /** One limit: what is left, and when it is full again. */
    @Composable
    private fun LimitUse(name: String, under: String?, left: Double?, resetsAt: Instant?, pace: UsagePace?, color: Color) {
        val figure = left?.let { "${AccountShare.percent(it)}% left" } ?: "Unknown"
        val foot = hisClock().reset(resetsAt, Instant.now()) ?: "Reset time unknown"
        val spoken = listOfNotNull(name, under, figure, foot, pace?.spoken).joinToString(", ")
        Column(Modifier.fillMaxWidth().semantics(mergeDescendants = true) { contentDescription = spoken }.inset.padding(vertical = 12.dp), Arrangement.spacedBy(8.dp)) {
            Beside(name, under, figure, foot, Brand.current.ink)
            UsageBar(left, color, pace)
            pace?.let { PaceWords(it) }
        }
    }
}
