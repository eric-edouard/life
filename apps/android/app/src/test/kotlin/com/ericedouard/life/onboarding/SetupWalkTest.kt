package com.ericedouard.life.onboarding

import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.settings.Integration
import com.ericedouard.life.settings.ListedSetupStep
import com.ericedouard.life.settings.phone.MyConversationsNeeds
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Pure JVM port of iOS `SetupWalkTests.swift`. All data is synthetic. */
class SetupWalkTest {
    private val allIds = listOf(
        "power", "backup", "how_far_back", "agents", "google", "pendant", "transcription", "owner_voice", "messaging",
        "health", "notifications", "location",
    )
    private val allPhone = mapOf("health" to true, "notifications" to true, "location" to true, "interview" to true)

    private fun steps(
        changed: Map<String, ListedSetupStep.State> = emptyMap(),
        without: Set<String> = emptySet(),
    ): SetupWalk.StepList = SetupWalk.StepList.Steps(
        allIds.filter { it !in without }.map {
            ListedSetupStep(id = it, label = it, gain = it, state = changed[it] ?: ListedSetupStep.State.Done)
        },
    )

    private fun integration(
        id: String,
        state: String,
        setup: String? = null,
        isAllowed: Boolean = true,
        isUnread: Boolean = false,
    ): Integration {
        val group = if (id.startsWith("network:")) "messaging" else "sources"
        val setupField = setup?.let { ""","setup":"$it"""" }.orEmpty()
        val json = """{"id":"$id","name":"$id","icon":"x","privacy":"p","group":"$group","state":"$state","requirements":[{"kind":"permission","check":"full_disk_access","done":$isAllowed,"isUnread":$isUnread}]$setupField}"""
        return LifeAPI.json.decodeFromString(json)
    }

    private fun walk(
        list: SetupWalk.StepList,
        integrations: List<Integration>? = null,
        phone: Map<String, Boolean> = allPhone,
        hasPendantHere: Boolean = true,
        hasNoPendant: Boolean = false,
        myConversationsNeeds: MyConversationsNeeds? = null,
        hasCustomRecordingPrivacy: Boolean = false,
        hasAnsweredRecordingPrivacy: Boolean = false,
    ): SetupWalk {
        val known = listOf(
            integration("source:notes", "working"),
            integration("network:whatsapp", "working", setup = "connected"),
        )
        return SetupWalk(
            list = list,
            integrations = integrations ?: known,
            phone = phone,
            hasPendantHere = hasPendantHere,
            hasNoPendant = hasNoPendant,
            myConversationsNeeds = myConversationsNeeds,
            hasCustomRecordingPrivacy = hasCustomRecordingPrivacy,
            hasAnsweredRecordingPrivacy = hasAnsweredRecordingPrivacy,
        )
    }

    private fun open(walk: SetupWalk): List<SetupPage> =
        SetupPage.entries.filter { walk.standing(it) == SetupWalk.Standing.Open }

    /** The computer's password never leaves the phone it was typed on: a new one is asked for it, where he uses Unlock. */
    @Test fun unlockIsAskedForOnlyWhereItIsUsed() {
        val missing = walk(steps(), phone = allPhone + ("unlock" to false))
        assertEquals(listOf(SetupPage.Unlock), open(missing))
        assertEquals(SetupPage.Unlock, missing.next(after = SetupPage.Logins, later = emptySet()))
        assertNull(missing.next(after = SetupPage.Logins, later = setOf(SetupPage.Unlock)))
        assertEquals(SetupWalk.Standing.Lit, walk(steps(), phone = allPhone + ("unlock" to true)).standing(SetupPage.Unlock))
        // Its switch off, Windows, no biometrics, or not read yet.
        assertEquals(SetupWalk.Standing.Absent, walk(steps()).standing(SetupPage.Unlock))
    }

    @Test fun thePhonesOwnPagesKeepTheirOrder() {
        assertEquals(SetupPage.entries.indexOf(SetupPage.Logins) + 1, SetupPage.entries.indexOf(SetupPage.Unlock))
        assertEquals(SetupPage.entries.indexOf(SetupPage.Voice) + 1, SetupPage.entries.indexOf(SetupPage.RecordingPrivacy))
        assertEquals(SetupPage.entries.indexOf(SetupPage.RecordingPrivacy) + 1, SetupPage.entries.indexOf(SetupPage.Logins))
    }

    @Test fun recordingPrivacyOpensOnlyAfterVoiceIsTaughtWhenComputerSupportsItAndDefaultsStand() {
        // Eligible: Voice lit, myConversationsNeeds == nothing, defaults untouched.
        val ready = walk(steps(), myConversationsNeeds = MyConversationsNeeds.Nothing)
        assertEquals(SetupWalk.Standing.Open, ready.standing(SetupPage.RecordingPrivacy))
        assertEquals(SetupPage.RecordingPrivacy, ready.next(after = SetupPage.Voice, later = emptySet()))

        // Skipping moves past it without touching state.
        assertNull(ready.next(after = SetupPage.Voice, later = setOf(SetupPage.RecordingPrivacy)))

        // Blocked when computer lacks local speech, voice not taught, or unknown/absent.
        for (needs in listOf(MyConversationsNeeds.LocalSpeech, MyConversationsNeeds.OwnerVoice, null)) {
            assertEquals(
                "needs=$needs",
                SetupWalk.Standing.Absent,
                walk(steps(), myConversationsNeeds = needs).standing(SetupPage.RecordingPrivacy),
            )
        }

        // Not shown before owner's voice is taught.
        for (voiceState in listOf(ListedSetupStep.State.Needed, ListedSetupStep.State.Skipped, ListedSetupStep.State.Unknown)) {
            assertEquals(
                "voice=$voiceState",
                SetupWalk.Standing.Absent,
                walk(steps(mapOf("owner_voice" to voiceState)), myConversationsNeeds = MyConversationsNeeds.Nothing)
                    .standing(SetupPage.RecordingPrivacy),
            )
        }

        // Not shown when a choice already differs from defaults or was answered in this walk.
        assertEquals(
            SetupWalk.Standing.Lit,
            walk(steps(), myConversationsNeeds = MyConversationsNeeds.Nothing, hasCustomRecordingPrivacy = true)
                .standing(SetupPage.RecordingPrivacy),
        )
        assertEquals(
            SetupWalk.Standing.Lit,
            walk(steps(), myConversationsNeeds = MyConversationsNeeds.Nothing, hasAnsweredRecordingPrivacy = true)
                .standing(SetupPage.RecordingPrivacy),
        )
    }

    @Test fun loginsStepSitsRightAfterRecordingPrivacyAndSkipsCleanly() {
        val openLogins = walk(
            steps(),
            phone = mapOf("health" to true, "notifications" to true, "location" to true, "logins" to false),
            myConversationsNeeds = MyConversationsNeeds.Nothing,
            hasAnsweredRecordingPrivacy = true,
        )
        assertEquals(SetupWalk.Standing.Open, openLogins.standing(SetupPage.Logins))
        assertEquals(SetupPage.Logins, openLogins.next(after = SetupPage.RecordingPrivacy, later = emptySet()))
        assertNull(openLogins.next(after = SetupPage.RecordingPrivacy, later = setOf(SetupPage.Logins)))
        assertTrue(SetupPage.Logins in openLogins.phoneDayPages)

        val savedLogins = walk(
            steps(),
            phone = mapOf("health" to true, "notifications" to true, "location" to true, "logins" to true),
        )
        assertEquals(SetupWalk.Standing.Lit, savedLogins.standing(SetupPage.Logins))
    }

    @Test fun nothingDoneAtTheComputerIsAskedAgain() {
        assertTrue(open(walk(steps())).isEmpty())
        assertNull(walk(steps()).next(after = null, later = emptySet()))
    }

    @Test fun eachStepOfTheComputersOpensItsOnePage() {
        val pairs = listOf(
            "power" to SetupPage.Awake,
            "backup" to SetupPage.Backup,
            "how_far_back" to SetupPage.Past,
            "agents" to SetupPage.Answers,
            "google" to SetupPage.Google,
            "transcription" to SetupPage.Voice,
            "owner_voice" to SetupPage.Voice,
        )
        for ((id, page) in pairs) {
            for (state in listOf(ListedSetupStep.State.Needed, ListedSetupStep.State.Waiting, ListedSetupStep.State.Broken)) {
                assertEquals("$id/$state", listOf(page), open(walk(steps(mapOf(id to state)))))
            }
            assertTrue(open(walk(steps(mapOf(id to ListedSetupStep.State.Skipped)))).isEmpty())
            assertTrue(open(walk(steps(mapOf(id to ListedSetupStep.State.Unknown)))).isEmpty())
            assertTrue(open(walk(steps(without = setOf(id)))).isEmpty())
        }
    }

    @Test fun aVoiceIsKnownOnlyOnceItWasRead() {
        assertEquals(SetupWalk.Standing.Lit, walk(steps()).standing(SetupPage.Voice))
        assertEquals(SetupWalk.Standing.Skipped, walk(steps(mapOf("owner_voice" to ListedSetupStep.State.Skipped))).standing(SetupPage.Voice))
        assertEquals(SetupWalk.Standing.Absent, walk(steps(mapOf("owner_voice" to ListedSetupStep.State.Unknown))).standing(SetupPage.Voice))
        assertEquals(SetupWalk.Standing.Absent, walk(steps(without = setOf("owner_voice"))).standing(SetupPage.Voice))
    }

    @Test fun thePhonesOwnPagesFollowThePhoneAlone() {
        val pairs = listOf(
            "health" to SetupPage.Health,
            "notifications" to SetupPage.Notifications,
            "location" to SetupPage.Place,
            "interview" to SetupPage.Plate,
        )
        for ((id, page) in pairs) {
            val missing = allPhone.toMutableMap().apply { put(id, false) }
            assertEquals(listOf(page), open(walk(steps(), phone = missing)))
            if (page != SetupPage.Plate) {
                val declined = walk(steps(mapOf(id to ListedSetupStep.State.Skipped)), phone = missing)
                assertFalse(page in open(declined))
            }
            val unknown = allPhone.toMutableMap().apply { remove(id) }
            assertTrue("$id can't be told: not asked", open(walk(steps(), phone = unknown)).isEmpty())
        }
    }

    @Test fun aPendantPairedToAnotherPhoneIsOfferedHere() {
        val undecided = walk(steps(), hasPendantHere = false)
        assertEquals(listOf(SetupPage.Pendant), open(undecided))
        assertEquals(SetupWalk.Standing.Absent, undecided.standing(SetupPage.Voice))

        val skipped = walk(steps(mapOf("pendant" to ListedSetupStep.State.Skipped)), hasPendantHere = false)
        assertTrue(open(skipped).isEmpty())
        assertEquals(SetupWalk.Standing.Skipped, skipped.standing(SetupPage.Pendant))
        assertEquals(SetupWalk.Standing.Absent, skipped.standing(SetupPage.Voice))

        val none = walk(steps(mapOf("owner_voice" to ListedSetupStep.State.Needed)), hasPendantHere = false, hasNoPendant = true)
        assertTrue(open(none).isEmpty())
        assertEquals(SetupWalk.Standing.Absent, none.standing(SetupPage.Pendant))
        assertEquals(SetupWalk.Standing.Absent, none.standing(SetupPage.Voice))
        assertFalse(SetupPage.Pendant in none.dayPages)
        assertFalse(SetupPage.Voice in none.dayPages)
    }

    @Test fun telegramFollowsWhatTheComputerSaysOfIt() {
        fun pages(setup: String?): SetupWalk = walk(
            steps(mapOf("messaging" to ListedSetupStep.State.Needed)),
            listOf(integration("source:notes", "working"), integration("network:telegram", "off", setup = setup)),
        )
        for (begun in listOf("finish", "sign_in_again", "needs_keys", "offered")) {
            assertEquals(begun, SetupWalk.Standing.Open, pages(begun).standing(SetupPage.Chats))
        }
        assertEquals(SetupWalk.Standing.Lit, pages("connected").standing(SetupPage.Chats))
        assertEquals(SetupWalk.Standing.Skipped, pages("off").standing(SetupPage.Chats))
        assertTrue(pages(null).chatApps.isEmpty())
        assertEquals(SetupWalk.Standing.Absent, pages(null).standing(SetupPage.Chats))
        assertEquals(SetupWalk.Standing.Absent, pages("unknown").standing(SetupPage.Chats))
    }

    @Test fun anAppBegunAtTheComputerComesFirstEvenBesideAConnectedOne() {
        val apps = listOf(
            integration("network:whatsapp", "working", setup = "connected"),
            integration("network:line", "off", setup = "offered"),
            integration("network:telegram", "off", setup = "finish"),
        )
        val result = walk(steps(), apps + integration("source:notes", "working"))
        assertEquals(SetupWalk.Standing.Open, result.standing(SetupPage.Chats))
        assertEquals(listOf("network:telegram", "network:whatsapp", "network:line"), result.chatApps.map { it.id })
    }

    // Regression case: setup-reads-nothing.
    @Test fun aDayPickedWithNothingToReadStillAsks() {
        val off = listOf(integration("source:notes", "off"), integration("source:imessage", "off"))
        assertEquals(SetupWalk.Standing.Open, walk(steps(), off).standing(SetupPage.Past))
        assertEquals(listOf("source:notes", "source:imessage"), walk(steps(), off).offeredSources.map { it.id })
        val one = listOf(integration("source:notes", "connecting"), integration("source:imessage", "off"))
        assertEquals(SetupWalk.Standing.Lit, walk(steps(), one).standing(SetupPage.Past))
        assertEquals(SetupWalk.Standing.Lit, walk(steps(), listOf(integration("source:notes", "off", isAllowed = false))).standing(SetupPage.Past))
        val unread = listOf(integration("source:notes", "off", isAllowed = false, isUnread = true))
        assertEquals(emptyList<Integration>(), walk(steps(), unread).offeredSources)
    }

    @Test fun anUnreadListDoesNotBlockPhoneSetup() {
        val facts = allPhone.toMutableMap().apply { put("health", false) }
        val unread = SetupWalk(list = SetupWalk.StepList.Unread, phone = facts, hasPendantHere = true)
        assertEquals(listOf(SetupPage.Health), open(unread))
        assertEquals(SetupPage.Health, unread.next(null, emptySet()))
        assertNull(unread.next(null, setOf(SetupPage.Health)))
    }

    @Test fun theNextPageIsTheNextOfTheDayAndLaterIsNotAskedAgain() {
        val facts = allPhone.toMutableMap().apply { put("health", false) }
        val current = walk(steps(mapOf("backup" to ListedSetupStep.State.Needed, "google" to ListedSetupStep.State.Needed)), phone = facts)
        assertEquals(SetupPage.Health, current.next(null, emptySet()))
        for (host in listOf(SetupPage.Backup, SetupPage.Past, SetupPage.Google, SetupPage.Chats)) {
            assertTrue(host in current.dayPages)
            assertFalse(host in current.phoneDayPages)
            assertEquals(SetupPage.Health, current.resume(host, emptySet()))
            assertEquals(SetupPage.Health, current.next(host, emptySet()))
            assertNull(current.next(host, setOf(SetupPage.Health)))
        }
        val elsewhere = current.copy(hasPendantHere = false, hasPendantElsewhere = true)
        assertFalse(SetupPage.Voice in elsewhere.dayPages)
        assertFalse(SetupPage.RecordingPrivacy in elsewhere.dayPages)
    }

    @Test fun theComputersMomentsAreStatusOnly() {
        val done = walk(steps())
        assertTrue(listOf(SetupPage.Awake, SetupPage.Backup, SetupPage.Google, SetupPage.Chats).all { it in done.dayPages })
        assertTrue(done.phoneDayPages.all { it.isPhonePage })
        // SetupScreen leaves the interview to the thread after the walk.
        val unread = SetupWalk(list = SetupWalk.StepList.Unread, phone = allPhone - "interview")
        assertTrue(unread.dayPages.all { it.isPhonePage })
    }

    @Test fun anInterruptedWalkResumesOnAPhonePageStillToDo() {
        val facts = allPhone + mapOf("health" to false, "location" to false)
        val current = walk(steps(mapOf("backup" to ListedSetupStep.State.Needed)), phone = facts)
        assertEquals(SetupPage.Place, current.resume(SetupPage.Place, emptySet()))
        assertEquals(SetupPage.Health, current.resume(SetupPage.Place, setOf(SetupPage.Place)))
        assertEquals(SetupPage.Health, current.resume(SetupPage.Backup, emptySet()))
        assertNull(walk(steps()).resume(SetupPage.Health, emptySet()))
    }

    @Test fun lightsDetectsOpenToLitTransition() {
        val before = walk(steps(mapOf("backup" to ListedSetupStep.State.Needed)))
        val after = walk(steps())
        assertTrue(after.lights(SetupPage.Backup, since = before))
        assertFalse(after.lights(SetupPage.Awake, since = before))
        assertFalse(before.lights(SetupPage.Backup, since = before))
    }
}
