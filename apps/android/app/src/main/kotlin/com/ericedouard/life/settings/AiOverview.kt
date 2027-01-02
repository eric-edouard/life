package com.ericedouard.life.settings

import com.ericedouard.life.answers.HisClock
import com.ericedouard.life.answers.WireInstant
import com.ericedouard.life.settings.ai.AiCatalog
import com.ericedouard.life.settings.ai.ModelSpending
import com.ericedouard.life.settings.ai.Money
import com.ericedouard.life.settings.ai.reset
import java.time.Duration
import java.time.Instant
import kotlinx.serialization.Serializable

/** The AI accounts Life runs on, `read_settings`' `aiOverview`. */
@Serializable data class AiOverview(
    val memory: Memory,
    val askLife: User,
    val agents: User,
    /** The agents' second account, by its name, for when the first runs out. */
    val backup: String? = null,
    /** Each signed-in account's plan; null before it was read. */
    val accounts: List<AiAccount>? = null,
    val privacy: Activity? = null,
) {
    @Serializable data class Activity(val coverage: String, val events: List<Attempt>, val since: WireInstant? = null)

    @Serializable data class Attempt(val at: WireInstant, val recipient: String, val categories: List<String>, val outcome: String) {
        val materials: String get() = when (categories) {
            listOf("text") -> "Text"
            listOf("image") -> "Pictures"
            listOf("text", "image"), listOf("image", "text") -> "Text and pictures"
            else -> "Unknown"
        }
    }

    @Serializable data class Memory(val provider: String, val engine: String? = null, val status: String? = null, val usage: Usage? = null) {
        /** The memory's own login's reading, never one of `accounts`. */
        @Serializable data class Usage(val usedPercent: Double, val resetsAt: WireInstant? = null)

        /** The provider's display name when Memory AI is set up; null when deferred ("Not set up") or blank. */
        val configuredProvider: String?
            get() = provider.trim().takeIf { it.isNotEmpty() && !it.equals("Not set up", ignoreCase = true) }
    }

    /** Ask Life or the agents: `instanceId` is the row of `accounts` it runs on, `effective` its name and model. */
    @Serializable data class User(
        val effective: String,
        val instanceId: String? = null,
        val status: String? = null,
        val switch: Switch? = null,
        val hasNoAccount: Boolean? = null,
        /** Its account is known not to run. Null is no proof that it does: nothing may have been read. */
        val isUnready: Boolean? = null,
        /** Why Ask Life is off, `needed` or `paused`; null while it is on. */
        val setup: String? = null,
    ) {
        /** A move to another account, under way or failed. */
        @Serializable data class Switch(val status: String? = null, val target: String, val reason: String)

        /** The same, as one sentence's part. */
        val words: String get() = effective.replace(" · ", ", ")
    }

    /** Why Ask Life and his agents run on nothing, as the computer declares it; null while they are on (the iPhone's `offWords`). */
    val offWords: String?
        get() = when (askLife.setup) {
            null -> null
            "needed" -> "Not set up yet"
            "paused" -> "Automatic work is off"
            else -> "Off"
        }

    /** Who carries on when his usual AI runs out. */
    val backupWords: String
        get() = if (backup == null) "Nobody takes over" else if (askLife.setup != null) "Nobody takes over now" else "$backup takes over"

    fun account(id: String): AiAccount? = accounts?.firstOrNull { it.instanceId == id }

    internal val users: List<Pair<AccountShare.Job, User>> get() = listOf(AccountShare.Job.AskLife to askLife, AccountShare.Job.Agents to agents)
}

/** One AI account's plan as T3 last read it. Two accounts of one provider are two rows, told apart by `instanceId` alone. */
@Serializable data class AiAccount(
    val instanceId: String,
    val driver: String,
    val label: String,
    val windows: List<Window> = emptyList(),
    val savedResets: SavedResets? = null,
    /** When T3 last read it. */
    val checkedAt: WireInstant? = null,
    /** T3 may not read this account's plan until he allows it. */
    val needsUsageAccess: Boolean = false,
) {
    @Serializable data class Window(
        val id: String,
        val label: String,
        /** The models it counts; none: all of them. */
        val modelIds: List<String>? = null,
        val resetsAt: WireInstant? = null,
        /** Null once its reset has passed: unknown until it is read again. */
        val usedPercent: Double? = null,
        val windowDurationMins: Long? = null,
    ) {
        val left: Double? get() = usedPercent?.let(AccountShare::room)

        /** Null when its use, reset or length is unknown, once it has reset, and once it is used up: never a guess. */
        fun pace(now: Instant): UsagePace? {
            val used = usedPercent?.takeIf { it <= 99 } ?: return null
            val end = resetsAt?.takeIf { it > now } ?: return null
            val whole = windowDurationMins?.takeIf { it > 0 }?.let { it * 60.0 } ?: return null
            val gone = ((whole - Duration.between(now, end).seconds) / whole).coerceIn(0.0, 1.0)
            val lead = used - gone * 100
            return UsagePace(if (lead > 5) UsagePace.State.Ahead else if (lead < -5) UsagePace.State.Under else UsagePace.State.On, 1 - gone)
        }
    }

    /** Resets his plan saved for him to use. */
    @Serializable data class SavedResets(val count: Int, val nextExpiresAt: WireInstant? = null, val options: List<Option>? = null) {
        @Serializable data class Option(val creditId: String, val count: Int, val label: String, val description: String = "", val expiresAt: WireInstant? = null)
    }
}

/** How a window's use compares with the time gone by in it: within 5 points of an even use is on pace. `evenLeft`: what an
 * even use would leave now, from 0 to 1. */
data class UsagePace(val state: State, val evenLeft: Double) {
    enum class State { Ahead, On, Under }

    /** Where its mark sits on a bar of what is left: inside it at both ends. */
    val place: Double get() = evenLeft.coerceIn(0.02, 0.98)

    val words: String
        get() = when (state) {
            State.Ahead -> "Ahead of pace"
            State.On -> "On pace"
            State.Under -> "Under pace"
        }

    /** The same for TalkBack, with what the mark shows. */
    val spoken: String
        get() = words + when (state) {
            State.Ahead -> ": it is being used faster than the time passes."
            State.On -> ": it lasts until it resets."
            State.Under -> ": some will be left when it resets."
        }
}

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
