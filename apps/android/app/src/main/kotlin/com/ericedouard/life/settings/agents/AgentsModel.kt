package com.ericedouard.life.settings.agents

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import kotlin.time.Duration
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import com.ericedouard.life.settings.SettingsModel

/**
 * His agents, read and changed for every page that shows them. One change at a time of what an agent runs on, and one of
 * whether it works, which a move never holds back; each sent once. What Life passed on, or whose answer was lost, is under way
 * until Life's own read shows it done, failed, or nothing of it (`watch`). All of it belongs to one pairing. Used from the
 * main thread.
 */
class AgentsModel(
    private val api: () -> LifeAPI?,
    private val scope: CoroutineScope,
    private val every: Duration = 1.5.seconds,
    private val showsHiddenInLife: () -> Boolean = { false },
    private val hiddenEpoch: () -> Long = { 0L },
) {
    var view by mutableStateOf<RegisteredAgents?>(null)
        private set
    var work by mutableStateOf<AgentWork?>(null)
        private set
    var workPairingId: String? = null
        private set
    /** Why the last read of their work failed; `work` may then be old. */
    var workProblem by mutableStateOf<String?>(null)
        private set
    /** Why the last read failed; `view` may then be old. */
    var problem by mutableStateOf<String?>(null)
        private set

    /** What a change is of: whether `agent` works, or what it runs on. */
    private data class Subject(val agent: String, val isActivity: Boolean) {
        constructor(agent: String, change: AgentChange) : this(agent, change is AgentChange.Activity)
    }

    /** A change not seen done. `ask`: what its move goes by, once known. `last`: the move that stood before it. `isDone`: Life
     * did it, and was not read since. */
    private data class Pending(
        val change: AgentChange, val isSent: Boolean = false, val isDone: Boolean = false, val ask: String? = null, val last: String? = null,
    )

    private val pending = mutableStateMapOf<Subject, Pending>()
    private val refusals = mutableStateMapOf<String, String>()
    /** Those whose last change may still land: Life is read before anything more is sent. */
    private val unsure = mutableSetOf<Subject>()
    private var pairingId: String? = null
    private var asked = 0
    private var landed = 0
    private var answered = 0

    private fun current(): LifeAPI? {
        val api = api()
        if (api?.pairingId != pairingId) {
            pairingId = api?.pairingId
            view = null
            work = null
            workPairingId = null
            workProblem = null
            problem = null
            pending.clear()
            refusals.clear()
            unsure.clear()
        }
        return api
    }

    private fun holds(api: LifeAPI) = current()?.pairingId == api.pairingId

    /** Why his last change of an agent was not kept, until he changes it again. */
    fun refusal(agent: String): String? = refusals[agent]

    /** What he picked for `agent` to run on, until Life shows it or says no. */
    fun picked(agent: String): AgentChange? = pending[Subject(agent, isActivity = false)]?.change

    /** Whether he set it to work or to stop, until Life shows it or says no. */
    fun turned(agent: String): Boolean? = (pending[Subject(agent, isActivity = true)]?.change as? AgentChange.Activity)?.isActive

    /** Whether `agent` moves to another account now, whoever asked. */
    fun isMoving(agent: String): Boolean = when (val mine = picked(agent)) {
        null -> view?.takeIf { it.isServed }?.agent(agent)?.move?.phase == RegisteredAgent.Move.Phase.Starting
        else -> mine is AgentChange.Runtime
    }

    /** Whether another account, model or effort can be sent now. Moving or not, an agent can be stopped. */
    fun canChangeRun(agent: String): Boolean = picked(agent) == null && !isMoving(agent)

    private fun sent(agent: String) = listOf(true, false).map { Subject(agent, it) }.filter { pending[it]?.isSent == true }

    /** Whether only Life's next reads can tell how `agent` stands. */
    fun isUnsettled(agent: String): Boolean = sent(agent).isNotEmpty() || picked(agent) == null && isMoving(agent)

    fun readAgain() {
        scope.launch { refresh() }
    }

    /** What Life holds now, or null when it can't be told. */
    suspend fun refresh(): RegisteredAgents? {
        val api = current() ?: return null
        val mine = ++asked
        val after = answered
        val read = try {
            api.readRegisteredAgents(view)
        } catch (e: LifeError) {
            if (holds(api)) problem = e.reason
            return null
        }
        if (!holds(api) || after != answered) return null
        if (mine < landed) return view
        landed = mine
        view = read
        problem = null
        settle(read)
        return read
    }

    suspend fun refreshWork() {
        val api = current() ?: return
        val includeHidden = showsHiddenInLife()
        val epoch = hiddenEpoch()
        try {
            val read = api.readAgentWork(includeHidden = includeHidden)
            if (holds(api) && epoch == hiddenEpoch() && includeHidden == showsHiddenInLife()) {
                workPairingId = api.pairingId
                work = read
                workProblem = null
            }
        } catch (e: LifeError) {
            // Each agent then says only whether it is active.
            if (holds(api)) workProblem = e.reason
        }
    }

    fun forgetWork() {
        work = null
        workProblem = null
        workPairingId = null
    }

    /** What `read` says of each change on its way. */
    private fun settle(read: RegisteredAgents) {
        for ((subject, sent) in pending.toMap()) {
            if (!sent.isSent) continue
            val agent = read.agent(subject.agent)
            val move = agent?.move
            // Its own move, by the ask Life gave; its answer lost, a new one to the same account.
            val isOwn = move != null && (if (sent.ask != null) move.ask == sent.ask else move.ask != sent.last && move.to == (sent.change as? AgentChange.Runtime)?.to)
            when {
                // Life did it, however its read words it.
                sent.isDone -> pending.remove(subject)
                // Not served, Life may name no agent at all: that says nothing of this one.
                !read.isServed -> fail(subject, NOT_SERVED)
                agent == null -> pending.remove(subject)
                isOwn -> when (move!!.phase) {
                    RegisteredAgent.Move.Phase.Starting -> pending[subject] = sent.copy(ask = move.ask)
                    RegisteredAgent.Move.Phase.Failed -> fail(subject, move.reason ?: "Life couldn’t move it.")
                    else -> pending.remove(subject)
                }
                sent.change.isIn(agent) -> pending.remove(subject)
            }
        }
    }

    private fun fail(subject: Subject, why: String) {
        pending.remove(subject)
        refusals[subject.agent] = why
    }

    fun change(agent: String, change: AgentChange) {
        val api = current() ?: return
        val subject = Subject(agent, change)
        if (subject in pending || !subject.isActivity && isMoving(agent)) return
        pending[subject] = Pending(change, last = view?.agent(agent)?.move?.ask)
        refusals.remove(agent)
        scope.launch { send(api, subject, change) }
    }

    private suspend fun send(api: LifeAPI, subject: Subject, change: AgentChange) {
        if (subject in unsure) {
            val held = refresh()
            if (!holds(api)) return
            if (held == null) return fail(subject, SettingsModel.UNKNOWN)
            unsure -= subject
            val agent = held.agent(subject.agent)
            if (agent?.let(change::isIn) == true) {
                pending.remove(subject)
                return
            }
            // The move he asked for before is under way: it is followed, never asked for twice.
            val move = agent?.move?.takeIf { it.phase == RegisteredAgent.Move.Phase.Starting && it.to == (change as? AgentChange.Runtime)?.to }
            if (move != null) {
                pending[subject] = Pending(change, isSent = true, ask = move.ask)
                return
            }
        }
        val answer = try {
            api.changeRegisteredAgent(subject.agent, change)
        } catch (e: LifeError) {
            if (!holds(api)) return
            if (!e.isLost) {
                answered++
                fail(subject, e.reason)
                refresh()
                return
            }
            null
        }
        if (!holds(api)) return
        answered++
        // A move is done only when the agent has moved.
        val isMove = change is AgentChange.Runtime
        pending[subject]?.let {
            pending[subject] = it.copy(isSent = true, isDone = !isMove && answer?.state == AgentChangeAnswer.State.Done, ask = answer?.move.takeIf { isMove })
        }
        refresh()
    }

    /** Reads until Life shows how `agent` stands: a move it recorded, for as long as it lasts; a change it shows nothing of,
     * for `LOOKS` reads. */
    suspend fun watch(agent: String) {
        var looks = 0
        while (isUnsettled(agent)) {
            delay(every)
            refresh()
            val move = view?.agent(agent)?.move?.ask
            val unseen = sent(agent).filter { pending[it]?.let { sent -> !sent.isDone && (sent.ask == null || sent.ask != move) } == true }
            if (unseen.isEmpty()) looks = 0
            else if (++looks >= LOOKS) {
                unsure += unseen
                unseen.forEach { fail(it, "Life hasn’t confirmed this yet.") }
            }
        }
    }

    companion object {
        const val NOT_SERVED = "Life isn’t running your agents."
        private const val LOOKS = 20
    }
}
