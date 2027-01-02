package com.ericedouard.life.settings

import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.settings.phone.SettingsReminders
import java.io.File
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The iPhone's `SettingsAlertTests`, for what Android draws. */
class SettingsAlertTest {
    private val now = 1_790_000_000_000L

    /** Steps by their computer step's id and state, as the server sends them. */
    private fun view(steps: Map<String, String> = emptyMap(), settings: Map<String, Boolean> = emptyMap(), usedPercent: Double? = null, more: String = ""): SettingsView {
        val rows = settings.map { """{"key":"${it.key}","label":"${it.key}","section":"host","value":${it.value},"isChanged":false}""" }
        val mac = steps.filterKeys { it !in onPhone }.map { """{"id":"${it.key}","label":"${it.key}","section":"host","status":"${it.value}","canOpen":true}""" }
        val setup = steps.map { (key, state) ->
            val id = key.removePrefix("permission:")
            """{"id":"$id","label":"$id","gain":"It works","by":"computer","state":"$state","isSkippable":true${if (key in onPhone) "" else ""","macStep":"$key""""}}"""
        }
        val usage = usedPercent?.let { ""","usage":{"usedPercent":$it,"resetsAt":"2099-01-01T00:00:00.000Z"}""" } ?: ""
        return settingsOf(
            """{"sections":[],"settings":[${rows.joinToString(",")}],"macSteps":[${mac.joinToString(",")}],"setupSteps":[${setup.joinToString(",")}],
            "aiOverview":{"memory":{"provider":"Claude"$usage},"askLife":{"effective":"Work"},"agents":{"effective":"Work"}}$more}""",
        )
    }

    private val onPhone = setOf("health", "interview", "location", "messaging", "notifications", "pendant", "owner_voice", "how_far_back")
    private val noAccess = listOf(Integration.Requirement("permission", check = "full_disk_access", done = false))
    private fun missing(with: String) = listOf(Integration.Requirement("sign_in", with = with, done = false))
    private fun from(id: String, state: Integration.State, requirements: List<Integration.Requirement> = emptyList(), holds: String? = null) =
        Integration(id, id, "sources", state = state, requirements = requirements, holds = holds)
    private fun signal(state: Integration.State = Integration.State.WaitingOnUser, holds: String? = "12 messages") =
        Integration("network:signal", "Signal", "messaging", needsSignIn = true, canReconnectFromPhone = true, state = state, holds = holds)

    private fun facts(view: SettingsView?, vararg all: Integration) = SettingsFacts(view, all.toList())
    private fun SettingsFacts.alerts() = SettingsAlert.inOrder(this, now)
    private fun SettingsFacts.ids() = alerts().map { it.id }
    private fun SettingsFacts.setup() = SetupProgress.of(view, phone, alerts())

    @Test fun theMostSeriousComesFirst() {
        val all = facts(
            view(mapOf("backup" to "broken", "google" to "broken", "ai" to "broken")),
            signal(), from("messages", Integration.State.WaitingOnUser, noAccess, "12 messages"), from("ai", Integration.State.WaitingOnUser, missing("claude")),
        ).copy(isPendantFull = true)
        assertEquals(listOf("memoryAI", "access", "backup", "network:signal", "pendantFull", "step:google"), all.ids())
        assertEquals(SettingsAlert.MemoryAiSignedOut("Claude"), all.alerts().first())
    }

    @Test fun neverSetUpIsAStepAndStoppedIsAnAlert() {
        val steps = mapOf("ai" to "needed", "backup" to "needed", "power" to "needed", "google" to "needed", "permission:full_disk_access" to "needed", "reach" to "done")
        val fresh = facts(
            view(steps), from("ai", Integration.State.WaitingOnUser, missing("claude")), from("messages", Integration.State.WaitingOnUser, noAccess), signal(holds = null),
        )
        assertEquals(emptyList<String>(), fresh.ids())
        assertEquals(1, fresh.setup()!!.done)
        assertEquals(6, fresh.setup()!!.total)
        // The same facts once Life holds something of each: they worked, and stopped. None is asked twice.
        val stopped = facts(
            view(steps + ("google" to "broken")), from("ai", Integration.State.Broken), from("messages", Integration.State.WaitingOnUser, noAccess, "x"),
            from("source:gmail", Integration.State.WaitingOnUser, missing("google"), "x"), signal(),
        )
        assertEquals(listOf("memoryAI", "access", "network:signal", "step:google"), stopped.ids())
        assertEquals(listOf("backup", "power"), stopped.setup()!!.left.map { it.id })
    }

    /** Settings shows each problem once and misses none, whatever he put away. */
    @Test fun aFixNoAlertSaysIsStillListed() {
        val refs = listOf(
            "fix:broken/ai", "fix:broken/access", "fix:broken/backup", "fix:broken/google", "fix:signed-out/signal", "fix:broken/voice", "fix:phone-push/x",
        )
        assertEquals(refs, SettingsAlert.unsaid(refs, emptyList()))
        val all = facts(
            view(mapOf("backup" to "broken", "google" to "broken", "ai" to "broken")),
            signal(), from("messages", Integration.State.WaitingOnUser, noAccess, "x"), from("ai", Integration.State.Broken),
        )
        assertEquals(refs.takeLast(2), SettingsAlert.unsaid(refs, all.alerts()))
        val putAway = SettingsReminders().putAway("backup", SettingsReminders.Choice.Never, now, java.time.ZoneId.of("UTC"))
        assertEquals(listOf("backup"), all.needs(putAway, now).let { needs -> (needs.all - needs.alerts.toSet()).map { it.id } })
    }

    @Test fun anAiUsedUpSaysUntilWhen() {
        val used = facts(view(usedPercent = 100.0)).alerts().single() as SettingsAlert.MemoryAiUsedUp
        assertEquals("Claude is used up until noon. Nothing new is added to your memory.", used.line(null, null) { "noon" })
        assertEquals(emptyList<String>(), facts(view(usedPercent = 99.0)).ids())
    }

    @Test fun outOfReachSaysNothingOfWhatItLastRead() {
        val away = facts(view(mapOf("backup" to "broken"))).copy(isOutOfReach = true)
        assertEquals(listOf("outOfReach"), away.ids())
        assertEquals(listOf("outOfReach", "pendantFull"), away.copy(isPendantFull = true).ids())
        // Without internet on this phone, nothing is said against the computer.
        assertEquals(listOf(SettingsAlert.Offline), away.copy(isOffline = true).alerts())
        assertNull(away.needs(SettingsReminders(), now).setup)
        // The computer answered and refused: its reason, and the way to pair again.
        val refused = facts(null).copy(problem = "Pair again.").alerts().single()
        assertEquals("Pair again.", refused.line(null, null) { "" })
        assertEquals(Landing.Page(SettingsPath.Phone(PhonePage.Connection)), refused.landing)
    }

    private fun read(
        view: SettingsView? = this.view(), failure: LifeError? = null, integrations: List<Integration>? = listOf(from("ai", Integration.State.Working)),
        integrationsFailure: LifeError? = null,
    ) = SettingsFacts.of(
        view, failure, integrations, integrationsFailure, isOutOfReach = false, isOffline = false, isPendantFull = null, phone = emptyMap(),
    )
    private fun SettingsFacts.title(isReading: Boolean = false) = calm(needs(SettingsReminders(), now), isReading).first

    /** What was read yesterday never says "All good" today. */
    @Test fun anOldReadIsNeverAllGood() {
        assertEquals("All good", read().title())
        assertEquals("One moment", read().title(isReading = true))
        for (failure in listOf(LifeError.Unreachable, LifeError.TimedOut, LifeError.Failed("x", status = 500))) {
            assertEquals("Unknown right now", read(failure = failure).title())
            assertEquals("Unknown right now", read(integrationsFailure = failure).title())
            // Nor does it say the computer won't let this phone in.
            assertEquals(emptyList<String>(), read(failure = failure).ids())
        }
    }

    @Test fun aComputerThatNoLongerKnowsThisPhoneSaysSoOverWhatItSaidBefore() {
        val broken = view(mapOf("backup" to "broken", "power" to "needed"))
        for (facts in listOf(read(broken, LifeError.UnknownPhone, listOf(signal())), read(broken, null, listOf(signal()), LifeError.UnknownPhone))) {
            assertEquals(listOf(SettingsAlert.NotLetIn("Your computer doesn’t know this phone right now. Life keeps trying. If this stays, or you removed this phone, pair again.")), facts.alerts())
            assertNull(facts.needs(SettingsReminders(), now).setup)
            assertFalse(facts.isSolved(SettingsAlert.NOT_LET_IN))
            // "Never" about a computer that sleeps each night says nothing of this.
            val asleep = SettingsReminders().putAway(SettingsAlert.OutOfReach.id, SettingsReminders.Choice.Never, now, java.time.ZoneOffset.UTC)
            assertEquals(1, facts.needs(asleep, now).alerts.size)
        }
        assertTrue("let in again", read().isSolved(SettingsAlert.NOT_LET_IN))
    }

    @Test fun aSignedOutAppIsSaidEvenWithNoSettingsRead() {
        assertEquals(listOf("network:signal"), read(null, null, listOf(signal())).ids())
        assertEquals(listOf(SettingsAlert.NOT_LET_IN, "network:signal"), read(null, LifeError.TimedOut, listOf(signal())).ids())
    }

    @Test fun whatHeTurnedOffIsSettled() {
        val off = facts(view(mapOf("backup" to "done", "power" to "skipped"), mapOf("backup" to false)), signal(Integration.State.Off), from("messages", Integration.State.Off, noAccess, "x"))
        assertEquals(emptyList<String>(), off.ids())
        assertTrue(off.needs(SettingsReminders(), now).isSettled)
    }

    @Test fun aSignedOutAppThisPhoneCannotSignInIsStillSaid() {
        val whatsapp = Integration("network:whatsapp", "WhatsApp", "messaging", needsSignIn = true, state = Integration.State.WaitingOnUser, holds = "12 messages")
        val alert = facts(view(), whatsapp).alerts().single() as SettingsAlert.SignedOut
        assertEquals("Open" to Landing.Page(SettingsPath.MessagingNetworks), alert.button to alert.landing)
        assertEquals(emptyList<String>(), facts(view(), whatsapp.copy(setup = Integration.Setup.Off)).ids())
    }

    @Test fun theUnknownIsNeverBroken() {
        assertEquals(emptyList<String>(), facts(null).ids())
        val odd = facts(view(mapOf("backup" to "newer than this app", "newer step" to "needed")))
        assertEquals(emptyList<String>(), odd.ids())
        assertEquals(listOf("newer step"), odd.setup()!!.left.map { it.id })
        val unread = listOf(Integration.Requirement("credits", done = false, isUnread = true))
        assertEquals(emptyList<String>(), facts(view(mapOf("ai" to "broken")), from("ai", Integration.State.WaitingOnUser, unread)).ids())
    }

    // A failed disk probe beside data Life holds is no refusal.
    @Test fun anAccessLifeCouldNotCheckIsNoAlert() {
        val unread = noAccess.map { it.copy(isUnread = true) }
        val unsure = from("source:imessage", Integration.State.Connecting, unread, "12 messages")
        assertEquals(emptyList<String>(), facts(view(mapOf("permission:full_disk_access" to "unknown")), unsure).ids())
        // A confirmed refusal still says so, even beside one that couldn't be checked.
        val lost = from("source:notes", Integration.State.WaitingOnUser, noAccess, "3 notes")
        assertEquals(listOf("access"), facts(view(mapOf("permission:full_disk_access" to "broken")), unsure, lost).ids())
    }

    @Test fun openingAStepOnTheComputerDoesNotSettleIt() {
        val open = facts(view(mapOf("backup" to "waiting"), mapOf("backup" to true)))
        assertEquals(listOf(SettingsAlert.BackupStopped), open.alerts())
        assertEquals(SettingsAlert.Window.Open, SettingsAlert.BackupStopped.windowWaiting(open.view))
        val locked = view(mapOf("backup" to "waiting"), more = ""","hostUnlock":{"isLocked":true}""")
        assertEquals(SettingsAlert.Window.Locked, SettingsAlert.BackupStopped.windowWaiting(locked))
        assertEquals("backup", facts(view(mapOf("backup" to "waiting"), mapOf("backup" to false))).setup()!!.next!!.id)
    }

    /** One only another phone or a later version of this one can do is not counted: his "3 steps left" are three he can do here. */
    @Test fun aStepAndroidCannotOpenIsNotCounted() {
        val steps = view(mapOf("health" to "needed", "interview" to "needed", "owner_voice" to "needed", "notifications" to "unknown", "power" to "needed"))
        assertEquals(listOf("owner_voice", "power"), facts(steps).setup()!!.left.map { it.id })
        assertEquals(listOf("owner_voice", "notifications", "power"), facts(steps).copy(phone = mapOf("notifications" to false)).setup()!!.left.map { it.id })
        assertEquals(1, facts(steps).copy(phone = mapOf("notifications" to true)).setup()!!.done)
        // `owner_voice` is now built on Android; `PhoneBackup` remains unbuilt.
        val voice = facts(view(mapOf("owner_voice" to "broken"))).alerts().single()
        assertTrue(voice.landing.isBuilt)
        assertFalse(SettingsPath.Phone(PhonePage.PhoneBackup).isBuilt)
    }

    /** Every step the server lists has a place here, or is named as one Android doesn't have. */
    @Test fun everyListedStepIsKnown() {
        val listed = json(File("../../../fixtures/wire/life/server_enums.json").readText()).jsonObject.getValue("setupSteps").jsonArray
            .map { it.jsonObject.getValue("id").text!! }
        assertEquals(setOf("health", "location", "interview"), listed.filter { ListedSetupStep(it, it, "x").landing == null }.toSet())
    }

    @Test fun allGoodNeedsEveryAnswer() {
        fun calm(view: SettingsView?, vararg all: Integration): String =
            facts(view, *all).let { it.calm(it.needs(SettingsReminders(), now), isReading = false) }.let { (title, line) -> listOfNotNull(title, line).joinToString(": ") }
        val fine = from("ai", Integration.State.Working)
        assertEquals("All good", calm(view(mapOf("backup" to "done", "health" to "unknown")), fine))
        assertEquals("Unknown right now: Life can’t check google.", calm(view(mapOf("google" to "unknown")), fine))
        assertEquals("Unknown right now: Life can’t check Signal and google.", calm(view(mapOf("google" to "unknown")), fine, signal(Integration.State.Broken).copy(needsSignIn = false)))
        // Never used: nothing of his is missing.
        assertEquals("All good", calm(view(), fine, signal(Integration.State.Broken, holds = null)))
        assertEquals("Unknown right now: 2 parts of Settings couldn’t be read.", calm(view().copy(unread = 2), fine))
        assertEquals("Unknown right now", calm(view().copy(setupSteps = null), fine))
        assertEquals("Unknown right now", calm(null))
        assertEquals("One moment", facts(null).copy(integrations = null).let { it.calm(it.needs(SettingsReminders(), now), isReading = true) }.first)
    }

    @Test fun onlyAReadThatSaysSolvedEndsAReminder() {
        for ((id, step) in listOf("backup" to "backup", "access" to "permission:full_disk_access", "step:google" to "google")) {
            for (state in listOf("done", "skipped")) assertTrue(id, facts(view(mapOf(step to state))).isSolved(id))
            assertFalse(id, facts(view(mapOf(step to "unknown"))).isSolved(id))
            assertFalse(id, facts(null).isSolved(id))
            assertFalse(id, facts(view(mapOf(step to "done"))).copy(isOutOfReach = true).isSolved(id))
        }
        assertTrue(facts(view(), signal(Integration.State.Working)).isSolved("network:signal"))
        assertFalse(facts(view()).isSolved("network:signal"))
        // Its usage wasn't read: it may still be used up.
        assertFalse(facts(view(mapOf("ai" to "done"))).isSolved("memoryAI"))
        assertTrue(facts(view(mapOf("ai" to "done"), usedPercent = 40.0)).isSolved("memoryAI"))
        assertFalse(facts(view(mapOf("power" to "done", "google" to "unknown"))).isSolved("setup"))
        assertTrue(facts(view(mapOf("power" to "done"))).isSolved("setup"))
        assertFalse(facts(view()).isSolved("pendantFull"))
        assertTrue(facts(null).copy(isPendantFull = false).isSolved("pendantFull"))
    }

    @Test fun puttingOneAwayBringsTheNext() {
        val both = facts(view(mapOf("backup" to "broken", "power" to "needed"))).copy(isPendantFull = true)
        fun away(vararg ids: String) =
            both.needs(ids.fold(SettingsReminders()) { all, id -> all.putAway(id, SettingsReminders.Choice.Never, now, java.time.ZoneOffset.UTC) }, now)
        assertEquals(listOf("pendantFull"), away("backup").alerts.map { it.id })
        val none = away("backup", "pendantFull", "setup")
        assertTrue(none.alerts.isEmpty() && none.setup == null)
        assertEquals("Nothing to do now" to null, both.calm(none, isReading = false))
    }

    @Test fun aWayOutChangesOnlyItsOwnSetting() {
        val backup = SettingsAlert.BackupStopped.wayOut!!
        val switch = Setting(key = "backup", given = "x", section = "host", value = JsonPrimitive(true), isChanged = true)
        assertEquals(JsonPrimitive(false), backup.put(switch, switch.value, isOn = false))
        val sources = wireSettings().setting("sources")!!
        val held = sources.withOption(sources.value, "whatsapp", true)
        val out = SettingsAlert.SignedOut("whatsapp", "WhatsApp").wayOut!!
        val off = out.put(sources, held, isOn = false)
        assertEquals(held.items - JsonPrimitive("whatsapp"), off.items)
        assertEquals("Undo puts it back", held, out.put(sources, off, isOn = true))
    }

    @Test fun theNextStepIsSaidInASentence() {
        fun words(gain: String, reason: String? = null) = SetupProgress(0, listOf(ListedSetupStep("x", "Unlock", gain, macStep = "x", reason = reason))).nextWords
        assertEquals("Next: your memory survives.", words("Your memory survives"))
        assertEquals("Next: Life works at night.", words("Life works at night"))
        assertEquals("Unlock: It isn’t trusted yet.", words("x", "It isn’t trusted yet."))
        assertEquals("1 step left on this list", SetupProgress(0, listOf(ListedSetupStep("x", "Unlock", "a", macStep = "x"))).checklistWords)
        assertEquals(
            "2 steps left on this list",
            SetupProgress(0, listOf(ListedSetupStep("x", "Unlock", "a", macStep = "x"), ListedSetupStep("y", "Backup", "b", macStep = "y"))).checklistWords,
        )
        assertEquals("1 step left on this phone", SetupProgress.phoneWords(1))
        assertEquals("2 steps left on this phone", SetupProgress.phoneWords(2))
    }

    @Test fun unheardVoicesAlertOpensNewVoices() {
        val alert = facts(view()).copy(hasUnheardVoicesForADay = true).alerts().single()
        assertEquals(SettingsAlert.UnheardVoices, alert)
        assertEquals("Life couldn’t check some voices for a day.", alert.title)
        assertEquals(Landing.Page(SettingsPath.NewVoices), alert.landing)
        assertFalse(facts(view()).copy(hasUnheardVoicesForADay = true).isSolved(SettingsAlert.UnheardVoices.id))
        assertTrue(facts(view()).copy(hasUnheardVoicesForADay = false).isSolved(SettingsAlert.UnheardVoices.id))
    }

    @Test fun backupAlertUsesStepProblemAndReason() {
        val unchecked = ListedSetupStep(
            id = "backup", label = "Backup", gain = "Safe copy", state = ListedSetupStep.State.Broken,
            problem = "unchecked", reason = "The last backup was made, but checking it failed.",
        )
        assertEquals("Backup couldn’t be checked", SettingsAlert.BackupStopped.title(unchecked))
        assertEquals("The last backup was made, but checking it failed.", SettingsAlert.BackupStopped.line(null, null, unchecked) { "" })
        val full = ListedSetupStep(
            id = "backup", label = "Backup", gain = "Safe copy", state = ListedSetupStep.State.Broken,
            problem = "full", reason = "The disk for your backup is full.",
        )
        assertEquals("Backup stopped", SettingsAlert.BackupStopped.title(full))
        assertEquals("The disk for your backup is full.", SettingsAlert.BackupStopped.line(null, null, full) { "" })
        assertEquals("Backup stopped", SettingsAlert.BackupStopped.title(null))
        assertEquals("Nothing new is copied.", SettingsAlert.BackupStopped.line(null, null) { "" })
    }
}
