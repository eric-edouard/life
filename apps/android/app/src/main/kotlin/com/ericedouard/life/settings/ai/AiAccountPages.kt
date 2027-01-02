package com.ericedouard.life.settings.ai

import com.ericedouard.life.settings.AccountShare
import com.ericedouard.life.settings.AiAccount
import com.ericedouard.life.settings.AiOverview
import com.ericedouard.life.settings.ModelsInUse
import com.ericedouard.life.settings.UsagePace
import com.ericedouard.life.settings.priceOf

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.ericedouard.life.App
import com.ericedouard.life.settings.hisClock
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Pill
import java.time.Instant
import com.ericedouard.life.settings.AreYouSure
import com.ericedouard.life.settings.PlainRow
import com.ericedouard.life.settings.RowButton
import com.ericedouard.life.settings.Said
import com.ericedouard.life.settings.SettingsArea
import com.ericedouard.life.settings.SettingsAsk
import com.ericedouard.life.settings.SettingsFrame
import com.ericedouard.life.settings.SettingsHeading
import com.ericedouard.life.settings.SettingsMap
import com.ericedouard.life.settings.SettingsPlace
import com.ericedouard.life.settings.SettingsRow
import com.ericedouard.life.settings.StepRow
import com.ericedouard.life.settings.TryAgain
import com.ericedouard.life.settings.UpdateNeeded
import com.ericedouard.life.settings.WhileInFront
import com.ericedouard.life.settings.inset
import com.ericedouard.life.settings.text

/** Every AI account Life can tell of, and the sign-ins only his computer takes. */
data object AiAccountsPage : SettingsPlace {
    @Composable override fun Content(app: App) {
        val spending = app.store.spending
        WhileInFront { spending.refresh() }
        SettingsFrame(app, "AI accounts", ask = SettingsAsk.of(SettingsArea.AiUsage)) { view ->
            val shares = app.shares(view, all = true)
            val agentSetting = view.setting(SettingsMap.AGENT_AI)
            val acts = app.store.aiAccounts
            var askOpenRouter by remember { mutableStateOf(false) }
            var isOpenRouterUnready by remember { mutableStateOf(false) }
            if (shares.isEmpty()) Said("Accounts unknown.", isLarge = true)
            shares.forEach { SettingsRow(it.name, it.summary) { app.pages.open(AiAccountPage(it.id)) } }
            if (agentSetting != null && !hasOpenRouterAccount(agentSetting.choices.orEmpty())) {
                val isTurningOn = acts.busy == AiAccountAct.OPEN_ROUTER
                val isBusy = acts.busy != null
                val unsure = acts.unsure(AiAccountAct.OPEN_ROUTER, view.readAt)
                SettingsRow(
                    "OpenRouter",
                    when {
                        isTurningOn -> "Turning on…"
                        unsure != null -> unsure
                        else -> "Turn on"
                    },
                    isFlagged = unsure != null,
                ) {
                    if (!isBusy && unsure == null) askOpenRouter = true
                }
                if (unsure != null) TryAgain(app, "Check again")
                ActRefusal(app, acts.refusal(AiAccountAct.OPEN_ROUTER))
                if (isOpenRouterUnready) OpenRouterNotReady(app)
            }
            if (askOpenRouter) {
                AreYouSure(
                    "Turn on OpenRouter?",
                    "Agents you move there send your words to OpenRouter, with the key your computer already has.",
                    "Turn on",
                    isDestructive = false,
                ) { isYes ->
                    askOpenRouter = false
                    if (isYes) {
                        isOpenRouterUnready = false
                        acts.turnOnOpenRouter(agentSetting?.readFrom, checkedAt = view.readAt) {
                            val updatedChoices = app.store.settingsModel.view?.setting(SettingsMap.AGENT_AI)?.choices.orEmpty()
                            isOpenRouterUnready = !hasOpenRouterAccount(updatedChoices)
                        }
                    }
                }
            }
            view.macSteps.filter { it.section == "ai" || it.section == "agents" }.forEach { StepRow(app, view, it) }
            Said("Sign in to more accounts on your computer.")
        }
    }
}

/** One account: each of its limits, the permission to read them, and its saved resets. */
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
                id == "pi" || account?.driver == "pi" -> OpenRouterUse(spending)
                account != null -> Limits(app, account, view.setting(SettingsMap.AGENT_AI)?.readFrom, ModelsInUse(id, overview, view.setting(SettingsMap.AGENT_AI)?.choices.orEmpty()))
                else -> Said("Usage unknown.", isLarge = true)
            }
        }
    }

    @Composable
    private fun OpenRouterUse(spending: SpendingModel) {
        val router = spending.now?.openRouter
        val unknown = if (spending.hasRead) "Unknown" else "Reading"
        val total = router?.totalMonthly?.words ?: router?.memoryAndVoice?.meteredUsageCost?.words ?: unknown
        val agentsCost =
            if (router == null) unknown
            else
                router.agents?.meteredUsageCost?.words
                    ?: if ((router.agents?.tokens ?: 0) > 0) "Unknown" else "$0.00"
        PlainRow("Credit left", router?.creditLeft?.words ?: unknown)
        PlainRow("Spent this month", total)
        PlainRow("Memory and voice", router?.memoryAndVoice?.meteredUsageCost?.words ?: unknown)
        PlainRow("Ask Life and agents", agentsCost)
    }

    @Composable
    private fun MemoryUse(memory: AiOverview.Memory, spending: SpendingModel) {
        val usage = memory.usage
        if (memory.engine == "openrouter") {
            OpenRouterUse(spending)
        } else if (usage != null) {
            LimitUse("Plan", null, AccountShare.room(usage.usedPercent), usage.resetsAt, null, Brand.current.ink)
        } else {
            Said("Usage unknown.", isLarge = true)
        }
        memory.status?.let { Said(it) }
    }

    @Composable
    private fun Limits(app: App, account: AiAccount, readFrom: String?, models: ModelsInUse) {
        val acts = app.store.aiAccounts
        val unsure = acts.unsure(account)
        // What he is asked about, as he saw it: that is what is sent.
        var asked by remember { mutableStateOf<Question?>(null) }
        if (account.needsUsageAccess) {
            Said("T3 needs your permission to read this account’s usage.", isLarge = true)
            if (acts.busy == id) Said("Waiting for your computer")
            else if (unsure == null) Pill("Allow on your computer", primary = true, Modifier.inset.padding(vertical = 8.dp)) {
                asked = Question("Are you sure?", "Your computer lets T3 read how much of ${account.label} is left.", "Allow", account, AiAccountAct.AllowUsageAccess)
            }
        } else if (account.windows.isEmpty()) {
            Said("Usage unknown.", isLarge = true)
        } else {
            account.windows.forEach { window ->
                val isInUse = models.isCounted(window) != false
                val color = Brand.current.ai.let { if (isInUse) it else it.copy(alpha = 0.5f) }
                LimitUse(window.label, "Not the model in use".takeIf { !isInUse }, window.left, window.resetsAt, window.pace(Instant.now()), color)
            }
        }
        unsure?.let {
            Said(it, isLarge = true)
            TryAgain(app, "Check again")
        }
        ActRefusal(app, acts.refusal(id))
        account.savedResets?.takeIf { it.count > 0 }?.let { saved ->
            Resets(saved, canUse = unsure == null && acts.busy == null) { creditId ->
                val count = if (saved.count == 1) "1 saved reset" else "${saved.count} saved resets"
                asked = Question(
                    "Use a saved reset?", "${account.label} starts full again now. You have $count, and this uses one.", "Use it", account,
                    AiAccountAct.UseSavedReset(saved.count, creditId),
                )
            }
            if (acts.busy == id) Said("Waiting for your computer")
        }
        asked?.let { question ->
            AreYouSure(question.title, question.message, question.action, isDestructive = false) { isYes ->
                asked = null
                if (isYes) acts.act(question.account, question.act, readFrom)
            }
        }
    }

    private data class Question(val title: String, val message: String, val action: String, val account: AiAccount, val act: AiAccountAct)

    /** The saved resets, each kind on its row when the plan has several. */
    @Composable
    private fun Resets(saved: AiAccount.SavedResets, canUse: Boolean, use: (creditId: String?) -> Unit) {
        val clock = hisClock()
        val options = saved.options.orEmpty()

        @Composable
        fun row(title: String, until: Instant?, detail: String, creditId: String?) = PlainRow(
            title, until?.let { "Use before ${clock.wholeDay(it)}" } ?: detail,
            trailing = if (canUse) { { RowButton("Use", title) { use(creditId) } } } else null,
        )
        SettingsHeading("Saved resets")
        if (options.size > 1) options.forEach { row(if (it.count > 1) "${it.count} ${it.label}" else it.label, it.expiresAt, it.description, it.creditId) }
        else row(if (saved.count == 1) "1 saved reset" else "${saved.count} saved resets", saved.nextExpiresAt, "Fills your limits again", null)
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

/** Turned on, and still no account to use: the page on his computer that finishes it. */
@Composable
internal fun OpenRouterNotReady(app: App) {
    Said("OpenRouter isn’t ready yet. Set it up in Life on your computer.", isProblem = true)
    Pill("Open on your computer", primary = false, Modifier.inset.padding(vertical = 4.dp)) { app.openAccountsOnComputer() }
}

/** Why his last act on an account was not done, with the way on when his computer is too old for it. */
@Composable
internal fun ActRefusal(app: App, refusal: LifeError?) {
    if (refusal is LifeError.Failed && refusal.needsUpdate) UpdateNeeded(app, refusal.reason) else refusal?.let { Said(it.reason, isProblem = true) }
}
