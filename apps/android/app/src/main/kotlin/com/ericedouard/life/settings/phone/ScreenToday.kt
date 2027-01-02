package com.ericedouard.life.settings.phone

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.ericedouard.life.answers.wireJson
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.connector.failingAsLifeError
import com.ericedouard.life.settings.ComputerSystem
import com.ericedouard.life.settings.MacStep
import com.ericedouard.life.settings.Setting
import com.ericedouard.life.settings.SettingsMap
import com.ericedouard.life.settings.SettingsModel
import com.ericedouard.life.settings.SettingsView
import com.ericedouard.life.settings.isOn
import com.ericedouard.life.settings.items
import com.ericedouard.life.settings.text
import java.time.Duration
import java.time.Instant
import java.time.ZoneId
import java.time.temporal.ChronoUnit
import java.util.Locale
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.add
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray

/** What Life read off his computer's screen today (`read_screen_words_today`, the iPhone's `ScreenToday`): when, in which app
 * and the window's title. Never a word it read. */
@Serializable
data class ScreenToday(
    val apps: List<App>,
    val count: Int,
    /** When his day began. */
    val from: String,
    /** Newest first. */
    val marks: List<Mark>,
) {
    /** A window he used, at the last time Life read it. */
    @Serializable
    data class Mark(val app: String, val appName: String, val at: String, val title: String) {
        val time: Instant get() = Instant.parse(at)
    }

    /** An app Life read today, or one he excluded (`excludedAs`: the entry of his list that leaves it out). */
    @Serializable
    data class App(val app: String, val name: String, val excludedAs: String? = null) {
        val isExcluded get() = excludedAs != null
    }

    /** How far back he forgets. */
    enum class Span(val words: String, val nothingWords: String, private val length: Duration?) {
        Quarter("Last 15 min", "Life read nothing in the last 15 minutes.", Duration.ofMinutes(15)),
        Hour("Last hour", "Life read nothing in the last hour.", Duration.ofHours(1)),
        Today("Today", "Life read nothing today.", null);

        /** Where it starts: never before today, whose windows are the only ones he is shown. */
        internal fun start(day: Instant, now: Instant): Instant = length?.let { maxOf(day, now - it) } ?: day
    }

    fun start(span: Span, now: Instant): Instant = span.start(Instant.parse(from), now)
    fun marks(since: Instant): List<Mark> = marks.filter { it.time >= since }

    /** The stretch of his day the strip draws: from a little before the first window, and never less than an hour. */
    fun strip(now: Instant): Strip {
        val first = marks.minOfOrNull { it.time } ?: now
        val start = maxOf(Instant.parse(from), minOf(first - Duration.ofMinutes(15), now - Duration.ofHours(1)))
        return Strip(minOf(start, now - Duration.ofMinutes(1)), now)
    }

    /** Where each instant stands on the strip, from 0 at its start to 1 now. */
    data class Strip(val start: Instant, val now: Instant) {
        fun place(at: Instant): Float =
            (Duration.between(start, at).toMillis().toFloat() / Duration.between(start, now).toMillis()).coerceIn(0f, 1f)

        /** The whole hours written under it: three at most, and none under "Now". */
        fun hours(zone: ZoneId): List<Instant> {
            val first = start.atZone(zone).truncatedTo(ChronoUnit.HOURS).plusHours(1)
            val shown = generateSequence(first) { it.plusHours(1) }.map { it.toInstant() }.takeWhile { it < now }
                .filter { place(it) > 0.04f && place(it) < 0.86f }.toList()
            val step = maxOf(1, (shown.size + 2) / 3)
            return shown.filterIndexed { index, _ -> index % step == 0 }
        }
    }

    companion object {
        fun parse(text: String): ScreenToday = wireJson.decodeFromString(text)
        fun windows(count: Int): String = if (count == 1) "1 window" else "${String.format(Locale.US, "%,d", count)} windows"
    }
}

suspend fun LifeAPI.readScreenWordsToday(): ScreenToday {
    val text = call("read_screen_words_today", buildJsonObject {})
    return failingAsLifeError { ScreenToday.parse(text) }
}

/** His Forget of what his computer's screen showed between two instants (`delete_from_memory`): Life says first what would go,
 * then does it. Nothing left there is done, not a failure: an answer that got lost had forgotten it. */
suspend fun LifeAPI.forgetScreen(from: Instant, to: Instant, said: String) {
    val deletion = buildJsonObject {
        putJsonArray("refs") { add("screen-words:$from/$to") }
        put("said", said)
    }
    try {
        // A whole day of screen takes longer than one line.
        val preview = call("delete_from_memory", deletion, silenceSeconds = 60)
        val confirm = failingAsLifeError { requireNotNull(LifeAPI.json.parseToJsonElement(preview).jsonObject["confirm"]?.text) { "no preview" } }
        call("delete_from_memory", JsonObject(deletion + ("confirm" to JsonPrimitive(confirm))), isChange = true, silenceSeconds = 60)
        onMemoryDeleted()
    } catch (e: LifeError) {
        if ("no screen words" !in e.reason) throw e
    }
}

/** Remember the screen as one line: what it read today, or the one thing it needs (the iPhone's `RememberedScreen`). */
data class RememberedScreen(
    val isOn: Boolean,
    /** On, and reading nothing until macOS allows the screen, or Windows can read its text. */
    val needsHim: Boolean,
    /** That is open at the computer now. */
    val isWaiting: Boolean,
    /** Windows read today; null before any read. */
    private val windows: Int?,
    private val system: ComputerSystem = ComputerSystem.Unknown,
) {
    /** What its button does about what it needs. */
    val fix: String get() = if (system == ComputerSystem.Windows) "Add" else "Allow"

    val line: String?
        get() = when {
            !isOn -> "Find anything you saw on it"
            isWaiting -> "Waiting for your computer"
            needsHim -> if (system == ComputerSystem.Windows) "Needs text reading" else "Needs Screen Recording"
            else -> windows?.let { if (it == 0) "Nothing yet today" else "${ScreenToday.windows(it)} today" }
        }

    companion object {
        fun of(
            view: SettingsView, windows: Int?, system: ComputerSystem = ComputerSystem.Unknown, shown: (Setting) -> JsonElement?,
        ): RememberedScreen {
            val isOn = view.setting(SettingsMap.REMEMBERS_SCREEN)?.let(shown)?.isOn == true
            val step = view.macStep("computer_screen")
            return RememberedScreen(isOn, isOn && step?.needsHim == true, isOn && step?.status == MacStep.Status.Waiting, windows, system)
        }
    }
}

/**
 * Today on his computer's screen: what Life read, the time he chooses to forget, and the apps he excludes (the iPhone's
 * `ScreenTodayStore`). It belongs to one pairing. In the app's scope: leaving the page never leaves a change half done.
 */
class ScreenTodayModel(
    private val api: () -> LifeAPI?, private val settings: SettingsModel, private val scope: CoroutineScope,
    private val now: () -> Instant = Instant::now,
) {
    /** `Unsure`: nothing said whether they are gone, and asking again is safe. */
    enum class Forgetting { Idle, Running, Unsure, Done }

    var today by mutableStateOf<ScreenToday?>(null)
        private set
    /** His computer didn't answer the last read. */
    var isAway by mutableStateOf(false)
        private set
    /** When it was read: where the strip ends. */
    var time: Instant by mutableStateOf(now())
        private set
    var span by mutableStateOf<ScreenToday.Span?>(null)
        private set
    /** Where what he forgets starts: fixed at his choice, so nothing slips out of it while he reads the list. */
    var start by mutableStateOf<Instant?>(null)
        private set
    var forgetting by mutableStateOf(Forgetting.Idle)
        private set
    /** The app being saved, by its id, and why the last one couldn't be. */
    var saving by mutableStateOf<String?>(null)
        private set
    var problem by mutableStateOf<String?>(null)
        private set
    private var pairingId: String? = null

    private fun current(): LifeAPI? {
        val api = api()
        if (api?.pairingId != pairingId) {
            pairingId = api?.pairingId
            today = null
            isAway = false
            leave()
            forgetting = Forgetting.Idle
            saving = null
        }
        return api
    }

    /** What would go, newest first. */
    val chosen: List<ScreenToday.Mark> get() = start?.let { today?.marks(it) }.orEmpty()

    suspend fun read() {
        val api = current() ?: return
        val fresh = try {
            api.readScreenWordsToday()
        } catch (_: LifeError) {
            null
        }
        if (current()?.pairingId != api.pairingId) return
        isAway = fresh == null
        // What he is about to forget stays as he sees it until Life has said how it went.
        if (fresh != null && forgetting != Forgetting.Running) {
            today = fresh
            time = now()
        }
    }

    /** A time, or the same one again to put the marks back. */
    fun choose(picked: ScreenToday.Span) {
        val today = today ?: return
        if (forgetting == Forgetting.Running) return
        val isSame = span == picked && forgetting != Forgetting.Done
        forgetting = Forgetting.Idle
        span = picked.takeIf { !isSame }
        start = if (isSame) null else today.start(picked, now())
    }

    /** The page closed: the next visit starts with nothing chosen. */
    fun leave() {
        if (forgetting == Forgetting.Running) return
        forgetting = Forgetting.Idle
        span = null
        start = null
        problem = null
    }

    fun forget() {
        val from = start ?: return
        val api = current() ?: return
        if (forgetting == Forgetting.Running || chosen.isEmpty()) return
        forgetting = Forgetting.Running
        scope.launch {
            val isGone = try {
                // Life refuses a time still to come, and a phone's clock can be a little ahead of the computer's.
                api.forgetScreen(from, maxOf(from.plusSeconds(1), now().minusSeconds(2)), "Forget recent screen")
                true
            } catch (_: LifeError) {
                false
            }
            if (current()?.pairingId != api.pairingId) return@launch
            forgetting = if (isGone) Forgetting.Done else Forgetting.Unsure
            if (!isGone) return@launch
            today = today?.let { held ->
                val left = held.marks.filter { it.time < from }
                held.copy(marks = left, count = left.size)
            }
            read()
        }
    }

    /** Excludes an app Life reads, or reads an excluded one again. */
    fun toggle(app: ScreenToday.App) {
        val setting = settings.view?.setting(SettingsMap.EXCLUDED_APPS)
        // Another Life was paired since this row was read: nothing goes.
        if (saving != null || setting == null || current()?.pairingId != setting.readFrom) return
        val name = JsonPrimitive(app.excludedAs ?: app.name)
        saving = app.app
        problem = null
        fun end(why: String?) {
            scope.launch {
                read()
                saving = null
                problem = why
            }
        }
        settings.changePart(setting, isConfirmed = true, kept = { end(null) }, lost = ::end) { held ->
            JsonArray(held.items.filter { it != name } + if (app.isExcluded) emptyList() else listOf(name))
        }
    }
}
