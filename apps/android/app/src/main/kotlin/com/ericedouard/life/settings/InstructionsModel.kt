package com.ericedouard.life.settings

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch

/** What his tap does to his instructions. */
sealed interface InstructionChange {
    data class Apply(val request: InstructionRequest) : InstructionChange
    data class Remove(val id: String, val said: String) : InstructionChange
}

/**
 * His instructions, read and changed for every page that shows them. One change at a time, sent once, then read again. A
 * change whose answer was lost is settled by what Life holds, and is never sent again before that was read. All of it
 * belongs to one pairing. Used from the main thread.
 */
class InstructionsModel(private val api: () -> LifeAPI?, private val scope: CoroutineScope) {
    var view by mutableStateOf<InstructionsView?>(null)
        private set
    /** Why the last read failed; `view` may then be old. */
    var problem by mutableStateOf<String?>(null)
        private set
    /** What a change is under way on: a line's id or a default's key. */
    var busy by mutableStateOf<String?>(null)
        private set
    private val refusals = mutableStateMapOf<String, String>()

    /** A change whose answer was lost, with the lines Life held before it. */
    private class Sent(val change: InstructionChange, val before: Set<String>) {
        fun isIn(view: InstructionsView): Boolean = when (change) {
            is InstructionChange.Remove -> view.line(change.id) == null
            is InstructionChange.Apply -> change.request.let { request ->
                val sc = request.skillChange
                when {
                    sc != null -> view.skill(sc.id)?.let { skill ->
                        when (sc.kind) {
                            InstructionsView.SkillChangeKind.Enabled -> skill.status == InstructionsView.LearnedSkillStatus.Active
                            InstructionsView.SkillChangeKind.Disabled -> skill.status == InstructionsView.LearnedSkillStatus.Disabled
                            InstructionsView.SkillChangeKind.Removed -> skill.status == InstructionsView.LearnedSkillStatus.Removed
                            InstructionsView.SkillChangeKind.Edited -> sc.text == null || skill.text == sc.text
                        }
                    } == true
                    request.until == InstructionRequest.NOW -> view.line(request.replaces.orEmpty()) == null
                    else -> view.inForce.any { it.id !in before && (it.said == request.said || it.text == request.text) }
                }
            }
        }
    }

    private val unsure = mutableMapOf<String, Sent>()
    private var pairingId: String? = null
    private var asked = 0
    private var landed = 0
    /** The changes Life has answered: a read asked before one may be older than what it did. */
    private var answered = 0

    private fun current(): LifeAPI? {
        val api = api()
        if (api?.pairingId != pairingId) {
            pairingId = api?.pairingId
            view = null
            problem = null
            busy = null
            refusals.clear()
            unsure.clear()
        }
        return api
    }

    private fun holds(api: LifeAPI) = current()?.pairingId == api.pairingId

    /** Why his last change of `subject` was not kept, until he changes it again. */
    fun refusal(subject: String): String? = refusals[subject]

    /** What Life holds now, or null when it can't be told. */
    suspend fun refresh(): InstructionsView? {
        val api = current() ?: return null
        val mine = ++asked
        val after = answered
        val read = try {
            api.readInstructions(view)
        } catch (e: LifeError) {
            if (holds(api)) problem = e.reason
            return null
        }
        if (!holds(api) || after != answered) return null
        // One asked later landed first.
        if (mine < landed) return view
        landed = mine
        view = read
        problem = null
        return read
    }

    /** His tap on "Try again": leaving the page doesn't stop it. */
    fun readAgain() {
        scope.launch { refresh() }
    }

    /** `ended` with why it was not kept, or null; never once another Life is paired. */
    fun change(subject: String, change: InstructionChange, ended: (why: String?) -> Unit = {}) {
        val api = current() ?: return
        if (busy != null) return
        busy = subject
        refusals.remove(subject)
        scope.launch {
            val why = perform(api, subject, change)
            if (!holds(api)) return@launch
            busy = null
            if (why != null) refusals[subject] = why
            ended(why)
        }
    }

    private suspend fun perform(api: LifeAPI, subject: String, change: InstructionChange): String? {
        unsure[subject]?.let { sent ->
            val held = refresh() ?: return SettingsModel.UNKNOWN
            unsure.remove(subject)
            if (sent.change == change && sent.isIn(held)) return null
        }
        val sent = Sent(change, view?.run { inForce + history }.orEmpty().map { it.id }.toSet())
        val failure = try {
            when (change) {
                is InstructionChange.Apply -> api.applyOwnerInstruction(change.request)
                is InstructionChange.Remove -> api.deleteInstruction(change.id, change.said)
            }
            null
        } catch (e: LifeError) {
            e
        }
        if (!holds(api)) return null
        answered++
        val now = refresh()
        if (failure == null) return null
        if (!failure.isLost) return failure.reason
        if (now != null && sent.isIn(now)) return null
        // Not there yet, or not known: it may still land, so Life is asked again before anything more is sent.
        unsure[subject] = sent
        return if (now == null) SettingsModel.UNKNOWN else SettingsModel.NOT_KEPT
    }
}
