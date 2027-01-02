package com.ericedouard.life.settings.ai

import com.ericedouard.life.answers.HisClock
import com.ericedouard.life.settings.AiAccount
import com.ericedouard.life.settings.AiOverview
import com.ericedouard.life.settings.Setting
import java.time.Instant

internal val AiOverview.users: List<Pair<AccountShare.Job, AiOverview.User>>
    get() = listOf(AccountShare.Job.AskLife to askLife, AccountShare.Job.Agents to agents)

/** What is left on one AI account: one bar. A share Life doesn't know is null, never a full or an empty account. */
data class AccountShare(
    val id: String,
    val name: String,
    val jobs: List<Job>,
    /** From 0 to 1. */
    val left: Double?,
    /** What is left of an account paid by credit. */
    val credit: Money? = null,
    val resetsAt: Instant? = null,
    /** The window `left` and `resetsAt` are of; null for the memory's own reading, whose length Life isn't told. */
    val window: AiAccount.Window? = null,
    val needsAccess: Boolean = false,
) {
    enum class Job { Memory, AskLife, Agents }

    val isUsedUp: Boolean get() = left != null && left < 0.01

    /** "Ask Life and agents". */
    val jobWords: String get() = wordsOf(jobs) ?: "Not in use"

    /** What is left: "62% left", "$14.20 left", "Used up", "Unknown". */
    val figure: String get() = if (isUsedUp) "Used up" else credit?.let { "${it.words} left" } ?: left?.let { "${percent(it)}% left" } ?: "Unknown"

    /** Its row among all accounts: "Agents. 62% left". */
    val summary: String get() = "$jobWords. ${if (needsAccess) "Permission needed" else if (left == null && credit == null) "Usage unknown" else figure}"

    fun foot(now: Instant, clock: HisClock): String? =
        if (credit != null) "Pay as you go" else if (needsAccess) "Permission needed" else clock.reset(resetsAt, now)

    companion object {
        /** The memory's row: its own login, never one of the agents' accounts. */
        const val MEMORY = "memory"

        internal fun room(usedPercent: Double) = (1 - usedPercent / 100).coerceIn(0.0, 1.0)
        fun percent(left: Double): Long = Math.round(left * 100)

        /** The one line under the AI usage summary: what is wrong first (the iPhone's `AccountShare.line`). */
        fun line(shares: List<AccountShare>): String? {
            if (shares.isEmpty()) return null
            shares.firstOrNull { it.isUsedUp }?.let { return "${it.name} is used up" }
            if (shares.all { it.left == null }) return null
            if (shares.any { it.left == null }) return "Partly unknown"
            return if (shares.any { (it.left ?: 1.0) < 0.15 }) "Almost used up" else "Plenty left"
        }

        /** The memory's account first, then Ask Life's and the agents', one row when they share it. `choices` are Agent AI's,
         * which tell a model's id from its name. */
        fun of(overview: AiOverview, spending: ModelSpending?, choices: List<Setting.Choice>): List<AccountShare> {
            val memory = overview.memory
            val isMemoryOpenRouter = memory.provider == "OpenRouter" || memory.engine == "openrouter"
            val router = spending?.openRouter.takeIf { isMemoryOpenRouter }
            val spentThisMonth = router?.totalMonthly?.amount ?: router?.memoryAndVoice?.meteredUsageCost?.amount ?: 0.0
            // A credit's bar is what is left of what is left and spent this month together.
            val credit = router?.creditLeft?.amount?.let { if (it > 0) it / (it + spentThisMonth) else 0.0 }
            val openRouterIds = overview.accounts.orEmpty()
                .filter { it.instanceId == "pi" || it.driver == "pi" }
                .map { it.instanceId }
                .toSet() + "pi"
            val mergedAgentJobs = if (isMemoryOpenRouter) {
                overview.users.filter { it.second.instanceId in openRouterIds }.map { it.first }
            } else emptyList()
            val own = AccountShare(
                MEMORY, memory.provider, listOf(Job.Memory) + mergedAgentJobs,
                memory.usage?.usedPercent?.let(::room) ?: credit, router?.creditLeft, memory.usage?.resetsAt,
            )
            val rest = overview.users
                .mapNotNull { (_, user) ->
                    val id = user.instanceId ?: return@mapNotNull null
                    if (isMemoryOpenRouter && id in openRouterIds) null else of(id, overview, spending, choices, user.effective)
                }
                .distinctBy { it.id }
            return listOf(own) + rest
        }

        /** Every account Life can tell of: those it runs on, then the signed-in ones it doesn't. */
        fun all(overview: AiOverview, spending: ModelSpending?, choices: List<Setting.Choice>): List<AccountShare> {
            val used = of(overview, spending, choices)
            val mergedOpenRouter = (used.firstOrNull { it.id == MEMORY }?.jobs?.size ?: 0) > 1
            return used + overview.accounts.orEmpty().filter { account ->
                used.none { it.id == account.instanceId } &&
                    !(mergedOpenRouter && (account.instanceId == "pi" || account.driver == "pi"))
            }.map { of(it.instanceId, overview, spending, choices, it.label) }
        }

        private fun of(
            id: String,
            overview: AiOverview,
            spending: ModelSpending?,
            choices: List<Setting.Choice>,
            named: String,
        ): AccountShare {
            val account = overview.account(id)
            val isOpenRouter = id == "pi" || account?.driver == "pi"
            val router = spending?.openRouter.takeIf { isOpenRouter }
            val routerSpent = router?.totalMonthly?.amount
                ?: ((router?.memoryAndVoice?.meteredUsageCost?.amount ?: 0.0) + (router?.agents?.meteredUsageCost?.amount ?: 0.0))
            val routerCreditLeft = router?.creditLeft?.amount?.let { if (it > 0) it / (it + routerSpent) else 0.0 }
            val models = ModelsInUse(id, overview, choices)
            val window = account?.windows?.filter { it.usedPercent != null && models.isCounted(it) == true }?.maxByOrNull { it.usedPercent!! }
            return AccountShare(
                id, account?.label ?: named.substringBefore(" · "), overview.users.filter { it.second.instanceId == id }.map { it.first },
                if (isOpenRouter) routerCreditLeft else window?.left, router?.creditLeft, window?.resetsAt, window,
                account?.needsUsageAccess == true,
            )
        }

        private fun wordsOf(jobs: List<Job>): String? {
            val names = jobs.mapIndexed { index, job ->
                when (job) {
                    Job.Memory -> if (index == 0) "Memory" else "memory"
                    Job.AskLife -> "Ask Life"
                    Job.Agents -> if (index == 0) "Agents" else "agents"
                }
            }
            return if (names.size < 2) names.firstOrNull() else names.dropLast(1).joinToString(", ") + " and " + names.last()
        }

        /** What a used-up account stops: "Ask Life and agents are paused, not memory." Null when none is used up. With a backup
         * the agents go on. */
        fun paused(shares: List<AccountShare>, backup: String?): String? {
            val dry = shares.filter { it.isUsedUp }.flatMap { it.jobs }
            val stopped = if (backup == null) dry else dry.filter { it == Job.Memory }
            val goesOn = if (stopped == dry) null else "Agents use your backup, $backup."
            val who = wordsOf(stopped) ?: return goesOn
            val verb = if (stopped.size > 1 || stopped == listOf(Job.Agents)) "are" else "is"
            val isMemoryFine = Job.Memory !in stopped && shares.any { it.jobs == listOf(Job.Memory) && (it.left ?: 0.0) > 0 }
            return listOfNotNull("$who $verb paused${if (isMemoryFine) ", not memory" else ""}.", goesOn).joinToString(" ")
        }

        /** The account to offer once the agents' is used up: one they can run on, known to have room; his backup first, then the
         * one with most left. */
        fun offer(
            shares: List<AccountShare>,
            overview: AiOverview,
            choices: List<Setting.Choice>,
            spending: ModelSpending? = null,
        ): AccountShare? {
            if (shares.none { it.isUsedUp && Job.Agents in it.jobs }) return null
            return all(overview, spending, choices)
                .filter { share -> (share.left ?: 0.0) > 0.01 && share.id != MEMORY && share.id != overview.agents.instanceId && choices.any { it.agent?.instanceId == share.id } }
                .maxByOrNull { if (overview.backup?.startsWith(it.name) == true) 2.0 else it.left!! }
        }
    }
}

/** The models Ask Life and the agents run on at account `id`, to tell the windows that count them. */
class ModelsInUse(id: String, overview: AiOverview, choices: List<Setting.Choice>) {
    private val effective = overview.users.filter { it.second.instanceId == id }.map { it.second.effective }
    private val ids = choices.mapNotNull { it.agent }.filter { it.instanceId == id && "${it.account} · ${it.modelName}" in effective }.map { it.modelId }.toSet()

    /** Whether `window` counts a model in use; null when Life can't tell which model that is. */
    fun isCounted(window: AiAccount.Window): Boolean? {
        val models = window.modelIds.orEmpty()
        if (models.isEmpty() || models.any { model -> ids.any { model in it || it in model } || effective.any { model in it } }) return true
        return if (ids.isEmpty()) null else false
    }
}

/** How an account is paid; null when Life doesn't know. By a memory AI's stored value, or the driver of an agents' account. */
fun priceOf(provider: String?): String? = AiCatalog.priceOf(provider)

internal const val PAY_AS_YOU_GO = AiCatalog.PAY_AS_YOU_GO
