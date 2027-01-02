package com.ericedouard.life.pictures

import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.net.Uri
import android.os.Build
import android.os.SystemClock
import androidx.core.net.toUri
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.By
import androidx.test.uiautomator.BySelector
import androidx.test.uiautomator.StaleObjectException
import androidx.test.uiautomator.UiDevice
import androidx.test.uiautomator.UiObject2
import androidx.test.uiautomator.Until
import com.ericedouard.life.MainActivity
import com.ericedouard.life.Store
import com.ericedouard.life.onboarding.SetupRecord
import com.ericedouard.life.onboarding.SetupWalkCursor
import com.ericedouard.life.pairing.Half
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.After
import org.junit.Before
import java.io.File

/** How the phone is set for a picture, and the end of its file's name. */
enum class Look(
    val suffix: String,
    val words: String,
    val isDark: Boolean = false,
    val textScale: String = "1.0",
    val size: String? = null,
    val reducedMotion: Boolean = false,
) {
    Light("", "light"),
    Dark("-dark", "dark", isDark = true),
    LargeText("-large-text", "light, 200% text", textScale = "2.0"),
    ReducedMotion("-reduced-motion", "light, reduced motion", reducedMotion = true),
    /** An unfolded phone's inner screen. */
    Wide("-wide", "light, wide window", size = "2076x2152"),
}

/** Takes full-screen pictures of the real app against a made-up Life, for a person to look at. Nothing compares them. */
abstract class Pictures {
    init {
        // It pairs the app with a made-up Life and changes the phone's settings.
        check(Build.HARDWARE == "ranchu") { "Pictures are taken on an emulator only, never on someone's phone." }
    }

    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val device = UiDevice.getInstance(instrumentation)
    private val context = instrumentation.targetContext
    private val folder = File(InstrumentationRegistry.getArguments().getString("additionalTestOutputDir") ?: error("Run it with Gradle"))

    /**
     * One picture per look: the app opened (by `link`, by words `shared` or `files` from another app, else from its icon), paired with `life` (null: not paired), after
     * `walk` got to the place. `shows` says in plain words what to look at.
     */
    fun picture(
        name: String, screen: String, shows: String, vararg looks: Look = arrayOf(Look.Light),
        life: () -> MadeUpLife? = { MadeUpLife() }, link: String? = null, shared: String? = null,
        cursor: SetupWalkCursor = SetupWalkCursor(),
        files: (Context) -> List<Uri> = { emptyList() }, walk: Walk.() -> Unit,
    ) {
        val missed = looks.mapNotNull { look ->
            val store = Store.of(context)
            // Keep each picture isolated from earlier setup tests; setup tests override record inside `life()` and cursor via `cursor`.
            store.setup.record = READY_SETUP
            life().use { paired ->
                set(look)
                val pairing = store.pairing
                // What the last picture shared and nobody took.
                File(context.filesDir, "shares").deleteRecursively()
                if (paired == null) pairing.forget(Half.Life) else pairing.save(paired.credentials)
                pairing.pairing = paired?.voicePairing
                // Write cursor AFTER pairing.save(), which clears OF_PAIRING keys including setupWalk.cursor.
                store.setup.cursor = cursor
                // Waits for this screen: a tap never lands on the last picture's.
                instrumentation.startActivitySync(
                    Intent(context, MainActivity::class.java).setData(link?.toUri())
                        .apply { shared?.let { setAction(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, it) } }
                        .apply {
                            val uris = files(context)
                            if (uris.isNotEmpty()) setAction(Intent.ACTION_SEND_MULTIPLE).setType("*/*").putParcelableArrayListExtra(Intent.EXTRA_STREAM, ArrayList(uris))
                        }
                        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TASK),
                )
                val miss = runCatching { Walk(device, paired).walk() }.exceptionOrNull()
                SystemClock.sleep(SETTLE_MILLIS)
                keep("$name${look.suffix}", screen, if (miss == null) shows else "NOT REACHED (${miss.message}). Meant to show: $shows", look)
                miss
            }
        }
        missed.firstOrNull()?.let { throw it }
    }

    /** At `place` in Settings, as a link to it opens it; empty is Settings' home. */
    fun at(name: String, screen: String, shows: String, place: String, vararg looks: Look = arrayOf(Look.Light), life: () -> MadeUpLife? = { MadeUpLife() }, walk: Walk.() -> Unit) =
        picture(name, screen, shows, *looks, life = life, link = "life://open?screen=settings" + if (place.isEmpty()) "" else "/$place", walk = walk)

    private fun keep(name: String, screen: String, shows: String, look: Look) {
        val shot = instrumentation.uiAutomation.takeScreenshot()
        File(folder, "$name.png").outputStream().use { shot.compress(Bitmap.CompressFormat.PNG, 100, it) }
        val line = buildJsonObject {
            put("file", "$name.png")
            put("screen", screen)
            put("shows", shows)
            put("look", look.words)
        }
        File(folder, "pictures.jsonl").appendText("$line\n")
    }

    /** The same minute in every picture. The emulator's image lets the shell set its clock. */
    @Before fun sameMinute() {
        val (year, month, day, hour, minute) = MadeUpDay.NOW.split('-', 'T', ':')
        for (command in listOf(
            "settings put global auto_time 0", "su 0 date $month$day$hour$minute$year.00", "settings put global hide_error_dialogs 1",
            "settings put global sysui_demo_allowed 1",
            "settings put system notification_cooldown_enabled 0",
        )) device.executeShellCommand(command)
        // `hide_error_dialogs` leaves up one shown before it, such as the emulator's "System UI isn't responding".
        device.findObject(By.pkg("android").text("Wait"))?.click()
    }

    /** After each change of look: the status bar is drawn again, and forgets it. */
    private fun quietStatusBar() {
        val time = MadeUpDay.NOW.substringAfter('T').replace(":", "")
        for (what in listOf("enter", "clock -e hhmm $time", "notifications -e visible false", "battery -e level 100 -e plugged false", "network -e wifi show -e level 4 -e fully true")) {
            device.executeShellCommand("am broadcast -a com.android.systemui.demo -e command $what")
        }
    }

    @After fun usualPhone() = set(Look.Light)

    private fun set(look: Look) {
        for (command in listOf(
            "cmd uimode night ${if (look.isDark) "yes" else "no"}", "settings put system font_scale ${look.textScale}",
            "settings put global animator_duration_scale ${if (look.reducedMotion) "0" else "1"}",
            "wm size ${look.size ?: "reset"}", "wm density ${if (look.size == null) "reset" else "390"}",
        )) device.executeShellCommand(command)
        SystemClock.sleep(SETTLE_MILLIS)
        quietStatusBar()
    }

    private companion object {
        const val SETTLE_MILLIS = 1_500L
        val READY_SETUP = SetupRecord(isBegun = true, isOpen = false, hasCompletedFlow = true, isInterviewDone = true)
    }
}

/** The way to a place, as he would go: by what is on screen. Each step waits for it. */
class Walk(private val device: UiDevice, private val life: MadeUpLife?) {
    fun see(words: String, within: Long = WAIT_MILLIS) { find(By.textContains(words), words, within) }
    /** In what a row or a drawing says as one, when spoken. */
    fun seeSpoken(words: String) { find(By.descContains(words), words) }
    fun seeNo(words: String) = check(!device.hasObject(By.text(words))) { "“$words” is on screen" }
    /** They do not come up by themselves a moment later. */
    fun staysUnsaid(words: String) = check(!device.wait(Until.hasObject(By.textContains(words)), 2_000)) { "“$words” came up" }
    fun topOf(words: String): Int = find(By.textContains(words), words).visibleBounds.top
    fun countOf(words: String): Int = device.findObjects(By.text(words)).size
    fun tell(events: String) = checkNotNull(life).tell(events)
    fun has(words: String): Boolean = device.hasObject(By.textContains(words))
    fun hasIcon(name: String): Boolean = device.hasObject(By.desc(name))
    fun tap(words: String) = click(By.text(words), words)

    /** The lowest of several: one higher up may stand behind the header. */
    fun tapLast(words: String) {
        see(words)
        device.findObjects(By.text(words)).maxBy { it.visibleBounds.top }.click()
    }

    /** An icon, by its spoken name. */
    fun tapIcon(name: String) = click(By.desc(name), name)

    /** A row that is spoken as one: by how its words begin. */
    fun tapSpoken(start: String) = click(By.descStartsWith(start), start)

    /** Down the page, already on screen, until these words show. */
    fun scrollTo(words: String) {
        repeat(8) {
            if (device.wait(Until.hasObject(By.textContains(words)), 1_000)) return
            device.swipe(device.displayWidth * 3 / 4, device.displayHeight * 6 / 10, device.displayWidth * 3 / 4, device.displayHeight * 3 / 10, 40)
            // Let the fling stop before the next check or tap.
            SystemClock.sleep(500)
        }
        see(words)
    }

    /** Twice, as fast as a finger can, on the place it was the first time. */
    fun tapTwice(words: String) = find(By.text(words), words).visibleCenter.let { device.click(it.x, it.y); device.click(it.x, it.y) }

    fun write(words: String) {
        repeat(TRIES) {
            try {
                find(By.clazz("android.widget.EditText"), "the field").text = words
                return
            } catch (e: StaleObjectException) {
                if (it == TRIES - 1) throw e
            }
        }
    }

    /** Into the last field on screen, as the first is not always the one. */
    fun writeLast(words: String) {
        find(By.clazz("android.widget.EditText"), "the field")
        device.findObjects(By.clazz("android.widget.EditText")).last().text = words
    }

    /** Into the fields of a dialog, one after the other. */
    fun writeAll(vararg words: String) {
        find(By.clazz("android.widget.EditText"), "the fields")
        words.forEachIndexed { place, typed -> device.findObjects(By.clazz("android.widget.EditText"))[place].text = typed }
    }

    /** Into the last field of a card: the last on screen is the bar he asks Life from. */
    fun writeInCard(words: String) {
        find(By.clazz("android.widget.EditText"), "the field")
        device.findObjects(By.clazz("android.widget.EditText")).dropLast(1).last().text = words
    }

    /** Clear of the bar at the bottom, for what `scrollTo` found at its edge. */
    fun scrollDown() {
        device.run { swipe(displayWidth * 3 / 4, displayHeight * 6 / 10, displayWidth * 3 / 4, displayHeight * 3 / 10, 40) }
        SystemClock.sleep(500)
    }

    fun scrollUp() { device.run { swipe(displayWidth / 2, displayHeight / 3, displayWidth / 2, displayHeight * 2 / 3, 10) } }

    /** The toast that says `words`, put away with a swipe sideways. */
    fun swipeAway(words: String) {
        val at = find(By.textContains(words), words).visibleCenter
        device.run { swipe(at.x, at.y, displayWidth - 1, at.y, 8) }
        waitFor("“$words” put away") { !has(words) }
    }

    fun seeIcon(name: String) { find(By.desc(name), name) }

    fun waitFor(what: String, within: Long = WAIT_MILLIS, isSo: () -> Boolean) {
        val end = SystemClock.elapsedRealtime() + within
        while (!isSo()) {
            check(SystemClock.elapsedRealtime() < end) { "$what never came" }
            SystemClock.sleep(100)
        }
    }

    fun waitUntilUnsaid(words: String) = check(device.wait(Until.gone(By.textContains(words)), WAIT_MILLIS)) { "“$words” never went" }
    fun openShade() { check(device.openNotification()) { "the shade never opened" } }

    fun waitUntilGone(name: String) = check(device.wait(Until.gone(By.desc(name)), WAIT_MILLIS)) { "“$name” never went" }

    /** How far down the screen these words are. */
    fun heightOf(words: String): Int = find(By.textContains(words), words).visibleBounds.top

    fun seeNoKeyboard() = check("mInputShown=true" !in device.executeShellCommand("dumpsys input_method")) { "the keyboard is open" }

    fun seeKeyboard() = waitFor("the keyboard") { "mInputShown=true" in device.executeShellCommand("dumpsys input_method") }

    fun loseTheComputer() = life!!.close()

    /** What he answered to cards, as the computer got it. */
    val answers: List<String> get() = life!!.answers

    /** The body of each sign-in the phone sent. */
    val signIns: List<String> get() = life!!.signIns

    /** The phone has a screen lock while `then` runs. */
    fun withScreenLock(then: () -> Unit) {
        device.executeShellCommand("locksettings set-pin $PIN")
        try { then() } finally { device.executeShellCommand("locksettings clear --old $PIN") }
    }

    /** In Android's own prompt, once it is up. */
    fun enterPin() {
        find(By.clazz("android.widget.EditText").pkg(SYSTEM), "Android’s field for the PIN")
        device.executeShellCommand("input text $PIN")
        device.pressEnter()
    }

    /** Android asks for no PIN by itself. */
    fun seeNoPrompt() = check(!device.wait(Until.hasObject(By.clazz("android.widget.EditText").pkg(SYSTEM)), 2_000)) { "Android asked for the PIN by itself" }

    fun cancelPrompt() {
        find(By.clazz("android.widget.EditText").pkg(SYSTEM), "Android’s field for the PIN")
        device.pressBack()
        // The first back may only have put the keyboard away.
        if (!device.wait(Until.gone(By.pkg(SYSTEM).clazz("android.widget.EditText")), 2_000)) device.pressBack()
    }

    /** A row said in one breath has no words of its own on screen: what TalkBack reads of it. */
    fun tapRow(words: String) = click(By.textStartsWith(words), words)

    /** The same row, held until its menu opens. */
    fun holdRow(words: String) = find(By.textStartsWith(words), words).longClick()

    fun back() { device.pressBack() }

    /** One of these apps is in front. */
    fun waitForApp(vararg names: String) = waitFor(names.joinToString(" or ")) { device.currentPackageName in names }

    /** Drawn again between found and tapped, it is found again. */
    private fun click(what: BySelector, words: String) {
        repeat(TRIES) {
            try {
                return find(what, words).click()
            } catch (e: StaleObjectException) {
                if (it == TRIES - 1) throw e
            }
        }
    }

    private fun find(what: BySelector, words: String, within: Long = WAIT_MILLIS): UiObject2 =
        device.wait(Until.findObject(what), within) ?: error("“$words” never showed")

    private companion object {
        const val WAIT_MILLIS = 15_000L
        const val TRIES = 5
        const val PIN = "1234"
        const val SYSTEM = "com.android.systemui"
    }
}
