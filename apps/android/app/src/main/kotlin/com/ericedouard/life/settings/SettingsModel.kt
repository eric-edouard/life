package com.ericedouard.life.settings

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.connector.changeSetting
import com.ericedouard.life.connector.readIntegrations
import com.ericedouard.life.connector.readSettings
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull

/** "Are you sure?" before a change that needs it, in words: `yes` sends the change, as confirmed. */
class SettingQuestion(
    val title: String, val message: String, val action: String, val isDestructive: Boolean, internal val yes: () -> Unit,
)

/**
 * Settings, for every screen that draws one: what Life holds (`view`), and his changes on their way. A change shows at
 * once (`shown`), goes through `change_setting` after "Are you sure?" when its rules ask, then Life's own read replaces
 * it; a refusal puts the old value back and says why (`refusal`). Everything belongs to one pairing: a change goes to the
 * Life its row was read from or nowhere, and pairing again drops the rest. Used from the main thread.
 *
 * `follow` gets each read, for the settings the phone carries out itself.
 */
class SettingsModel(
    private val api: () -> LifeAPI?, private val scope: CoroutineScope, private val follow: (SettingsView) -> Unit = {},
) {
    var view by mutableStateOf<SettingsView?>(null)
        private set
    /** Why the last read failed; `view` may then be old. */
    var problem by mutableStateOf<String?>(null)
        private set
    var integrations by mutableStateOf<List<Integration>?>(null)
        private set
    /** Waiting for his yes or no (`answer`). */
    var question by mutableStateOf<SettingQuestion?>(null)
        private set

    /** Each value he picked that Life's read doesn't show yet. */
    private val picked = mutableStateMapOf<String, JsonElement>()
    private val refusals = mutableStateMapOf<String, String>()
    private val newest = mutableMapOf<String, Int>()
    private val carriedOut = mutableMapOf<String, (JsonElement) -> Unit>()
    private var saves = SettingSaves()

    /** The pairing what is held belongs to. */
    private var pairingId: String? = null
    private var asked = 0
    private var landed = 0
    /** The changes Life has answered, and how many of them `view` was read after. */
    private var answered = 0
    private var shownAfter = 0

    private fun current(): LifeAPI? {
        val api = api()
        if (api?.pairingId != pairingId) {
            pairingId = api?.pairingId
            view = null
            problem = null
            integrations = null
            question = null
            picked.clear()
            refusals.clear()
            newest.clear()
            saves = SettingSaves()
        }
        return api
    }

    private fun holds(api: LifeAPI) = current()?.pairingId == api.pairingId

    /** What `setting`'s row shows: his pick while it is on its way, else Life's value. */
    fun shown(setting: Setting): JsonElement = picked[setting.key] ?: setting.value

    /** Why his last change of `key` was not kept, until he changes it again or Settings is read afresh. */
    fun refusal(key: String): String? = refusals[key]

    fun isBusy(key: String): Boolean = saves.isBusy(key)

    /** Reads the settings again: when a page opens, and when the app comes forward. What Life holds now, or null when it
     * can't be told: Life didn't answer, or a change went meanwhile and its own read is still to come. */
    suspend fun refresh(): SettingsView? {
        val api = current() ?: return null
        refusals.keys.removeAll { !saves.isBusy(it) }
        read(api) ?: return null
        return view.takeIf { shownAfter == answered }
    }

    /** What he connected, for the one problem on Settings' home. */
    suspend fun refreshIntegrations() {
        val api = current() ?: return
        try {
            val read = api.readIntegrations()
            if (holds(api)) integrations = read
        } catch (_: LifeError) {
            // What is held stays; the home says "All good" only once this was read.
        }
    }

    private suspend fun read(api: LifeAPI): SettingsView? {
        val mine = ++asked
        val after = answered
        val held = view
        val read = try {
            api.readSettings(held)
        } catch (e: LifeError) {
            if (holds(api)) problem = e.reason
            return null
        }
        if (!holds(api)) return null
        // A read asked before a newer one landed, or before Life answered a change, may be older than what is shown.
        if (mine > landed && after == answered) {
            landed = mine
            shownAfter = after
            view = read
            problem = null
            picked.keys.removeAll { !saves.isBusy(it) }
            follow(read)
        }
        return read
    }

    /** Hands his taps on `key` to the part of the app that carries it out, as pendant sync asks for its permissions first:
     * that part then saves what really stands (`save`). */
    fun carryOut(key: String, change: (JsonElement) -> Unit) {
        carriedOut[key] = change
    }

    /** His pick of `setting`'s whole value; `JsonNull` resets it to its default. */
    fun change(setting: Setting, to: JsonElement) {
        val api = current() ?: return
        val next = if (to == JsonNull) setting.default else to
        if (next == shown(setting) && (to != JsonNull || !setting.isChanged)) return
        carriedOut[setting.key]?.let { return it(next) }
        confirming(setting, to) { confirmed ->
            val mine = picks(setting.key, next)
            val saves = saves
            scope.launch {
                val save = saves.pick(setting.key) { send(api, setting.key, to, confirmed) }
                // A newer pick is on its way: this one's end says nothing about it.
                if (newest[setting.key] == mine) end(api, setting.key, mine, save)
            }
        }
    }

    /** His change of one part of a value that holds several (a source, a word, an account's start): `by` turns what Life
     * holds when it is sent into what it should hold, so two quick ones never undo each other. `kept` runs once Life took
     * it: what he typed stays in its field until then. */
    fun changePart(setting: Setting, kept: () -> Unit = {}, by: (JsonElement) -> JsonElement) {
        val api = current() ?: return
        confirming(setting, by(setting.value)) { confirmed ->
            val key = setting.key
            val mine = picks(key, by(shown(setting)))
            val saves = saves
            scope.launch {
                val save = saves.change(
                    key, read = { read(api)?.setting(key)?.takeIf { !it.isUnavailable }?.value }, by = by,
                    send = { send(api, key, it, confirmed) },
                )
                end(api, key, mine, save)
                if (save == SettingSave.Saved) kept()
            }
        }
    }

    /** What the phone itself found, or he set outside Settings: saved with no question. */
    suspend fun save(key: String, value: JsonElement): SettingSave {
        val api = current() ?: return SettingSave.Refused(LifeError.NotPaired.reason)
        refusals.remove(key)
        val save = saves.pick(key) { send(api, key, value, confirmed = false) }
        if (save is SettingSave.Refused && holds(api)) refusals[key] = save.why
        return save
    }

    /** His answer to `question`: only a yes sends anything. */
    fun answer(isYes: Boolean) {
        val asked = question ?: return
        question = null
        if (isYes) asked.yes()
    }

    private fun picks(key: String, shown: JsonElement): Int {
        picked[key] = shown
        refusals.remove(key)
        return ((newest[key] ?: 0) + 1).also { newest[key] = it }
    }

    private fun end(api: LifeAPI, key: String, mine: Int, save: SettingSave) {
        if (!holds(api)) return
        if (save is SettingSave.Refused) refusals[key] = save.why
        // Kept, but not read back (out of reach since): his pick stays shown until the next read says.
        val isKnown = save !is SettingSave.Saved || shownAfter == answered
        if (newest[key] == mine && isKnown) picked.remove(key)
    }

    /** Sends one value, then reads what Life holds, whatever came of it. Life's reason, null when it was kept. */
    private suspend fun send(api: LifeAPI, key: String, value: JsonElement, confirmed: Boolean): String? {
        val refusal = try {
            api.changeSetting(key, value, confirmed)
            null
        } catch (e: LifeError) {
            e.reason
        }
        if (holds(api)) {
            answered++
            read(api)
        }
        return refusal
    }

    private fun confirming(setting: Setting, to: JsonElement, write: (Boolean) -> Unit) {
        if (!setting.needsConfirm(to)) return write(false)
        val change = setting.destructiveChange(to)
        val effect = setting.info?.effect ?: setting.label
        val shown = setting.words(if (to == JsonNull) setting.default else to) ?: Setting.NOT_SET
        val (title, message, action) = when (change) {
            Setting.Destructive.Reset -> Triple(
                "Reset ${setting.label}?", "Clears your current value and puts back the default (${setting.defaultWords}).",
                "Reset",
            )
            is Setting.Destructive.Remove ->
                Triple("Remove ${change.what}?", "Removes this item from ${setting.label}.", "Remove")
            Setting.Destructive.RemoveCap -> Triple(
                "Remove spending cap?", "Life will no longer pause model calls at a monthly limit.", "Remove cap",
            )
            Setting.Destructive.TurnOff -> Triple("Turn off ${setting.label}?", effect, "Turn off")
            null -> Triple("Are you sure?", effect, shown)
        }
        question = SettingQuestion(title, message, action, isDestructive = change != null) { write(true) }
    }
}
