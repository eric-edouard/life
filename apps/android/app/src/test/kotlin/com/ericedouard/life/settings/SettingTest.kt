package com.ericedouard.life.settings

import com.ericedouard.life.settings.Setting.Destructive
import java.time.LocalDate
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.JsonElement
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

/** One setting, by the cases of the iPhone's `SettingsViewTests` and `SettingsEditorsTests`, on the same reads. */
class SettingTest {
    private fun text(words: String) = JsonPrimitive(words)
    private fun texts(vararg words: String) = JsonArray(words.map(::JsonPrimitive))
    private fun Setting.holding(value: JsonElement) = copy(value = value, isChanged = true)

    @Test fun everyControlAndSectionIsReadFromLife() {
        for (view in listOf(wireSettings(), designSettings())) {
            assertTrue(view.settings.size > 50)
            for (setting in view.settings) {
                assertNotEquals(setting.key, SettingControl.Kind.Unknown, setting.control.kind)
                assertTrue(setting.key, view.sections.any { it.id == setting.section })
            }
        }
    }

    @Test fun aValueReadsAsWords() {
        val view = designSettings()
        val hours = view.setting("preferences.cardDeadlineMarginHours")!!
        assertEquals("5 hours", hours.words(hours.value))
        val dollars = view.settings.first { it.unit?.isBefore == true }
        assertEquals("${dollars.unit!!.word}40", dollars.words(JsonPrimitive(40)))
        val pill = view.settings.first { it.control.kind == SettingControl.Kind.Pills && it.isChanged }
        assertEquals(pill.choices!!.first { it.value == pill.value }.label, pill.words(pill.value))
        assertEquals("On", wordsOf(JsonPrimitive(true)))
        assertNull(wordsOf(JsonNull))
        assertEquals("a, b", wordsOf(texts("a", "b")))
        assertEquals("3", wordsOf(JsonPrimitive(3.0)))
        assertEquals(JsonPrimitive(3), settingNumber(3.0))
    }

    @Test fun whatThisAppDoesNothingWithYetSaysSo() {
        val waits = wireSettings().settings.filter { it.notYet != null }
        assertEquals(
            setOf(
                "host.screenOnPhone", "voice.heyLife", "voice.heyLifeThreshold", "voice.heyLifeTranscriber", "phone.dictation",
                "openAppAfterMinutes", "phone.pendantLight", "phone.pendantLightOff",
                "phone.composerScreenCapture",
            ),
            waits.map { it.key }.toSet(),
        )
        assertTrue(waits.all { it.notYet == "Not on Android yet" })
        assertTrue("nor what it would do", waits.all { it.info != null && it.about == null })
        assertNotNull(wireSettings().setting("engine")!!.about)
    }

    @Test fun aControlOrEditorLifeAddsLaterIsUnknownNeverAFailedRead() {
        val setting = settingOf(
            """{"key":"k","label":"L","section":"s","isChanged":false,"control":{"kind":"dial","editor":{"kind":"colour"}},"rules":["later"]}""",
        )
        assertEquals(SettingControl.Kind.Unknown, setting.control.kind)
        assertEquals(SettingEditor.Kind.Unknown, setting.control.editor!!.kind)
        assertFalse(setting.changesInOneTap)
        assertEquals(SettingsOpening(listOf(SettingsPath.Value("k"))), SettingsMap.openingOf(setting))
    }

    // Regression case: android-settings-one-bad-row.
    @Test fun oneRowThisAppCannotReadIsCountedAndTheRestStands() {
        val good = """{"key":"a","label":"A","section":"s","isChanged":false}"""
        val view = settingsOf(
            """{"sections":[{"id":"s","title":"S"},{"id":3}],"settings":[$good,{"key":"b"},"c",{"key":"d","label":"D","section":"s","isChanged":[]}],
            "macSteps":[{"id":"backup"}],"automation":"high","hostPower":null}""",
        )
        assertEquals(listOf("a"), view.settings.map { it.key })
        assertEquals(6, view.unread)
        assertEquals("6 parts of Settings couldn’t be read", view.unreadLine)
        assertNull(settingsOf("""{"sections":[],"settings":[$good]}""").unreadLine)
        for (fixture in listOf(wireSettings(), designSettings())) assertEquals(0, fixture.unread)
        // An answer with no list at all is no answer, never "no settings".
        assertThrows(IllegalArgumentException::class.java) { settingsOf("""{"sections":[]}""") }
    }

    /** What an older computer answers still reads; what came after it is absent. */
    @Test fun settingsFromAnOlderComputerReadWithoutWhatCameLater() {
        val view = settingsOf(
            """{"sections":[{"id":"notifications","title":"Notifications"}],"settings":[
            {"key":"preferences.minInterruptImpact","label":"Interrupt level","section":"notifications","control":{"kind":"pills"},
             "default":"medium","value":"low","isChanged":true,"choices":[{"label":"Everything","value":"low"},{"label":"Important","value":"medium"}]}]}""",
        )
        assertNull(view.automation)
        assertNull(view.version)
        assertEquals("Everything", view.homeLine(SettingsArea.Interruptions) { it.value })
        assertEquals("his pick on its way", "Important", view.homeLine(SettingsArea.Interruptions) { JsonPrimitive("medium") })
        assertEquals("Unknown", view.homeLine(SettingsArea.Interruptions) { null })
        assertEquals("Unknown", view.homeLine(SettingsArea.Automation) { it.value })
    }

    @Test fun whatThisComputerCannotHaveIsSaidNotGuessed() {
        val view = wireSettings()
        val voice = view.setting("transcription")!!
        assertTrue(voice.value == JsonNull && voice.isUnavailable && !voice.differs(voice.value))
        assertEquals("Unknown", voice.now(voice.value))
        assertEquals("what he picked since is known", "On", voice.now(JsonPrimitive(true)))
        assertEquals("Unknown", voice.now(null))
        val hours = view.setting("preferences.cardDeadlineMarginHours")!!
        assertTrue(!hours.isUnavailable && hours.differs(JsonPrimitive(17)))
    }

    @Test fun aChangeAsksWhenItsRulesSaySo() {
        val view = designSettings()
        assertTrue(view.settings.first { "confirm" in it.rules }.needsConfirm(JsonNull))
        val leaves = view.settings.first {
            it.control.kind == SettingControl.Kind.Multi && "leaves" in it.rules && it.value.items.isNotEmpty()
        }
        // Narrowing what leaves the computer asks nothing; widening it does.
        assertFalse(leaves.needsConfirm(JsonArray(leaves.value.items.dropLast(1))))
        assertTrue(leaves.needsConfirm(JsonArray(leaves.value.items + text("photos-later"))))
        assertFalse(view.settings.first { it.rules.isEmpty() }.needsConfirm(JsonPrimitive(9)))
        // A reset reads as its default: back to a wider one asks, a live one always does.
        val head = """{"key":"k","label":"L","section":"s","control":{"kind":"switch"},"isChanged":true,"rules":["leaves"]"""
        assertTrue(settingOf("""$head,"default":true,"value":false}""").needsConfirm(JsonNull))
        assertFalse(settingOf("""$head,"default":false,"value":true}""").needsConfirm(JsonNull))
        assertTrue(settingOf("""$head,"default":null,"value":"a","hasLiveDefault":true}""").needsConfirm(JsonNull))
    }

    @Test fun aResetARemovalOrAClearingAsks() {
        val view = wireSettings()
        val calendar = view.setting("pastCalendar")!!
        assertEquals(Destructive.Reset, calendar.holding(json("""{"account":"ada@example.com"}""")).destructiveChange(JsonNull))
        assertFalse(calendar.holding(JsonNull).needsConfirm(JsonNull))

        val words = view.setting("vocabulary")!!.holding(texts("Lumio", "Halden"))
        assertEquals(Destructive.Reset, words.destructiveChange(JsonNull))
        assertEquals(Destructive.Remove("Lumio"), words.destructiveChange(texts("Halden")))
        assertNull(words.destructiveChange(texts("Lumio", "Halden", "Kestrel")))
        assertNull(words.holding(texts()).destructiveChange(JsonNull))

        val sources = view.setting("sources")!!.holding(texts("mail", "notes"))
        assertEquals(Destructive.Reset, sources.destructiveChange(JsonNull))
        assertFalse(sources.needsConfirm(texts("mail")))
        val wider = texts("mail", "notes", "photos")
        assertTrue(sources.needsConfirm(wider) && sources.destructiveChange(wider) == null)

        val address = view.setting("voice.url")!!
        assertEquals(Destructive.Reset, address.holding(text("https://voice.example.test")).destructiveChange(JsonNull))
        assertEquals(Destructive.Reset, address.holding(text("https://voice.example.test")).destructiveChange(text("")))
        assertNull(address.holding(JsonNull).destructiveChange(JsonNull))
        val language = view.setting("memoryLanguage")!!
        assertNull(language.holding(text("English")).destructiveChange(JsonNull))
        assertEquals(Destructive.Reset, language.holding(text("French")).destructiveChange(JsonNull))
        val from = view.setting("describePhotos.from")!!.holding(text(LocalDate.of(2026, 1, 1).toString()))
        assertEquals(Destructive.Reset, from.destructiveChange(text("")))

        val look = view.setting("phone.appearance")!!.holding(text("dark"))
        assertFalse(look.needsConfirm(text("light")) || look.needsConfirm(JsonNull))
        val hours = view.setting("preferences.cardDeadlineMarginHours")!!.holding(JsonPrimitive(7))
        assertFalse(hours.needsConfirm(JsonPrimitive(4)) || hours.needsConfirm(JsonNull))
    }

    @Test fun turningAServiceOffAsksAndNeverWhenItIsAlreadyOff() {
        val view = wireSettings()
        for (key in listOf("backup", "connector", "agentService", "transcription", "todoList", "mail", "autoAdd", "voice.speakers")) {
            val service = view.setting(key)!!
            assertTrue(key, "disable" in service.rules)
            val isTodo = key == "todoList"
            val on = service.holding(if (isTodo) json("""{"backend":"reminders"}""") else JsonPrimitive(true))
            val off = if (isTodo) JsonNull else JsonPrimitive(false)
            assertEquals(key, Destructive.TurnOff, on.destructiveChange(off))
            assertEquals(key, Destructive.TurnOff, on.destructiveChange(text("off")))
            assertNull(key, service.holding(off).destructiveChange(off))
        }
        val cap = settingOf(
            """{"key":"budget.monthlyUsd","label":"Cap","section":"ai","control":{"kind":"number"},"value":25,"isChanged":true,"rules":["disable"]}""",
        )
        assertEquals(Destructive.RemoveCap, cap.destructiveChange(JsonNull))
        assertFalse(cap.needsConfirm(JsonPrimitive(40)))
    }

    /** Regression case of the iPhone's: settings-page-removals-confirm. */
    @Test fun aRemovalInsideAStructuredValueAsks() {
        fun page(value: String) = settingOf(
            """{"key":"k","label":"Page","section":"general","control":{"kind":"page"},"value":$value,"isChanged":true}""",
        )
        fun app(name: String, currency: String, payer: String = "") = """{"app":{"name":"$name"},"currency":"$currency"$payer}"""
        val payer = ""","payer":"person:someone""""
        val (first, second) = app("Card app", "USD", payer) to app("Bank app", "EUR")
        val list = page("[$first,$second]")
        assertFalse("changed in place", list.needsConfirm(json("[${app("Card app", "EUR", payer)},$second]")))
        assertFalse("in another order", list.needsConfirm(json("[$second,$first]")))
        assertTrue(list.needsConfirm(json("[$first]")))
        assertEquals(Destructive.Reset, list.destructiveChange(json("[]")))
        assertTrue("a part gone", list.needsConfirm(json("[${app("Card app", "USD")},$second]")))
        assertFalse(list.needsConfirm(json("[$first,$second,${app("Wallet app", "GBP")}]")))
        val names = page("""{"a":"Phone","b":"Tablet"}""")
        assertEquals(Destructive.Remove("b"), names.destructiveChange(json("""{"a":"Phone"}""")))
        assertEquals(Destructive.Reset, names.destructiveChange(json("{}")))
        assertFalse(page("""{"main":{"model":"a"}}""").needsConfirm(json("""{"main":{"model":"b"}}""")))
    }

    /** Regression case of the iPhone's: structured-settings-editors. */
    @Test fun aStructuredValueStartsFromLifesOwnShape() {
        val view = wireSettings()
        for (key in listOf(
            "mail", "todoList", "appointmentsCalendar", "pastCalendar", "payments.payWith", "deviceNames",
            "agentService.roleSelections", "agentService.claudeLogin", "personal.histories",
        )) {
            assertEquals(key, SettingControl.Kind.Page, view.setting(key)!!.control.kind)
            assertNotNull(key, view.setting(key)!!.control.editor)
        }
        fun editor(key: String) = view.setting(key)!!.control.editor!!
        assertEquals(json("""{"from":"","to":""}"""), editor("mail").emptyValue)
        val (reminders, google) = editor("todoList").variants
        assertEquals(listOf("Reminders", "Google"), listOf(reminders, google).map { it.variantLabel })
        assertTrue(reminders.acceptsVariant(json("""{"backend":"reminders"}""")))
        assertFalse(reminders.acceptsVariant(json("""{"backend":"google","account":"test@example.com"}""")))
        assertEquals(json("""{"backend":"google","account":""}"""), google.emptyValue)
        assertEquals(json("{}"), editor("deviceNames").emptyValue)
        assertEquals(json("[]"), editor("payments.payWith").emptyValue)
    }

    @Test fun whatHeTypesGoesAsANumberOrAsTypedAndEmptyResets() {
        val number = settingOf("""{"key":"k","label":"L","section":"s","control":{"kind":"number"},"isChanged":false}""")
        assertEquals(JsonPrimitive(12.5), number.typed(" 12.5 "))
        assertEquals(JsonPrimitive(20), number.typed("20.0"))
        for (words in listOf("lots", "12f", "NaN", "1e999")) assertEquals(JsonPrimitive(words), number.typed(words))
        assertEquals(JsonNull, number.typed("  "))
        val text = number.copy(control = SettingControl(SettingControl.Kind.Text))
        assertEquals(JsonPrimitive("12"), text.typed("12"))
    }

    @Test fun severalOfManyKeepLifesOrder() {
        val sources = settingOf(
            """{"key":"k","label":"L","section":"s","control":{"kind":"multi","options":["a","b","c"]},"value":["c"],"isChanged":true}""",
        )
        assertEquals(texts("a", "c"), sources.withOption(sources.value, "a", isOn = true))
        assertEquals(texts(), sources.withOption(sources.value, "c", isOn = false))
    }

    /** The sources hidden from memory: a value that starts as nothing, by the iPhone's `HiddenSourcesTests`. */
    @Test fun hiddenSourcesReadAndChange() {
        val hidden = wireSettings().setting(SettingsMap.HIDDEN_SOURCES)!!
        assertEquals(JsonNull, hidden.value)
        val two = hidden.value.with(text("gmail"), isIn = true).with(text("whatsapp"), isIn = true)
        assertEquals(texts("gmail", "whatsapp"), two)
        assertEquals(texts("whatsapp"), two.with(text("gmail"), isIn = false))
        assertEquals("one already there is not added twice", 2, two.with(text("gmail"), isIn = true).items.size)
        assertEquals(listOf("whatsapp"), json("""["whatsapp",1]""").items.mapNotNull { it.text })
        assertTrue("hiding one asks first", hidden.needsConfirm(two))
    }

    @Test fun aRecordChangesOnePartAlone() {
        val held = JsonNull.with("a", text("one")).with("b", text("two"))
        assertEquals(json("""{"b":"two"}"""), held.with("a", null))
    }

    @Test fun aSettingIsFoundByItsOldNames() {
        val setting = settingOf("""{"key":"autoAdd","label":"Add by itself","section":"todosAndCalendar","value":false,"isChanged":false}""")
        assertEquals("New to-dos", setting.label)
        assertTrue(listOf("to-dos i mention", "add by itself", "NEW").all(setting::matches))
        assertFalse(setting.matches("backup"))
    }
}
