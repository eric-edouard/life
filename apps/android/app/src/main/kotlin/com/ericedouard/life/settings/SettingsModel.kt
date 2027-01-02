package com.ericedouard.life.settings

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.connector.changeNotificationSound
import com.ericedouard.life.connector.SyncSettingBridge
import com.ericedouard.life.connector.SyncSettingRefresh
import java.time.Instant
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull

/** "Are you sure?" before a change that needs it, in words: `yes` sends the change, as confirmed. */
class SettingQuestion(
    val title: String, val message: String, val action: String, val isDestructive: Boolean, internal val yes: () -> Unit,
)

/**
 * Settings, for every screen that draws one: what Life holds (`view`), and his changes on their way. A change shows at
 * once (`shown`), goes through `change_setting` after "Are you sure?" when its rules ask, then Life's own read replaces
 * it; a refusal puts the old value back and says why (`refusal`); a change whose answer was lost reads as not known until
 * Life can be asked. Everything belongs to one pairing: a change goes to the Life its row was read from or nowhere, and
 * pairing again drops the rest. The app holds one, so a turned screen loses no change under way. Used from the main thread.
 *
 * `follow` gets each read, for the settings the phone carries out itself.
 */
class SettingsModel(
    private val api: () -> LifeAPI?,
    private val scope: CoroutineScope,
    private val follow: (SettingsView) -> Unit = {},
    private val onReportingPick: (String, Boolean) -> Unit = { _, _ -> },
    private val onReportingAnswer: (String, Boolean) -> Unit = { _, _ -> },
    private val onTranscriptionOff: () -> Unit = {},
    private val beforeRead: () -> Any? = { null },
    private val afterRead: (SettingsView, Any?) -> Unit = { _, _ -> },
) : SyncSettingBridge {
    override fun carryOutAndroidSync(onChange: (Boolean) -> Unit): () -> Unit =
        carryOut(PhoneSettings.ANDROID_SYNC_ON) { onChange(it.isOn) }

    override fun isAndroidSyncBusy(): Boolean = isBusy(PhoneSettings.ANDROID_SYNC_ON)

    override suspend fun refreshAndroidSync(): SyncSettingRefresh {
        val v = refresh() ?: return SyncSettingRefresh.Failed
        return SyncSettingRefresh.Loaded((v.setting(PhoneSettings.ANDROID_SYNC_ON)?.value as? JsonPrimitive)?.booleanOrNull)
    }

    override fun shownAndroidSyncOn(): Boolean? =
        view?.setting(PhoneSettings.ANDROID_SYNC_ON)?.let(::shown)?.isOn

    override suspend fun saveAndroidSyncOn(on: Boolean): Boolean =
        save(PhoneSettings.ANDROID_SYNC_ON, JsonPrimitive(on)) == SettingSave.Saved
    var view by mutableStateOf<SettingsView?>(null)
        private set
    /** Why the last read failed; `view` may then be old. */
    var failure by mutableStateOf<LifeError?>(null)
        private set
    val problem: String? get() = failure?.reason
    var integrations by mutableStateOf<List<Integration>?>(null)
        private set
    /** Why their last read failed; `integrations` may then be old. */
    var integrationsFailure by mutableStateOf<LifeError?>(null)
        private set
    /** Waiting for his yes or no (`answer`). */
    var question by mutableStateOf<SettingQuestion?>(null)
        private set

    /** Each value he picked that Life's read doesn't show yet. */
    private val picked = mutableStateMapOf<String, JsonElement>()
    /** What already stands on this phone (`save`), until Life has it: shown over Life's own. */
    private val standing = mutableStateMapOf<String, JsonElement>()
    /** Each value sent whose answer was lost: whether Life holds it, only its next read tells. */
    private val unknowns = mutableStateMapOf<String, JsonElement>()
    private val refusals = mutableStateMapOf<String, String>()
    /** Refused edits kept visible until explicitly dismissed, fixed by a later save, or cleared on pairing change (B53). */
    private val keptRefusals = mutableStateMapOf<String, String>()
    private val newest = mutableMapOf<String, Int>()
    private val carriedOut = mutableMapOf<String, (JsonElement) -> Unit>()
    private var saves = SettingSaves()

    /** The pairing what is held belongs to. */
    private var pairingId: String? = null
    private var asked = 0
    private var integrationsAsked = 0
    private var integrationsLanded = 0
    /** The read `view` came from: another number, and Life has answered since. */
    var landed by mutableIntStateOf(0)
        private set
    /** The changes Life has answered, and how many of them `view` was read after. */
    private var answered = 0
    private var shownAfter = 0

    private fun current(): LifeAPI? {
        val api = api()
        if (api?.pairingId != pairingId) {
            pairingId = api?.pairingId
            view = null
            failure = null
            integrations = null
            integrationsFailure = null
            question = null
            picked.clear()
            standing.clear()
            unknowns.clear()
            refusals.clear()
            keptRefusals.clear()
            newest.clear()
            saves = SettingSaves()
        }
        return api
    }

    /** Life, for a change about what `asked` shows; null once that pairing ended. */
    internal fun apiOf(asked: SettingsView): LifeAPI? = current()?.takeIf { it.pairingId == asked.readFrom }

    private fun holds(api: LifeAPI) = current()?.pairingId == api.pairingId

    /** What `setting`'s row shows: his pick while it is on its way, else Life's value. Null: not known, a change's answer
     * was lost and Life can't be asked. It is said as such, never as the old value. */
    fun shown(setting: Setting): JsonElement? =
        picked[setting.key] ?: standing[setting.key] ?: setting.value.takeIf { setting.key !in unknowns }

    /** Why his last change of `key` was not kept, until he changes it again or Settings is read afresh. */
    fun refusal(key: String): String? = refusals[key]

    /** Refused edits kept for Connection's list until dismissed or resolved (B53). */
    val refusedEdits: List<Pair<String, String>> get() = keptRefusals.entries.map { it.key to it.value }

    fun dismissRefusal(key: String) {
        keptRefusals.remove(key)
    }

    fun isBusy(key: String): Boolean = saves.isBusy(key)

    /** A change of several settings under one name (the automation level): `send`, once, then what Life holds after it, null
     * when it can't be told. Null altogether once another Life is paired. */
    suspend fun <T> changeTogether(send: suspend (LifeAPI) -> T): Pair<Result<T>, SettingsView?>? {
        val api = current() ?: return null
        val sent = try {
            Result.success(send(api))
        } catch (e: LifeError) {
            Result.failure(e)
        }
        if (!holds(api)) return null
        answered++
        return sent to read(api)
    }

    /** Reads the settings again: when a page opens, and when the app comes forward. What Life holds now, or null when it
     * can't be told: Life didn't answer, or a change went meanwhile and its own read is still to come. */
    suspend fun refresh(): SettingsView? {
        val api = current() ?: return null
        refusals.keys.removeAll { !saves.isBusy(it) && it !in unknowns }
        read(api) ?: return null
        return view.takeIf { shownAfter == answered }
    }

    /** What he connected, for what needs him on Settings' home. */
    suspend fun refreshIntegrations() {
        val api = current() ?: return
        val mine = ++integrationsAsked
        val (read, why) = try {
            api.readIntegrations() to null
        } catch (e: LifeError) {
            null to e
        }
        // One asked later already ended.
        if (!holds(api) || mine < integrationsLanded) return
        integrationsLanded = mine
        // What is held stays, as old as it is.
        if (read != null) integrations = read
        integrationsFailure = why
    }

    private suspend fun read(api: LifeAPI): SettingsView? {
        val mine = ++asked
        val after = answered
        val held = view
        val token = beforeRead()
        val read = try {
            api.readSettings(held).copy(readAt = Instant.now())
        } catch (e: LifeError) {
            if (holds(api) && mine > landed) failure = e
            return null
        }
        if (!holds(api)) return null
        // A read asked before a newer one landed, or before Life answered a change, may be older than what is shown.
        if (mine > landed && after == answered) {
            landed = mine
            shownAfter = after
            view = read
            failure = null
            picked.keys.removeAll { !saves.isBusy(it) }
            // Life has it, however that was learned: from here on Life's own value shows.
            standing.keys.removeAll { read.setting(it)?.value == standing[it] }
            for ((key, sent) in unknowns) {
                val row = read.setting(key)
                if (saves.isBusy(key) || row == null) continue
                if (row.hasKept(sent)) {
                    refusals.remove(key)
                    keptRefusals.remove(key)
                } else {
                    refusals[key] = NOT_KEPT
                    keptRefusals[key] = NOT_KEPT
                }
            }
            unknowns.clear()
            follow(read)
            afterRead(read, token)
        }
        return read
    }

    /** Hands his taps on `key` to the part of the app that carries it out, as pendant sync asks for its permissions first:
     * that part then saves what really stands (`save`). What it gives back ends that, unless another part took over. */
    fun carryOut(key: String, change: (JsonElement) -> Unit): () -> Unit {
        carriedOut[key] = change
        return { carriedOut.remove(key, change) }
    }

    /** His pick of `setting`'s whole value; `JsonNull` resets it to its default. `isConfirmed` when the button he tapped said
     * what it does, so nothing asks again. `acceptsRetention` when his tap also accepts retention for that OpenRouter model. */
    fun change(setting: Setting, to: JsonElement, isConfirmed: Boolean = false, acceptsRetention: String? = null) {
        if (lifeOf(setting) == null) return
        val next = if (to == JsonNull) setting.default else to
        if (acceptsRetention == null && next == shown(setting) && (to != JsonNull || !setting.isChanged)) return
        carriedOut[setting.key]?.let { return it(next) }
        // At once: it shows before anything is sent.
        fun write(confirmed: Boolean) {
            scope.launch(start = CoroutineStart.UNDISPATCHED) { sent(setting, to, confirmed, acceptsRetention) }
        }
        if (isConfirmed) write(true) else asking(setting, to, ::write)
    }

    /** `write` with whether he confirmed: after his yes where the change needs one, never after a no. */
    fun asking(setting: Setting, to: JsonElement, write: (confirmed: Boolean) -> Unit) {
        lifeOf(setting)?.let { confirming(it, setting, { to }, write) }
    }

    /** `change` with its question behind it: shown at once, and what came of it. */
    suspend fun sent(setting: Setting, to: JsonElement, confirmed: Boolean, acceptsRetention: String? = null): SettingSave {
        val api = lifeOf(setting) ?: return SettingSave.Refused(LifeError.NotPaired.reason)
        val key = setting.key
        val mine = picks(key, if (to == JsonNull) setting.default else to)
        val save = saves.pick(key) { send(api, key, mine, to, confirmed, acceptsRetention) }
        // A newer pick is on its way: this one's end says nothing about it.
        if (newest[key] == mine) end(api, key, mine, save)
        return save
    }

    /** "Keep using it" on `setting`'s paused model: accepts it and changes no choice, then reads what Life holds. */
    suspend fun keepUsing(setting: Setting, model: String): SettingSave {
        val api = lifeOf(setting) ?: return SettingSave.Refused(LifeError.NotPaired.reason)
        return saves.pick(setting.key) {
            val failure = try {
                api.keepUsing(model)
                null
            } catch (e: LifeError) {
                e
            }
            if (holds(api)) {
                answered++
                read(api)
            }
            when {
                failure == null -> SettingSave.Saved
                failure.isLost -> SettingSave.Unknown(UNKNOWN)
                else -> SettingSave.Refused(failure.reason)
            }
        }
    }

    /** How often `key` was changed here: another number, and he has changed it since. */
    fun picksOf(key: String): Int = newest[key] ?: 0

    /** What `place` plays from now on: a sound's id, `default`, or null for no choice of its own. `done` gets why it wasn't
     * kept, null once it was, and nothing when a newer pick took its turn. */
    fun changeSound(place: SoundPlace, sound: String?, done: (why: String?) -> Unit) {
        val mark = place.scope
        if (place is SoundPlace.Kind || mark == null) {
            val setting = view?.setting(SettingsMap.NOTIFICATION_SOUNDS)
            if (place !is SoundPlace.Kind || setting == null) return done(SettingSaves.UNREAD)
            return changePart(setting, isConfirmed = true, kept = { done(null) }, lost = done) { it.with(place.kind, sound?.let(::JsonPrimitive)) }
        }
        val saves = saves
        scope.launch {
            val save = saves.pick("sound.${place.outsideRef}") {
                val failure = (changeTogether { it.changeNotificationSound(mark, sound) } ?: return@pick SettingSave.Passed)
                    .first.exceptionOrNull() as LifeError?
                when {
                    failure == null -> SettingSave.Saved
                    failure.isLost -> SettingSave.Unknown(UNKNOWN)
                    else -> SettingSave.Refused(failure.reason)
                }
            }
            when (save) {
                SettingSave.Saved -> done(null)
                is SettingSave.Refused -> done(save.why)
                is SettingSave.Unknown -> done(save.why)
                SettingSave.Passed -> {}
            }
        }
    }

    /** His change of one part of a value that holds several (a source, a word, an account's start): `by` turns what Life
     * holds when it is sent into what it should hold, so two quick ones never undo each other. `isConfirmed` when the
     * button he tapped said what it does, so nothing asks again. `kept` runs once Life took it: what he typed stays in its
     * field until then. `lost` when it didn't, with why, where no row of the setting shows its `refusal`. */
    fun changePart(
        setting: Setting, isConfirmed: Boolean = false, acceptsRetention: String? = null, kept: () -> Unit = {}, lost: (String) -> Unit = {}, by: (JsonElement) -> JsonElement,
    ) {
        val api = lifeOf(setting) ?: return
        val key = setting.key
        fun write(confirmed: Boolean) {
            val mine = picks(key, by(shown(setting) ?: unknowns[key] ?: setting.value))
            val saves = saves
            scope.launch {
                val save = saves.change(
                    key, read = { read(api)?.setting(key)?.takeIf { !it.isUnavailable }?.value }, by = by,
                    send = { send(api, key, mine, it, confirmed, acceptsRetention) },
                )
                end(api, key, mine, save)
                // Paired again meanwhile: how the last computer's change ended is said to nobody.
                if (!holds(api)) return@launch
                when (save) {
                    SettingSave.Saved -> kept()
                    is SettingSave.Refused -> lost(save.why)
                    is SettingSave.Unknown -> lost(save.why)
                    SettingSave.Passed -> {}
                }
            }
        }
        if (isConfirmed) write(true) else confirming(api, setting, by, ::write)
    }

    /** What already stands on this phone, found by it or set by him outside Settings: saved with no question, and shown
     * whether Life has it yet or not. */
    suspend fun save(key: String, value: JsonElement, confirmed: Boolean = false): SettingSave {
        val api = current() ?: return SettingSave.Refused(LifeError.NotPaired.reason)
        standing[key] = value
        val mine = picks(key, value)
        val save = saves.pick(key) { send(api, key, mine, value, confirmed = confirmed) }
        if (newest[key] == mine) end(api, key, mine, save)
        if (save == SettingSave.Saved && holds(api) && standing[key] == value) standing.remove(key)
        return save
    }

    /** One still open is never replaced under his finger: a later one goes unasked, and nothing of it is sent. */
    private fun show(asked: SettingQuestion) {
        if (question == null) question = asked
    }

    /** A question in a page's own words, about what `asked` shows; his yes runs `yes`, under that pairing alone. */
    fun ask(asked: SettingsView, title: String, message: String, action: String, isDestructive: Boolean, yes: (LifeAPI) -> Unit) {
        val api = apiOf(asked) ?: return
        show(SettingQuestion(title, message, action, isDestructive) { if (holds(api)) yes(api) })
    }

    /** His answer to `question`: only a yes sends anything. */
    fun answer(isYes: Boolean) {
        val asked = question ?: return
        question = null
        if (isYes) asked.yes()
    }

    private fun picks(key: String, shown: JsonElement): Int {
        if (key == "transcription" && !shown.isOn) onTranscriptionOff()
        if (key == "reporting.analytics" || key == "reporting.diagnostics") {
            answered++
            onReportingPick(key, shown.isOn)
        }
        picked[key] = shown
        refusals.remove(key)
        return ((newest[key] ?: 0) + 1).also { newest[key] = it }
    }

    private fun end(api: LifeAPI, key: String, mine: Int, save: SettingSave) {
        if (!holds(api)) return
        when (save) {
            is SettingSave.Refused -> {
                refusals[key] = save.why
                keptRefusals[key] = save.why
            }
            is SettingSave.Unknown -> refusals[key] = save.why
            SettingSave.Saved -> keptRefusals.remove(key)
            SettingSave.Passed -> {}
        }
        // Kept, but not read back (out of reach since): his pick stays shown until the next read says.
        val isKnown = save != SettingSave.Saved || shownAfter == answered
        if (newest[key] == mine && isKnown) picked.remove(key)
    }

    /** Outcome of skipping or restoring a setup step, preserving pairing isolation. */
    sealed interface SkipResult {
        data object Skipped : SkipResult
        data object PairingChanged : SkipResult
        data class Failed(val reason: String) : SkipResult
    }

    /** "I don't need this": Life stops offering the step, on every phone. Captures and verifies `expectedPairingId`. */
    suspend fun skipSetupStep(id: String, isSkipped: Boolean, expectedPairingId: String? = null): SkipResult {
        val api = current() ?: return SkipResult.Failed(LifeError.NotPaired.reason)
        if (expectedPairingId != null && api.pairingId != expectedPairingId) return SkipResult.PairingChanged
        return try {
            api.changeSkippedSetupStep(id, isSkipped)
            if (!holds(api)) return SkipResult.PairingChanged
            refresh()
            SkipResult.Skipped
        } catch (e: LifeError) {
            if (!holds(api)) SkipResult.PairingChanged else SkipResult.Failed(e.reason)
        }
    }

    /** Sends one value, then reads what Life holds, whatever came of it. A lost answer is settled by that read. */
    private suspend fun send(
        api: LifeAPI,
        key: String,
        pick: Int,
        value: JsonElement,
        confirmed: Boolean,
        acceptsRetention: String? = null,
    ): SettingSave {
        val failure = try {
            api.changeSetting(key, value, confirmed, acceptsRetention)
            null
        } catch (e: LifeError) {
            e
        }
        val isLost = failure?.isLost == true
        if (!holds(api)) return failure?.let { SettingSave.Refused(it.reason) } ?: SettingSave.Saved
        answered++
        if (pick == newest[key] && (key == "reporting.analytics" || key == "reporting.diagnostics")) {
            onReportingAnswer(key, failure == null && value.isOn)
        }
        // Before the read: whatever lands from here on was asked after it.
        if (isLost) unknowns[key] = value else if (failure == null) unknowns.remove(key)
        val now = read(api)?.setting(key)?.takeIf { !it.isUnavailable }
        return when {
            failure == null -> SettingSave.Saved
            !isLost -> SettingSave.Refused(failure.reason)
            now == null -> SettingSave.Unknown(UNKNOWN)
            now.hasKept(value) -> SettingSave.Saved
            else -> SettingSave.Refused(NOT_KEPT)
        }
    }

    /** The Life `setting` was read from, while it is still the one paired: a row of an earlier pairing changes nothing. */
    private fun lifeOf(setting: Setting): LifeAPI? = current()?.takeIf { it.pairingId == setting.readFrom }

    /** Asks first when the change needs it from anything Life may hold when it lands: what was read, a pick still on its
     * way, a value whose answer was lost. */
    private fun confirming(api: LifeAPI, held: Setting, by: (JsonElement) -> JsonElement, write: (Boolean) -> Unit) {
        val (setting, to) = listOfNotNull(held.value, picked[held.key], unknowns[held.key])
            .map { held.copy(value = it) to by(it) }.firstOrNull { (setting, to) -> setting.needsConfirm(to) }
            ?: return write(false)
        val change = setting.destructiveChange(to)
        val effect = setting.notYet ?: setting.about?.effect ?: setting.label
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
        show(SettingQuestion(title, message, action, isDestructive = change != null) { if (holds(api)) write(true) })
    }

    companion object {
        const val UNKNOWN = "Life didn’t answer, so nobody knows yet if this changed."
        const val NOT_KEPT = "Life didn’t get this change. Try again."
    }
}
