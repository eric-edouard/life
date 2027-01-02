package com.ericedouard.life.settings

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.ericedouard.life.connector.LifeError
import java.util.Locale
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonObjectBuilder
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.add
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray

/** Who he told Life he is, as his directory holds it (`read_settings`' `profile`). */
@Serializable data class Profile(
    val about: String? = null, val called: String? = null, val mayKeep: String? = null,
    val goals: List<Goal> = emptyList(), val languages: List<String> = emptyList(),
) {
    /** `number`: its place, 1 first. It is no name: another goal has it once they move. */
    @Serializable data class Goal(val number: Int, val text: String, val projects: List<String> = emptyList())
}

/** One part of his profile, on a page of its own. */
enum class ProfilePart(val title: String) {
    Called("What Life calls you"), About("Who you are"), Goals("Goals"), MayKeep("What Life may keep"), Languages("Languages");

    /** Its value on About you's row. */
    fun summary(profile: Profile): String = when (this) {
        Called -> profile.called
        About -> profile.about
        MayKeep -> profile.mayKeep
        Goals -> profile.goals.size.takeIf { it > 0 }?.let { if (it == 1) "1 goal" else "$it goals" }
        Languages -> profile.languages.joinToString(transform = ::languageName).ifEmpty { null }
    } ?: Setting.NOT_SET
}

/** "French" for `fr`; the code itself when this phone has no name for it. */
internal fun languageName(code: String): String =
    Locale.forLanguageTag(code).getDisplayName(Locale.ENGLISH).ifEmpty { code }

/** One change of his profile, by his tap or his typed words (`said`): the arguments of `change_directory_entry`, the one
 * writer of his directory. */
object ProfileChange {
    fun called(name: String) = change("me", name) { put("called", name) }
    fun about(text: String) = change("me", text) { put("text", text) }
    fun mayKeep(text: String) = change("may_keep", text) { put("text", text) }
    fun languages(codes: List<String>) = change("person", codes.joinToString()) {
        put("id", "me")
        putJsonArray("languages") { codes.forEach { add(it) } }
    }

    fun addGoal(text: String) = change("goal", text, "add") { put("text", text) }
    fun editGoal(goal: Profile.Goal, text: String) = change("goal", text) { put("number", goal.number); put("text", text); goalsShown(goal) }
    fun removeGoal(goal: Profile.Goal) = change("goal", goal.text, "remove") { put("number", goal.number); goalsShown(goal) }

    /** `goal` one place up (-1) or down (1); null at the end of the list. */
    fun moveGoal(goals: List<Profile.Goal>, goal: Profile.Goal, by: Int): JsonObject? {
        val at = goals.indexOf(goal)
        if (at < 0 || at + by !in goals.indices) return null
        val order = goals.map { it.number }.toMutableList()
        order.add(at + by, order.removeAt(at))
        return change("goal", "${if (by < 0) "Move up" else "Move down"}: ${goal.text}", "reorder") {
            putJsonArray("order") { order.forEach { add(JsonPrimitive(it)) } }
            goalsShown(*goals.sortedBy { it.number }.toTypedArray())
        }
    }

    /** The words he saw at the numbers a change names: Life refuses it if another goal has that number by then. */
    private fun JsonObjectBuilder.goalsShown(vararg goals: Profile.Goal) {
        putJsonArray("goalsShown") { goals.forEach { add(it.text) } }
    }

    private fun change(kind: String, said: String, action: String = "edit", more: JsonObjectBuilder.() -> Unit) = buildJsonObject {
        put("kind", kind)
        put("action", action)
        put("said", said)
        more()
    }
}

/** Sends the changes of his profile, one at a time. In the app's scope: leaving the page doesn't stop one. */
class ProfileChanges(private val model: SettingsModel, private val scope: CoroutineScope) {
    var isBusy by mutableStateOf(false)
        private set
    /** Why the last change was not kept. */
    var refusal by mutableStateOf<String?>(null)
        private set

    /**
     * Sends `change`, made to `shown`, the profile he was looking at. Life is read first: a text is
     * replaced whole, so a change made elsewhere since would be lost. `kept` once Life took it.
     */
    fun send(shown: Profile, change: JsonObject, kept: () -> Unit = {}) {
        val api = model.apiOf(model.view ?: return) ?: return
        if (isBusy) return
        isBusy = true
        refusal = null
        scope.launch {
            val why = try {
                val held = model.refresh()?.profile
                if (held == null) UNREAD
                else if (held != shown) CHANGED
                else {
                    val failure = try {
                        api.changeDirectoryEntry(change)
                        null
                    } catch (e: LifeError) {
                        e
                    }
                    val now = model.refresh()?.profile
                    when {
                        failure == null -> null
                        !failure.isLost -> failure.reason
                        now == null -> SettingsModel.UNKNOWN
                        // Only this change was on its way: his profile reads differently because Life took it.
                        now != shown -> null
                        else -> SettingsModel.NOT_KEPT
                    }
                }
            } finally {
                isBusy = false
            }
            // Its pairing ended meanwhile: nothing of it is said about another Life.
            if (model.view?.readFrom != api.pairingId) return@launch
            refusal = why
            if (why == null) kept()
        }
    }

    /** He opened another page, or paired with another Life. */
    fun forget() {
        refusal = null
    }

    companion object {
        const val UNREAD = "Life couldn’t read this, so nothing changed. Try again."
        const val CHANGED = "This changed somewhere else, so nothing was saved. Check what it says now, then try again."
    }
}
