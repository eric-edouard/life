package com.ericedouard.life.settings

import com.ericedouard.life.connector.FakeLife
import com.ericedouard.life.connector.FakeLife.Companion.answer
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.connector.MCPClient
import com.ericedouard.life.screen.ComputerScreen
import com.ericedouard.life.settings.phone.ComputerSleep.Choice
import com.ericedouard.life.settings.phone.STILL_POLL_MILLIS
import com.ericedouard.life.settings.phone.STILL_RETRY_MILLIS
import com.ericedouard.life.settings.phone.watchComputerStills
import com.ericedouard.life.ui.Design
import com.ericedouard.life.ui.DesignBasic
import kotlinx.coroutines.delay
import kotlinx.coroutines.job
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import com.ericedouard.life.settings.phone.ComputerSleep
import com.ericedouard.life.settings.phone.ComputerState
import com.ericedouard.life.settings.phone.LookChanges
import com.ericedouard.life.settings.phone.PhoneSettings
import com.ericedouard.life.settings.phone.SleptComputer
import com.ericedouard.life.settings.phone.TextPart
import com.ericedouard.life.settings.phone.WordingKind
import com.ericedouard.life.settings.privacy.listed

/** What the phone's and the computer's pages say, by the iPhone's cases, on Life's own answer. */
class PhoneAndComputerTest {
    private val view = wireSettings()

    private fun sleep(never: Boolean?, keep: Boolean?, power: String? = "off", isHeld: Boolean = false): ComputerSleep {
        val held = mapOf(SettingsMap.NEVER_SLEEP to never, SettingsMap.KEEP_AWAKE to keep)
        return ComputerSleep.of(view.copy(hostPower = power?.let { SettingsView.HostPower(it, isHeld = isHeld) })) { held[it.key]?.let(::JsonPrimitive) }
    }

    @Test fun hisTwoSwitchesReadAsOneChoice() {
        assertEquals(Choice.Never, sleep(never = true, keep = true, power = "on").choice)
        assertEquals(Choice.WhenIdle, sleep(never = false, keep = true).choice)
        assertEquals(Choice.System, sleep(never = false, keep = false).choice)
        assertEquals(listOf(24, 19, 14), Choice.entries.map { 24 - it.asleep.size })
        // A value not known is never guessed at.
        assertNull(sleep(never = null, keep = true).line)
        assertNull(sleep(never = false, keep = null).choice)
    }

    @Test fun pluggedInPowerIsReadyAndOnlyALaptopOffersLidOptions() {
        fun standard(state: String, hasBattery: Boolean? = true, never: Boolean = true): ComputerSleep {
            val power = SettingsView.HostPower(state, isHeld = true, isPluggedInOnly = true, hasBattery = hasBattery)
            return ComputerSleep.of(view.copy(hostPower = power)) { JsonPrimitive(it.key == SettingsMap.NEVER_SLEEP && never) }
        }
        assertEquals("Sleep is still disabled", standard("stillHeld").line)
        val plugged = standard("pluggedIn")
        assertEquals("Awake while plugged in", plugged.line)
        assertNull(plugged.exception)
        assertTrue(plugged.power?.offersClosedLid == true)
        assertFalse(standard("pluggedIn", false).power!!.offersClosedLid)
        assertFalse(standard("pluggedIn", null).power!!.offersClosedLid)
        assertEquals(Choice.System, standard("off", never = false).choice)
        assertEquals("Life lets your computer sleep until it detects power.", standard("unplugged").exception)
        assertEquals("It’s too hot, so it can sleep for now.", standard("heat").exception)
        assertEquals("Never", sleep(never = true, keep = false, power = "on").line)
        assertEquals("The battery is low, so it can sleep for now.", sleep(never = true, keep = true, power = "battery").exception)
        assertEquals("Another app keeps it awake now.", sleep(never = false, keep = false, isHeld = true).exception)
        assertNull(sleep(never = true, keep = true, power = "on", isHeld = true).exception)
    }

    @Test fun theComputerIsSaidAsLastReadAndNeverGuessed() {
        fun line(view: SettingsView?, isReached: Boolean?, isAsleep: Boolean = false) = ComputerState.of(view, isReached, isAsleep).line(isReached)
        assertEquals("Awake and unlocked, 80% battery", line(view, isReached = true))
        assertEquals("Awake", line(view.copy(hostUnlock = null, hostPower = null), isReached = true))
        assertEquals("Not connected", line(view, isReached = false))
        assertNull(line(null, isReached = null))
        assertEquals("just slept, whatever was read before", "Asleep", line(view, isReached = true, isAsleep = true))
        assertEquals("Asleep", line(view, isReached = false, isAsleep = true))
    }

    @Test fun afterSleepNowItSleepsUntilLifeAnswersAgain() = runBlocking {
        var answers = 3
        val computer = SleptComputer(this, goingMillis = 50) { answers }
        assertFalse(computer.isAsleep)
        computer.slept()
        answers++
        assertTrue("it still answers while it goes to sleep", computer.isAsleep)
        delay(200)
        assertTrue(computer.isAsleep)
        answers++
        assertFalse("woken", computer.isAsleep)
        computer.slept()
        computer.forget()
        assertFalse("another pairing", computer.isAsleep)
    }

    @Test fun setupSaysHowManyStepsAreLeft() {
        fun steps(vararg statuses: MacStep.Status) = statuses.map { MacStep("a", "A", section = "host", status = it, canOpen = true) }
        assertNull(MacStep.summary(emptyList()))
        assertNull(MacStep.summary(steps(MacStep.Status.Done, MacStep.Status.Unknown)))
        assertEquals("Done", MacStep.summary(steps(MacStep.Status.Done)))
        assertEquals("2 steps left", MacStep.summary(steps(MacStep.Status.Broken, MacStep.Status.Waiting)))
        val backup = view.macStep("backup")!!
        assertEquals("Stopped working", view.word(backup))
        assertEquals("Waiting for your computer", view.word(backup.copy(status = MacStep.Status.Waiting)))
        val unchecked = backup.copy(status = MacStep.Status.Unknown)
        assertEquals("Couldn’t check", view.word(unchecked))
        assertNull("an older computer sends no word for it", view.copy(stepWords = emptyMap()).word(unchecked))
    }

    @Test fun aNotificationReadsWithHisWordsAndLifesWhereHeAsked() {
        val kinds = WordingKind.all(view.setting(SettingsMap.NOTIFICATION_WORDING)!!)
        val answer = kinds.first { it.id == "answer" }
        assertEquals(listOf("Life", "Your train leaves at 14:10"), answer.shown("", "  "))
        assertEquals(listOf("Here", "So: Your train leaves at 14:10"), answer.shown("Here", "So: {original}"))
        assertEquals(json("""{"title":"Here"}"""), answer.kept(" Here ", ""))
        assertNull("all empty is the usual words", answer.kept(" ", ""))
        val draft = kinds.first { it.id == "draftReady" }
        assertFalse(draft.hasText)
        assertEquals(json("""{"title":"Mine"}"""), draft.kept("Mine", "never sent"))
    }

    @Test fun everyBasicOfTheLookIsOnOnePageOnce() {
        val listed = TextPart.all.flatMap { it.basics }.map { it.first }
        assertEquals(listed.distinct(), listed)
        assertEquals(Design.definitions.keys, listed.toSet())
        val answers = TextPart.all.first { it.title == "Answers" }
        assertEquals("17 pt", answers.line(Design.builtIn))
        val larger = Design.builtIn.with(mapOf("answer.body.size" to "20"))
        assertEquals("20 pt, changed", answers.line(larger))
        assertEquals("1 change", TextPart.summary(larger))
        // A first heading is drawn as the greeting.
        assertEquals("48 pt", TextPart.all.first { it.title == "Greeting" }.line(Design.builtIn))
        assertEquals("15 pt. Not shown on Android yet", TextPart.all.first { it.title == "Secondary text" }.line(Design.builtIn))
    }

    @Test fun picksOfTheLookShowAtOnceGoInOrderAndGoBackWhenRefused() = runBlocking<Unit> {
        FakeLife().use { life ->
            val held = mutableMapOf<String, String>()
            val sent = mutableListOf<String>()
            life.mcp = { exchange, body ->
                val params = Json.parseToJsonElement(body).jsonObject["params"]!!.jsonObject
                var isError = false
                if (params["name"]!!.jsonPrimitive.content == "change_design") {
                    val change = params["arguments"]!!.jsonObject["change"]!!.jsonObject
                    val (name, value) = listOf("name", "value").map { change[it]!!.jsonPrimitive.content }
                    sent += "$name=$value"
                    if (value == "96") isError = true else held[name] = value
                }
                val basics = Design.definitions.mapValues { (name, basic) -> held[name] ?: basic.default }
                val text = if (isError) "Too big." else """{"basics":${Json.encodeToString(basics)}}"""
                exchange.answer(200, """{"jsonrpc":"2.0","id":1,"result":{"isError":$isError,"content":[{"type":"text","text":${Json.encodeToString(text)}}]}}""")
            }
            val credentials = life.pair()
            val client = MCPClient(FakeLife.Memory(credentials))
            var design = Design.builtIn
            val look = LookChanges({ LifeAPI(client, credentials.pairingId) }, this) { _, text -> design = Design.of(text)!! }
            suspend fun settled() = coroutineContext.job.children.forEach { it.join() }

            look.set("answer.body.size", "18")
            look.set("answer.body.size", "19")
            look.set("thread.gutter", "20")
            assertEquals(19f, look.shown(design)[DesignBasic.AnswerSize])
            settled()
            // The first of two quick picks of one size never goes: the second replaces it.
            assertEquals(listOf("answer.body.size=19", "thread.gutter=20"), sent)
            assertEquals(listOf(19f, 20f), listOf(look.shown(design)[DesignBasic.AnswerSize], look.shown(design)[DesignBasic.Gutter]))

            look.set("answer.body.size", "96")
            settled()
            assertEquals(19f, look.shown(design)[DesignBasic.AnswerSize])
            assertTrue(look.problem!!.contains("Too big"))
        }
    }

    @Test fun hisAppearanceIsOneOfThree() {
        assertEquals(PhoneSettings.Appearance.Dark, PhoneSettings.Appearance.of("dark"))
        assertNull(PhoneSettings.Appearance.of(JsonNull.text))
    }

    @Test fun computerStillPreviewPollsEveryFiveSecondsAndStopsWhenOff() = runBlocking {
        val responses = ArrayDeque(
            listOf<() -> ComputerScreen.Still>(
                { ComputerScreen.Still.Picture(byteArrayOf(1)) },
                { ComputerScreen.Still.Nothing(ComputerScreen.Ending.Failed) },
                { ComputerScreen.Still.Picture(byteArrayOf(2)) },
                { ComputerScreen.Still.Nothing(ComputerScreen.Ending.Locked) },
                { ComputerScreen.Still.Nothing(ComputerScreen.Ending.Off) },
            ),
        )
        val shown = mutableListOf<Int?>()
        val waits = mutableListOf<Long>()
        watchComputerStills(
            readStill = { responses.removeFirst().invoke() },
            decode = { it.first().toInt() },
            onStill = { shown += it },
            wait = { waits += it },
        )
        assertEquals(listOf(STILL_POLL_MILLIS, STILL_RETRY_MILLIS, STILL_POLL_MILLIS, STILL_RETRY_MILLIS), waits)
        // Picture 1 -> transient failure keeps frame -> Picture 2 -> Locked clears -> Off clears -> finally clears.
        assertEquals(listOf(1, 2, null, null, null), shown)
    }

    @Test fun computerStillPreviewRetriesAfterLifeError() = runBlocking {
        var calls = 0
        val waits = mutableListOf<Long>()
        val shown = mutableListOf<Int?>()
        watchComputerStills(
            readStill = {
                calls++
                when (calls) {
                    1 -> throw LifeError.Unreachable
                    2 -> ComputerScreen.Still.Picture(byteArrayOf(9))
                    else -> ComputerScreen.Still.Nothing(ComputerScreen.Ending.Unsupported)
                }
            },
            decode = { it.first().toInt() },
            onStill = { shown += it },
            wait = { waits += it },
        )
        assertEquals(listOf(STILL_RETRY_MILLIS, STILL_POLL_MILLIS), waits)
        assertEquals(listOf(9, null, null), shown)
    }

    @Test fun choiceSelectorAdaptsColumnsToLengthAndLargeText() {
        assertEquals(3, choiceSelectorColumns(listOf("Ask", "Suggest", "Auto"), isLargeText = false))
        assertEquals(4, choiceSelectorColumns(listOf("All", "Important", "Urgent", "None"), isLargeText = false))
        assertEquals(1, choiceSelectorColumns(listOf("All", "Important", "Urgent", "None"), isLargeText = true))
        assertEquals(2, choiceSelectorColumns(listOf("Only when asked", "Small tasks first", "Most things ready", "Everything auto"), isLargeText = false))
    }
}
