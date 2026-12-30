package com.ericedouard.life.settings

import com.ericedouard.life.answers.HisClock
import com.ericedouard.life.answers.WireInstant
import java.time.Instant
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable

/** Life's answer to `read_instructions`: how he told Life to behave, in force now by scope, then what he replaced or
 * ended, newest first (the iPhone's `InstructionsView`). */
@Serializable data class InstructionsView(
    val version: String? = null,
    val groups: List<Group>,
    val history: List<Instruction> = emptyList(),
    /** His defaults on everything, drawn as rows of settings. */
    val defaults: List<InstructionDefault> = emptyList(),
    /** Structured preferences (`personality`, `format`, `approvals`), filtered out of generic instructions (#5416). */
    val preferences: List<Preference> = emptyList(),
    /** Learned skills from scoped feedback (`#5462`), decoded with unknown-status tolerance. */
    val skills: List<LearnedSkill> = emptyList(),
) {
    @Serializable data class Group(val lines: List<Instruction> = emptyList())

    /** Editable preference (`personality`, `format`, `approvals`), owned by Preferences rather than generic instruction lists. */
    @Serializable data class Preference(
        val key: String,
        val title: String,
        val scope: String,
        val defaultText: String = "",
        val current: String = "",
        val line: String? = null,
    ) {
        val isCustomized: Boolean get() = line != null

        /** `apply_owner_instruction` for an edited preference; null when blank or unchanged. */
        fun saveRequest(rawText: String): InstructionRequest? {
            val trimmed = rawText.trim()
            if (trimmed.isEmpty() || trimmed == current) return null
            if (trimmed == defaultText) return resetRequest()
            return InstructionRequest(scope = scope, text = trimmed, said = trimmed, replaces = line)
        }

        /** Ends the active override on Life's clock (`until: now`), restoring `defaultText`. */
        fun resetRequest(): InstructionRequest? =
            line?.let { InstructionRequest(scope = scope, text = current, said = current, until = InstructionRequest.NOW, replaces = it) }
    }

    @Serializable enum class LearnedSkillStatus {
        @SerialName("active") Active,
        @SerialName("disabled") Disabled,
        @SerialName("removed") Removed,
        @SerialName("unknown") Unknown,
    }

    @Serializable enum class SkillChangeKind {
        @SerialName("disabled") Disabled,
        @SerialName("edited") Edited,
        @SerialName("enabled") Enabled,
        @SerialName("removed") Removed,
    }

    @Serializable data class SkillChange(
        val id: String,
        val revision: String,
        val kind: SkillChangeKind,
        val text: String? = null,
    )

    @Serializable data class LearnedSkill(
        val id: String,
        val at: String,
        val description: String,
        val text: String,
        val reason: String,
        val refs: List<String> = emptyList(),
        val status: LearnedSkillStatus = LearnedSkillStatus.Unknown,
    ) {
        /** `apply_owner_instruction` payload for toggling, editing, removing, or restoring a learned skill. */
        fun request(kind: SkillChangeKind, newText: String? = null): InstructionRequest? {
            if (status == LearnedSkillStatus.Unknown) return null
            if (status == LearnedSkillStatus.Removed && kind != SkillChangeKind.Enabled) return null
            return InstructionRequest(
                scope = id,
                text = description,
                said = description,
                skillChange = SkillChange(id = id, revision = at, kind = kind, text = newText),
            )
        }
    }

    val inForce: List<Instruction> get() = groups.flatMap { it.lines }

    /** Exact server scopes owned by structured Preferences so they aren't edited twice (#5416). */
    val preferenceScopes: Set<String> get() = preferences.mapTo(mutableSetOf()) { it.scope }

    fun preference(key: String): Preference? = preferences.firstOrNull { it.key == key }

    fun skill(id: String): LearnedSkill? = skills.firstOrNull { it.id == id }

    /** Active instructions excluding `preferenceScopes`. */
    val genericLines: List<Instruction>
        get() = preferenceScopes.let { scopes -> inForce.filter { it.scope !in scopes } }

    /** Earlier instructions excluding `preferenceScopes` (following revision targets across active and historical lines). */
    val genericHistory: List<Instruction>
        get() {
            val scopes = preferenceScopes
            val all = inForce + history
            return history.filter { entry ->
                val targetId = entry.restoreTarget ?: entry.replacedBy
                val resolvedScope = targetId?.let { id -> all.firstOrNull { it.id == id }?.scope } ?: entry.scope
                resolvedScope !in scopes
            }
        }

    /** Instructions for one matter or person: `own` directly, then `broader` still deciding that reach it. */
    fun handling(own: Set<String>, reaching: Set<String>): Pair<List<Instruction>, List<Instruction>> {
        val active = inForce.filter { it.replacedBy == null }
        return active.filter { it.about in own || it.scope in own } to
            active.filter { (it.about in reaching || it.scope in reaching) && it.deciding != false }
    }

    fun line(id: String): Instruction? = inForce.firstOrNull { it.id == id }

    /** The line currently in force in `id`'s place: itself, else the latest that replaced it; null once ended or deleted. */
    fun inForce(forId: String): Instruction? {
        val lines = inForce
        val latest = history.firstOrNull { it.id == forId }?.restoreTarget
        return lines.firstOrNull { it.id == forId } ?: latest?.let { target -> lines.firstOrNull { it.id == target } }
    }
}

@Serializable data class Instruction(
    val id: String,
    /** Where it holds, in his words. */
    val scope: String,
    /** What its code effect holds on (`all`, `person:<id>`); null for his words alone. */
    val about: String? = null,
    val name: String? = null,
    val label: String,
    val effect: String? = null,
    val text: String,
    /** How Life understood it, when recorded. */
    val understood: String? = null,
    /** His words that gave it or last changed it ("remove that part"): never the instruction itself, which is `text`. */
    val said: String = "",
    val at: WireInstant,
    val until: WireInstant? = null,
    val deciding: Boolean? = null,
    /** The version a restore replaces; null when restoring isn't safe. */
    val restoreTarget: String? = null,
    val replacedBy: String? = null,
) {
    /** His words where they are not the instruction as it stands. */
    val saidOtherwise: String? get() = said.takeIf { it.isNotEmpty() && it != text }

    /** Whether it changes when Life notifies him, rather than how it works. */
    val isException: Boolean get() = effect in EXCEPTIONS

    /** Whether it applies now or ended, where, and until when: only what Life knows. */
    fun status(now: Instant, clock: HisClock): String? {
        val isOver = until != null && until <= now
        return listOfNotNull(
            when {
                isOver -> "Ended ${clock.day(until!!)}"
                effect != null && deciding == true -> "Applies now"
                else -> null
            },
            name?.takeIf { about != null && about != "all" }?.let { "About $it" },
            until?.takeIf { !isOver }?.let { "Until ${clock.moment(it)}" },
        ).joinToString(". ").ifEmpty { null }
    }

    /** His new words for it. Null for one with an effect or an end: both were read from the old words, so only Life can say what
     * the new ones mean. */
    fun rewritten(words: String): InstructionRequest? =
        if (effect != null || until != null) null else InstructionRequest(scope = scope, text = words, said = words, replaces = id)

    /** As it was, put back; null when that isn't safe. */
    fun restoration(now: Instant): InstructionRequest? = restoreTarget?.let {
        InstructionRequest(
            scope = scope, about = about.takeIf { effect != null && effect != "none" }, text = text, said = text, effect = effect,
            until = until?.takeIf { end -> end > now }?.toString(), replaces = it, restore = id,
        )
    }
}

/** The effects that change when Life notifies him. */
private val EXCEPTIONS = setOf("alert", "batch", "interrupt", "later", "quiet")

/** One of his defaults on everything (`loudness`): Life's words, its choices (one with no effect: no line) and his pick. */
@Serializable data class InstructionDefault(
    val family: String,
    val section: String,
    val label: String,
    val caption: String? = null,
    val info: Setting.Info,
    val choices: List<Choice>,
    /** His pick now; null: the default. */
    val effect: String? = null,
    /** The line that holds his pick. */
    val line: String? = null,
) {
    @Serializable data class Choice(val effect: String? = null, val label: String)

    val key: String get() = "instruction.$family"
    val now: String? get() = choices.firstOrNull { it.effect == effect }?.label

    /** His pick, as an instruction on everything: an effect replaces the line, the default ends it on Life's clock. Null
     * when there is nothing to end. */
    fun pick(choice: Choice): InstructionRequest? = when {
        choice.effect != null ->
            InstructionRequest("all", choice.label, choice.label, "all", choice.effect, InstructionRequest.NEVER, line)
        line != null && effect != null -> InstructionRequest("all", choice.label, choice.label, "all", effect, InstructionRequest.NOW, line)
        else -> null
    }
}

/** What his tap asks of `apply_owner_instruction`. */
@Serializable data class InstructionRequest(
    val scope: String,
    val text: String,
    /** His words, as he typed them, or the line's own. */
    val said: String,
    val about: String? = null,
    val effect: String? = null,
    /** An instant, or `NOW` and `NEVER`, on Life's clock. */
    val until: String? = null,
    val replaces: String? = null,
    val restore: String? = null,
    val skillChange: InstructionsView.SkillChange? = null,
) {
    companion object {
        const val NOW = "now"
        const val NEVER = "never"
    }
}
