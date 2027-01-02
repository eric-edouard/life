package com.ericedouard.life.update

import com.ericedouard.life.FakePreferences
import com.ericedouard.life.connector.FakeLife
import com.ericedouard.life.update.HostUpdate.Action
import com.ericedouard.life.update.HostUpdate.Phase
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.connector.MCPClient
import com.ericedouard.life.settings.SettingsFacts
import com.ericedouard.life.settings.SettingsModel
import com.ericedouard.life.settings.SettingsReminders
import com.ericedouard.life.settings.hub.homeTitle
import com.ericedouard.life.settings.hub.readHome
import com.ericedouard.life.settings.settingsOf
import com.ericedouard.life.update.HostUpdates.Next
import com.ericedouard.life.update.HostUpdates.Silence
import com.ericedouard.life.update.HostUpdates.Step
import java.io.File
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.yield
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The computer's update followed from the phone, by the cases of the iPhone's `HostUpdatesTests`. */
class HostUpdatesTest {
    private val offerId = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee"
    private val prefs = FakePreferences()
    private var pairing: String? = "home"
    private var offered: String? = null
    private var clock = 0L
    /** What the computer says to a read, and to his answer; null: nothing. */
    private var read: suspend () -> HostUpdateReply? = { null }
    private var reply: suspend () -> HostUpdateReply? = { HostUpdateReply.Received }
    private val sent = mutableListOf<String>()

    private fun started() = HostUpdates(prefs, { pairing }, { offered }, { clock }, pause = {}) { _, answer ->
        (if (answer == null) read() else { sent += answer; reply() }) ?: throw LifeError.Unreachable
    }

    private val updates = started()

    private fun status(phase: String, current: String = "1.0.0", more: String = "", platform: String = "windows") = HostUpdate.of(
        """{"platform":"$platform","phase":"$phase","current":"$current","target":"2.0.0","offerId":"$offerId"${if (more.isEmpty()) "" else ",$more"}}""",
    )!!

    private suspend fun HostUpdates.hear(status: HostUpdate, fit: VersionFit = VersionFit.Fits) = hear(HostUpdateReply.Status(status, fit))
    private suspend fun HostUpdates.hear(what: HostUpdateReply?) {
        read = { what }
        refresh()
    }

    private fun HostUpdates.says(hasNetwork: Boolean = true, areChecksOn: Boolean? = true) = words(hasNetwork, areChecksOn, offered)

    /** Settings' first page over reads where all is well but, perhaps, the update. */
    private fun homeTitle(isReading: Boolean): String? {
        val view = settingsOf(
            """{"sections":[],"settings":[],"macSteps":[],"setupSteps":[],"aiOverview":{"memory":{"provider":"Claude"},"askLife":{"effective":"Work"},"agents":{"effective":"Work"}}}""",
        )
        val facts = SettingsFacts(view, emptyList())
        return facts.homeTitle(facts.needs(SettingsReminders(), clock), isReading, updates)?.first
    }

    @Test fun allGoodWaitsForAFailedUpdateThatAnswersLate() = runBlocking {
        val answer = CompletableDeferred<HostUpdateReply>()
        read = { answer.await() }
        var isReading = true
        val reading = launch {
            readHome(SettingsModel({ null }, this), updates)
            isReading = false
        }
        yield()
        assertEquals("One moment", homeTitle(isReading))
        answer.complete(HostUpdateReply.Status(status("failed")))
        reading.join()
        assertNull(homeTitle(isReading))
    }

    @Test fun anUpdateThatCannotBeReadIsNeverAllGood() = runBlocking {
        repeat(3) {
            updates.hear(null as HostUpdateReply?)
            assertEquals("Unknown right now", homeTitle(isReading = false))
            clock += 60_000
        }
        // A phone paired by typed code is refused, which is an answer.
        updates.hear(HostUpdateReply.Unavailable)
        assertEquals("All good", homeTitle(isReading = false))
    }

    @Test fun anOfferDownloadedAheadSaysSoAndStillWaitsForHisChoice() = runBlocking {
        updates.hear(status("available"))
        assertEquals("Your computer downloads it, then Life restarts there.", updates.says().detail)
        updates.hear(status("available", more = """"downloaded":true"""))
        assertEquals("Already downloaded. Life restarts on your computer to install it.", updates.says().detail)
        assertTrue(updates.canAccept)
        assertTrue(sent.isEmpty())
    }

    @Test fun anUpdateHeStartedIsSentOnceAndStaysUntilTheComputerProvesIt() = runBlocking {
        val offer = status("available")
        updates.hear(offer)
        assertTrue(updates.canAccept)
        // The answer to his tap is lost: it may have it, so nothing is sent again.
        reply = { null }
        updates.choose(Action.Update, offer)
        updates.choose(Action.Update, offer)
        assertEquals(listOf("""{"action":"update","offerId":"$offerId"}"""), sent)
        assertFalse(updates.canAccept)
        assertTrue(updates.isUnderWay)

        val reopened = started()
        // A computer that starts has nothing to say yet.
        for (seconds in listOf(0, 100)) {
            clock = seconds * 1_000L
            reopened.hear(HostUpdateReply.Inactive())
            assertTrue(reopened.isUnderWay)
        }
        for (phase in listOf("current", "checking")) {
            reopened.hear(status(phase, "2.0.0"))
            assertTrue(phase, reopened.isUnderWay)
        }
        reopened.hear(status("updated", "2.0.0"))
        assertFalse(reopened.isUnderWay)
        assertEquals("Life is updated", reopened.says().headline)
        assertFalse(started().also { it.hear(HostUpdateReply.Inactive()) }.isUnderWay)
        assertEquals(1, sent.size)
    }

    @Test fun afterTenMinutesWhatTheComputerSaysStands() = runBlocking {
        for (then in listOf(HostUpdateReply.Status(status("available")), HostUpdateReply.Status(status("current", "2.0.0")), HostUpdateReply.Inactive())) {
            clock = 0
            val updates = started()
            val offer = status("available")
            updates.hear(offer)
            reply = { null }
            updates.choose(Action.Update, offer)
            clock = 599_000
            updates.hear(then)
            assertTrue("$then", updates.isUnderWay)
            // Still downloading, however long it takes.
            clock = 601_000
            updates.hear(status("downloading"))
            assertTrue(updates.isUnderWay)
            updates.hear(then)
            assertFalse("$then", updates.isUnderWay)
        }
    }

    @Test fun laterKeepsTheOfferAndARollbackEndsTheUpdate() = runBlocking {
        val offer = status("available")
        updates.hear(offer)
        updates.choose(Action.Later, offer)
        assertFalse("gone at his tap, before the computer shows it", updates.canAccept || updates.computerHasUpdate)
        assertEquals("Your choice is saved", updates.says().headline)
        val quiet = status("available", more = """"deferred":true""")
        updates.hear(quiet)
        assertTrue(updates.canAccept)
        updates.choose(Action.Update, quiet)
        // Another version came back: not the one he started.
        updates.hear(status("rolledBack", "3.0.0"))
        assertTrue(updates.isUnderWay)
        updates.hear(status("rolledBack"))
        assertTrue(updates.hasFailed)
        assertNull(updates.status!!.offer)
        assertEquals("Open Life on your computer", updates.says().headline)
    }

    private val again = "bbbbbbbb-bbbb-4ccc-8ddd-eeeeeeeeeeee"

    private fun failure(recoveryOffer: String = offerId) =
        status("rolledBack", more = """"capabilities":["check","retry","skip"],"recoveryOfferId":"$recoveryOffer"""")

    @Test fun tryAgainIsUnderWayUntilAnotherFailureComes() = runBlocking {
        for (receipt in listOf(HostUpdateReply.Received, null)) {
            clock = 0
            sent.clear()
            val updates = started()
            val failed = failure()
            updates.hear(failed)
            reply = { receipt }
            updates.choose(Action.Retry, failed)
            // The computer has not read his answer yet, and says the same failure again; a restart of the app changes nothing.
            for (follower in listOf(updates, started())) {
                clock += 5_000
                follower.hear(failed)
                assertTrue("$receipt", follower.isUnderWay)
                assertFalse("$receipt", follower.hasFailed || follower.allows(Action.Retry, failed))
                assertEquals("Waiting for confirmation…", follower.says().detail)
            }
            updates.choose(Action.Retry, failed)
            assertEquals(1, sent.size)
            updates.hear(status("downloading"))
            updates.hear(failure(again))
            assertTrue("$receipt", updates.hasFailed && updates.allows(Action.Retry, failure(again)))
        }
    }

    @Test fun aFailureHeSkippedIsNotOfferedAgain() = runBlocking {
        val failed = failure()
        updates.hear(failed)
        updates.choose(Action.Skip, failed)
        updates.hear(failed)
        assertFalse(updates.hasFailed || updates.allows(Action.Skip, failed) || updates.allows(Action.Retry, failed))
        assertEquals("Your choice is saved", updates.says().headline)
        // The computer never took it: it is offered again.
        clock = 30_000
        updates.hear(failed)
        assertTrue(updates.hasFailed && updates.allows(Action.Skip, failed))
    }

    @Test fun anAnswerThatNeverLeftThePhoneStartsNothing() = runBlocking {
        val offer = status("available")
        for (error in listOf(LifeError.KeyUnusable, LifeError.UnknownPhone, LifeError.NotPaired, LifeError.Failed("Not sent.", hasGone = false))) {
            updates.hear(offer)
            reply = { throw error }
            updates.choose(Action.Update, offer)
            assertTrue("$error", updates.canAccept)
            assertEquals("he is told why", error.reason, updates.notice)
            assertFalse("$error", started().also { it.hear(offer) }.isUnderWay)
        }
    }

    @Test fun aClockMovedBackHidesNoUpdate() = runBlocking {
        clock = 1_000_000
        val offer = status("available")
        updates.hear(offer)
        updates.choose(Action.Update, offer)
        clock = 0
        updates.hear(offer)
        assertTrue(updates.canAccept)
    }

    @Test fun leavingThePageSaysNothingOfTheComputer() = runBlocking {
        updates.hear(status("available"))
        read = {
            try { CompletableDeferred<Unit>().await() } catch (_: CancellationException) {}
            null
        }
        val look = launch { updates.refresh() }
        yield()
        look.cancelAndJoin()
        assertNull(updates.silentFor)
        assertTrue(updates.canAccept)
    }

    @Test fun theComputerIsAskedOftenOnlyWhileSomethingMoves() = runBlocking {
        /** When it was asked in the two minutes after the page opened, in seconds. */
        suspend fun asked(says: suspend (Long) -> HostUpdateReply?): List<Long> = coroutineScope {
            clock = 0
            val times = mutableListOf<Long>()
            val updates = HostUpdates(FakePreferences(), { pairing }, { null }, { clock }, pause = {
                clock += it
                if (clock > 120_000) throw CancellationException()
            }) { _, _ ->
                times += clock / 1_000
                says(clock) ?: throw LifeError.Unreachable
            }
            launch { updates.follow() }.join()
            times
        }
        assertEquals(listOf(0L, 60L, 120L), asked { HostUpdateReply.Status(status("current")) })
        assertEquals((0L..120L step 15).toList(), asked { HostUpdateReply.Status(status("desktop")) })
        assertEquals((0L..120L step 5).toList(), asked { HostUpdateReply.Status(status("downloading")) })
        assertEquals((0L..120L step 5).toList(), asked { null })
        assertEquals(listOf(0L, 5L, 65L), asked { if (it == 0L) null else HostUpdateReply.Status(status("available")) })
    }

    @Test fun anOldOfferOrAnOldPairingNeverActs() = runBlocking {
        val offer = status("available")
        updates.hear(offer)
        reply = { HostUpdateReply.Stale }
        updates.choose(Action.Update, offer)
        assertFalse(updates.isUnderWay || updates.canAccept)
        assertEquals("This update is no longer available. Checking again…", updates.notice)

        // The pairing ends while the computer answers.
        read = { updates.forget(); HostUpdateReply.Status(offer) }
        updates.refresh()
        assertNull(updates.status)

        updates.hear(offer)
        sent.clear()
        pairing = "another"
        updates.choose(Action.Update, offer)
        assertEquals(emptyList<String>(), sent)
        // What the last computer was doing says nothing of this one.
        updates.hear(HostUpdateReply.Inactive())
        assertNull(updates.version)
    }

    @Test fun aReadBegunBeforeHisTapSaysNothingAfterIt() = runBlocking {
        val offer = status("available")
        updates.hear(offer)
        val comes = CompletableDeferred<Unit>()
        read = { comes.await(); HostUpdateReply.Status(offer) }
        val late = launch { updates.refresh() }
        yield()
        updates.choose(Action.Later, offer)
        comes.complete(Unit)
        late.join()
        assertFalse(updates.canAccept)
    }

    @Test fun anOlderPhoneCanStillCheckAndAcceptOnlyALiveComputerOffer() = runBlocking {
        offered = "0.19.0"
        val current = status("current", more = """"capabilities":["check"]""")
        updates.hear(current, VersionFit.PhoneTooOld)
        assertTrue(updates.isPhonesTurn)
        assertEquals(ComputerChoices.Check, updates.computerChoices)
        updates.check()
        assertEquals(listOf(current.answer(Action.Check)), sent)
        val offer = status("available")
        updates.hear(offer, VersionFit.PhoneTooOld)
        assertEquals(ComputerChoices.Offer, updates.computerChoices)
        updates.choose(Action.Update, current)
        assertEquals(1, sent.size)
        updates.choose(Action.Update, offer)
        assertEquals(offer.answer(Action.Update), sent.last())
    }

    @Test fun theComputerGoesFirstUnlessItNeedsANewerPhone() = runBlocking {
        offered = "0.19.0"
        updates.hear(status("available"))
        assertEquals(Next.ComputerFirst, updates.next)
        assertEquals("Step 1 of 2" to "Life 2.0.0 is ready", updates.turnOfTwo to updates.says().headline)
        updates.hear(status("available"), VersionFit.PhoneTooOld)
        assertEquals(Next.PhoneFirst, updates.next)
        assertEquals("Updates for both devices", updates.says().headline)
        updates.hear(status("updated", "2.0.0"))
        assertEquals("Step 2 of 2" to "Your computer is done", updates.turnOfTwo to updates.says().headline)

        offered = null
        updates.hear(HostUpdateReply.Inactive(VersionFit.PhoneTooOld))
        assertEquals(Next.Phone, updates.next)
        assertTrue("no newer app is known, so none is promised", "doesn’t know of a newer one" in updates.says().detail)
        updates.hear(HostUpdateReply.Inactive(VersionFit.ComputerTooOld))
        assertEquals(Next.Computer, updates.next)
        assertEquals("Open Life on your computer to update it.", updates.says().detail)
    }

    @Test fun oneRowForBothDevicesWhileThereIsSomethingToSee() = runBlocking {
        updates.hear(status("current"))
        assertFalse(updates.hasRow)
        updates.hear(status("available"))
        assertTrue(updates.hasRow)
        assertEquals("On your computer", updates.rowDetail(updates.says().headline))
        offered = "0.19.0"
        assertFalse("the computer goes first", updates.isPhonesTurn)
        assertEquals("Step 1 of 2", updates.rowDetail(updates.says().headline))
        updates.hear(status("updated", "2.0.0"))
        assertTrue(updates.isPhonesTurn)
        offered = null
        updates.hear(status("available", more = """"deferred":true"""))
        assertFalse("put off", updates.hasRow)
        for (phase in listOf("desktop", "downloading", "waiting", "installing", "checking", "rolledBack")) {
            updates.hear(status(phase))
            assertTrue(phase, updates.hasRow)
        }
        updates.hear(HostUpdateReply.Inactive(VersionFit.ComputerTooOld))
        assertTrue(updates.hasRow)
        updates.forget()
        assertFalse(updates.hasRow)
    }

    @Test fun thePhonesFileIsNeverHiddenByAnUpdateThatFailed() = runBlocking {
        offered = "0.19.0"
        for (phase in listOf("rolledBack", "failed", "manual")) for (fit in listOf(VersionFit.Fits, VersionFit.PhoneTooOld)) {
            updates.hear(status(phase), fit)
            assertTrue("$phase $fit", updates.isPhonesTurn)
            assertTrue("the failure keeps its row", updates.hasRow && updates.hasFailed)
            assertEquals("On your computer", updates.rowDetail("The update stopped"))
        }
    }

    @Test fun thePhonesFileIsNeverHiddenByAnUpdateHePutOff() = runBlocking {
        offered = "0.19.0"
        updates.hear(status("available", more = """"deferred":true"""))
        assertTrue(updates.isPhonesTurn)
        assertEquals("Update Life on this phone", updates.says().headline)
        assertTrue("the computer's stays his to accept", updates.canAccept)
    }

    @Test fun aPhoneTooOldGoesFirst() = runBlocking {
        offered = "0.19.0"
        for (phase in listOf("available", "desktop", "current")) {
            updates.hear(status(phase), VersionFit.PhoneTooOld)
            assertTrue(phase, updates.isPhonesTurn)
        }
    }

    @Test fun anUpdateOverTenMinutesStillSaysItEnded() = runBlocking {
        val offer = status("available")
        updates.hear(offer)
        updates.choose(Action.Update, offer)
        clock = 700_000
        updates.hear(status("installing"))
        updates.hear(status("updated", "2.0.0"))
        assertTrue(updates.hasRow)
        assertFalse(updates.isUnderWay)
    }

    @Test fun aClockMovedBackDuringASilenceCountsAnew() = runBlocking {
        updates.hear(status("current"))
        clock = 1_000_000
        updates.hear(null)
        clock = 0
        updates.hear(null)
        clock = 90_000
        updates.hear(null)
        assertEquals(90_000L, updates.silentFor)
    }

    @Test fun anUpdateHeStartedKeepsItsRowUntilHeSawHowItEnded() = runBlocking {
        val offer = status("available")
        updates.hear(offer)
        updates.choose(Action.Update, offer)
        updates.hear(status("updated", "2.0.0"))
        updates.hear(status("updated", "2.0.0"))
        assertTrue(updates.hasRow)
        updates.seen()
        assertFalse(updates.hasRow)
        // One started at the computer says nothing here.
        assertFalse(started().also { it.hear(status("updated", "2.0.0")) }.hasRow)
    }

    @Test fun theSpokenRangeSaysWhichIsTooOld() {
        for ((range, fit) in listOf(
            "1-1" to VersionFit.ComputerTooOld, "4-5" to VersionFit.PhoneTooOld, "1-2" to VersionFit.Fits, "2-3" to VersionFit.Fits,
            null to VersionFit.Unknown, "0-1" to VersionFit.Unknown, "4-2" to VersionFit.Unknown, "1" to VersionFit.Unknown, "1-2, 4-5" to VersionFit.Unknown,
        )) assertEquals("$range", fit, VersionFit.of(range, spoken = 2))
    }

    @Test fun aRestartIsNoOutage() = runBlocking {
        val failed = HostUpdate.of(
            """{"platform":"mac","phase":"rolledBack","current":"0.14.0","target":"0.15.0","dataState":"restored",
            "capabilities":["check","retry","skip"],"recoveryOfferId":"$offerId"}""",
        )!!
        updates.hear(failed)
        assertTrue(listOf(Action.Retry, Action.Skip, Action.Check).all { updates.allows(it, failed) })
        assertEquals(UpdateWords("The update didn’t work", "Life put version 0.14.0 back. Your data is safe."), updates.says())
        updates.choose(Action.Retry, failed)
        for ((seconds, silence, headline) in listOf(
            Triple(0, Silence.Restarting, "Updating your computer"), Triple(5, Silence.Restarting, "Updating your computer"),
            Triple(40, Silence.Reconnecting, "Updating your computer"), Triple(120, Silence.Long, "Updating your computer"),
            Triple(200, Silence.Long, "Still updating"), Triple(700, Silence.Endless, "Your computer hasn’t come back"),
        )) {
            clock = seconds * 1_000L
            updates.hear(null)
            assertEquals("$seconds", silence, updates.silence)
            assertEquals("$seconds", headline, updates.says().headline)
        }
        assertEquals("Your phone is offline", updates.says(hasNetwork = false).headline)
        assertEquals(1, sent.size)
    }

    @Test fun onlyTheComputersOwnWordSaysUpToDate() = runBlocking {
        updates.hear(HostUpdateReply.Inactive())
        assertFalse(updates.isUpToDate)
        assertEquals("Checks for updates are off", updates.says(areChecksOn = false).headline)
        assertNull(updates.summary)

        fun checked(at: Int) = HostUpdate.of("""{"platform":"mac","phase":"current","current":"1.0.0","capabilities":["check"],"lastCheckedAt":$at}""")!!
        updates.hear(checked(1_000))
        assertTrue(updates.isUpToDate)
        // It looks, and says so a moment later.
        var reads = 0
        read = { HostUpdateReply.Status(checked(if (++reads >= 2) 2_000 else 1_000)) }
        updates.check()
        assertEquals(2, reads)
        assertTrue(updates.isUpToDate)
        // It never says it looked.
        read = { HostUpdateReply.Status(checked(2_000)) }
        updates.check()
        assertFalse(updates.isUpToDate || updates.isLooking)
        assertEquals("Couldn’t check for updates", updates.says().headline)
        assertEquals(List(2) { """{"action":"check"}""" }, sent)
        updates.hear(null)
        assertFalse(updates.isUpToDate)
    }

    @Test fun aPhoneTheComputerRefusesIsToldHowToFollow() = runBlocking {
        updates.hear(HostUpdateReply.Unavailable)
        assertEquals("Updates don’t show on this phone", updates.says().headline)
        updates.hear(null)
        clock = 20_000
        updates.hear(null)
        assertEquals("Your computer isn’t answering", updates.says().headline)
    }

    @Test fun theStepFollowsWhatTheComputerSaid() = runBlocking {
        for ((phase, stage, step) in listOf(
            Triple("downloading", null, Step.Download), Triple("waiting", "preparing", Step.Download), Triple("waiting", null, Step.Install),
            Triple("installing", null, Step.Install), Triple("checking", "preparing", Step.Data), Triple("checking", "backingUp", Step.Data),
            Triple("checking", "migrating", Step.Data), Triple("checking", "verifying", Step.Check), Triple("checking", null, Step.Check),
            Triple("checking", "restarting", null), Triple("checking", "recovering", null), Triple("current", null, null),
            Triple("available", null, null), Triple("desktop", null, null), Triple("updated", null, null), Triple("failed", null, null),
            Triple("rolledBack", null, null), Triple("manual", null, null),
        )) {
            updates.hear(status(phase, more = stage?.let { """"stage":"$it"""" }.orEmpty(), platform = "mac"))
            assertEquals("$phase $stage", step, updates.step)
            assertEquals(phase == "waiting" && stage == null, updates.waitsForClick)
            assertEquals(phase == "desktop", updates.isAcceptedThere)
            val says = updates.says()
            assertFalse("$phase $stage: $says", "null" in says.headline || "null" in says.detail || "%" in says.detail)
        }
    }

    /** update-wait-hid-its-reason (30 Dec 2026): before the download, the wait claimed the update was downloaded. */
    @Test fun aWaitingUpdateSaysWhatItWaitsFor() = runBlocking {
        fun more(stage: String?, reason: String?) =
            listOfNotNull(stage?.let { """"stage":"$it"""" }, reason?.let { """"reason":"$it"""" }, """"stageAt":1000000""").joinToString(",")
        for ((stage, reason, minutes, line) in listOf(
            Wait("preparing", null, 0, "Getting ready."),
            Wait("preparing", "nightly", 0, "Life is updating your memory first, then the update starts."),
            Wait("preparing", "nightly", 28, "It is updating your memory. The update has waited 28 minutes and goes in right after."),
            Wait("preparing", "recoveryKey", 28, "Save your recovery key on your computer first."),
            Wait(null, "import", 0, "Downloaded. Life is bringing in your older messages first, then it restarts by itself."),
            Wait(null, "voice", 5, "It is finishing with a recording. The update has waited 5 minutes and goes in right after."),
        )) {
            updates.hear(status("waiting", more = more(stage, reason)))
            assertEquals(line, updates.words(true, true, null, nowMillis = 1_000_000L + minutes * 60_000L).detail)
        }
    }

    private data class Wait(val stage: String?, val reason: String?, val minutes: Int, val line: String)

    @Test fun aBarNeedsItsOwnStepAndAKnownTotal() {
        fun measure(phase: String, progress: String) = status(phase, more = """"progress":{$progress}""").measure
        assertEquals(0.25f to "25% downloaded", measure("downloading", """"completed":1,"total":4,"unit":"bytes""""))
        assertNull("step counters stay hidden", measure("checking", """"completed":2,"total":5,"unit":"steps""""))
        assertEquals(1f, measure("downloading", """"completed":9,"total":4,"unit":"bytes"""")!!.first)
        assertNull(measure("downloading", """"completed":5,"unit":"bytes""""))
        assertNull("the download is over", measure("installing", """"completed":4,"total":4,"unit":"bytes""""))
    }

    @Test fun aFailureLifeKnowsTheCauseOfIsNeverJustStopped() = runBlocking {
        for (reason in listOf("still_running", "job_stuck", "watcher", "check_failed", "signature", "unpack")) {
            updates.hear(status("failed", more = """"reason":"$reason","dataState":"untouched""""))
            val words = updates.says()
            assertTrue(reason, words.headline != "The update stopped")
            assertTrue(reason, words.detail.orEmpty().endsWith("Nothing changed, and it still has Life 1.0.0."))
        }
    }

    @Test fun aVersionPutBackAfterUpdatedShows() = runBlocking {
        updates.hear(status("updated", current = "2.0.0", more = """"capabilities":[]"""))
        assertTrue(updates.isSettling)
        updates.hear(status("rolledBack", more = """"dataState":"restored""""))
        assertFalse(updates.isSettling)
        assertEquals("Life put version 1.0.0 back. Your data is safe.", updates.says().detail)
        updates.hear(status("updated", current = "2.0.0", more = """"capabilities":["check"]"""))
        assertFalse(updates.isSettling)
    }

    @Test fun aFailureSaysWhyAndWhetherHisDataIsSafe() = runBlocking {
        updates.hear(status("failed", more = """"reason":"diskSpace","requiredBytes":2100000000"""))
        assertEquals(UpdateWords("Your computer needs 3 GB more space", "Free some there, then open Life on your computer.", isProblem = true), updates.says())
        updates.hear(status("failed", more = """"reason":"permission""""))
        assertEquals("Open Life from the Windows system tray and approve the update.", updates.says().detail)
        updates.hear(status("manual"))
        assertEquals(UpdateWords("Open Life on your computer", "The update stopped partway. Life needs you there to finish it.", isProblem = true), updates.says())
    }

    @Test fun everyShippedAndLaterShapeIsRead() {
        val frozen = Json.parseToJsonElement(File("../../../fixtures/migrations/v0.14/host-update.json").readText()).jsonObject
        val read = frozen.getValue("statuses").jsonArray.map { HostUpdate.of(it.toString()) }
        assertEquals(Phase.entries.toSet(), read.map { it?.phase }.toSet())
        assertEquals(frozen.getValue("closedPhases").jsonArray.size, read.size)
        val later = HostUpdate.of(
            """{"platform":"mac","phase":"checking","current":"0.15.0","target":"0.16.0","attemptId":"$offerId","stage":"futureCustomStage",
            "stageAt":1797948000100,"startedAt":1797948000000,"progress":{"completed":2,"total":5,"unit":"steps"},"reason":"futureReason",
            "requiredBytes":2048000000,"dataState":"futureDataState","lastCheckedAt":1797948000200,"capabilities":["check","retry","skip","futureCap"],
            "brandNewFutureKey":{"nested":true}}""",
        )
        assertEquals("futureCustomStage", later?.stage)
        assertTrue(later!!.supports(Action.Check))
        for (bad in listOf("", "[]", """{"platform":"mac","phase":"new","current":"1.0.0"}""", """{"platform":"mac","phase":"current","current":"latest"}"""))
            assertNull(bad, HostUpdate.of(bad))
        // An offer without the id the computer gives one is never answered.
        assertNull(HostUpdate.of("""{"platform":"mac","phase":"available","current":"1.0.0","target":"2.0.0","offerId":"x"}""")!!.answer(Action.Update))
        assertNotNull(status("available").answer(Action.Update))
    }

    @Test fun theComputerIsAskedOnItsOwnRouteOnce() = FakeLife().use { life ->
        val held = life.pair()
        val api = LifeAPI(MCPClient(FakeLife.Memory(held)), held.pairingId)
        val asked = mutableListOf<String?>()
        fun ask(answer: String?, code: Int, text: String = "") = runBlocking {
            life.hostUpdate = { asked += it; code to text }
            runCatching { api.hostUpdate(answer) }.getOrNull()
        }
        assertEquals(HostUpdateReply.Inactive(VersionFit.Fits), ask(null, 204))
        assertEquals(Phase.Current, (ask(null, 200, """{"platform":"mac","phase":"current","current":"1.0.0"}""") as HostUpdateReply.Status).update.phase)
        assertEquals("a shape of later", HostUpdateReply.Inactive(VersionFit.Fits), ask(null, 200, """{"phase":"new"}"""))
        assertEquals(HostUpdateReply.Unavailable, ask(null, 403))
        assertNull(ask(null, 503))
        asked.clear()
        assertEquals(HostUpdateReply.Received, ask("{}", 202))
        assertEquals(HostUpdateReply.Stale, ask("{}", 409))
        assertNull("sent once, whatever comes back", ask("{}", 500))
        assertEquals(listOf<String?>("{}", "{}", "{}"), asked)
    }

    @Test fun updatingComputerCancelAndOfferCleared() = runBlocking {
        var cleared = 0
        val updates = HostUpdates(
            prefs, { pairing }, { offered }, { clock }, pause = {}, onOfferCleared = { cleared++ },
        ) { _, answer ->
            (if (answer == null) read() else { sent += answer; reply() }) ?: throw LifeError.Unreachable
        }
        val attemptId = "11111111-2222-4333-8444-555555555555"
        val waiting = HostUpdate.of(
            """{"platform":"windows","phase":"waiting","current":"1.1.0","target":"1.2.0","attemptId":"$attemptId",
            "reason":"nightly","stageAt":1700000000000,"startedAt":1699999900000,"capabilities":["check","cancel"]}""",
        )!!
        clock = 1_700_000_000_000L
        updates.hear(waiting)
        assertTrue(updates.isUpdatingComputer)
        assertTrue(updates.canCancel)
        assertTrue(cleared >= 1)

        sent.clear()
        updates.choose(Action.Cancel, waiting)
        assertEquals(listOf("""{"action":"cancel","attemptId":"$attemptId"}"""), sent)

        // Silence thresholds: 3 min -> isSilentThreeMinutes, 10 min -> clears isUpdatingComputer & sets isSilentTenMinutes.
        updates.hear(null)
        assertTrue(updates.isUpdatingComputer)
        assertFalse(updates.isSilentThreeMinutes)
        assertFalse(updates.isSilentTenMinutes)

        clock += 200_000L
        updates.hear(null)
        assertTrue(updates.isUpdatingComputer)
        assertTrue(updates.isSilentThreeMinutes)
        assertFalse(updates.isSilentTenMinutes)

        clock += 405_000L
        updates.hear(null)
        assertFalse(updates.isUpdatingComputer)
        assertFalse(updates.isSilentThreeMinutes)
        assertTrue(updates.isSilentTenMinutes)
    }

    @Test fun threadRowStateHandlesReadyRunningSettledHistoricalSkippedAndSuperseded() = runBlocking {
        // Before first answer (and on disconnected cold launch): Hidden until a verified offer is loaded.
        assertEquals(HostUpdates.ThreadRowState.Hidden, updates.threadRowState("1.2.0"))
        updates.hear(null)
        assertEquals(HostUpdates.ThreadRowState.Hidden, updates.threadRowState("1.2.0"))

        val offer12 = HostUpdate.of(
            """{"platform":"mac","phase":"available","current":"1.1.0","target":"1.2.0","offerId":"$offerId"}""",
        )!!
        updates.hear(offer12)
        assertEquals(HostUpdates.ThreadRowState.Ready(canStart = true), updates.threadRowState("1.2.0"))
        assertEquals(HostUpdates.ThreadRowState.Hidden, updates.threadRowState("1.0.0"))

        // Deferred / Later hides the row.
        val deferred12 = HostUpdate.of(
            """{"platform":"mac","phase":"available","current":"1.1.0","target":"1.2.0","offerId":"$offerId","deferred":true}""",
        )!!
        updates.hear(deferred12)
        assertEquals(HostUpdates.ThreadRowState.Hidden, updates.threadRowState("1.2.0"))

        // Running for 1.2.0 shows running only for 1.2.0, hidden for historical 1.1.5.
        val downloading12 = HostUpdate.of(
            """{"platform":"mac","phase":"downloading","current":"1.1.0","target":"1.2.0"}""",
        )!!
        updates.hear(downloading12)
        assertEquals(HostUpdates.ThreadRowState.Running, updates.threadRowState("1.2.0"))
        assertEquals(HostUpdates.ThreadRowState.Hidden, updates.threadRowState("1.1.5"))

        // Updated to 1.3.0: settles 1.3.0 only; historical 1.2.0 is hidden (never falsely settled).
        val updated13 = HostUpdate.of("""{"platform":"mac","phase":"updated","current":"1.3.0"}""")!!
        updates.hear(updated13)
        assertEquals(HostUpdates.ThreadRowState.Settled, updates.threadRowState("1.3.0"))
        assertEquals(HostUpdates.ThreadRowState.Hidden, updates.threadRowState("1.2.0"))

        // Skipped (host back to current 1.1.0 without offer): 1.2.0 is hidden.
        val current11 = HostUpdate.of("""{"platform":"mac","phase":"current","current":"1.1.0"}""")!!
        updates.hear(current11)
        assertEquals(HostUpdates.ThreadRowState.Hidden, updates.threadRowState("1.2.0"))

        // Superseded by 1.3.0 offer: 1.2.0 is hidden, 1.3.0 is ready.
        val offer13 = HostUpdate.of(
            """{"platform":"mac","phase":"available","current":"1.1.0","target":"1.3.0","offerId":"$offerId"}""",
        )!!
        updates.hear(offer13)
        assertEquals(HostUpdates.ThreadRowState.Hidden, updates.threadRowState("1.2.0"))
        assertEquals(HostUpdates.ThreadRowState.Ready(canStart = true), updates.threadRowState("1.3.0"))
    }

    /** Regression #10: `current == target` never claims `Settled` during checking, manual, or failed states. */
    @Test fun threadRowStateNeverClaimsFalseSuccessDuringValidationOrFailure() = runBlocking {
        val checking = HostUpdate.of(
            """{"platform":"mac","phase":"checking","current":"2.0.0","target":"2.0.0","stage":"migrating"}""",
        )!!
        updates.hear(checking)
        assertEquals(HostUpdates.ThreadRowState.Running, updates.threadRowState("2.0.0"))

        val manual = HostUpdate.of("""{"platform":"mac","phase":"manual","current":"2.0.0","target":"2.0.0"}""")!!
        updates.hear(manual)
        assertEquals(HostUpdates.ThreadRowState.Failed(canRetry = false), updates.threadRowState("2.0.0"))

        val manualNoTarget = HostUpdate.of("""{"platform":"mac","phase":"manual","current":"2.0.0"}""")!!
        updates.hear(manualNoTarget)
        assertEquals(HostUpdates.ThreadRowState.Hidden, updates.threadRowState("2.0.0"))

        val failedRetryable = HostUpdate.of(
            """{"platform":"mac","phase":"failed","current":"2.0.0","target":"2.0.0","recoveryOfferId":"$offerId","capabilities":["retry","skip","check"]}""",
        )!!
        updates.hear(failedRetryable)
        assertEquals(HostUpdates.ThreadRowState.Failed(canRetry = true), updates.threadRowState("2.0.0"))

        val verified = HostUpdate.of("""{"platform":"mac","phase":"updated","current":"2.0.0","dataState":"verified"}""")!!
        updates.hear(verified)
        assertEquals(HostUpdates.ThreadRowState.Settled, updates.threadRowState("2.0.0"))
    }

    /** Regression #11: out-of-order concurrent reads discard older responses (`readSeq`). */
    @Test fun outOfOrderConcurrentReadsNeverOverwriteNewerFailure() = runBlocking {
        val attemptA = "11111111-2222-4333-8444-555555555555"
        val waiting = HostUpdate.of(
            """{"platform":"mac","phase":"waiting","current":"1.3.0","target":"1.4.0","attemptId":"$attemptA"}""",
        )!!
        val failed = HostUpdate.of(
            """{"platform":"mac","phase":"failed","current":"1.3.0","target":"1.4.0","attemptId":"$attemptA","reason":"busy_timeout","dataState":"untouched"}""",
        )!!

        val enteredFirst = CompletableDeferred<Unit>()
        val holdFirst = CompletableDeferred<HostUpdateReply>()
        read = {
            enteredFirst.complete(Unit)
            holdFirst.await()
        }
        val first = launch { updates.refresh() }
        enteredFirst.await()

        updates.hear(failed)
        assertEquals(Phase.Failed, updates.status?.phase)
        assertEquals(attemptA, updates.unseenFailureKey)

        holdFirst.complete(HostUpdateReply.Status(waiting))
        first.join()

        assertEquals(Phase.Failed, updates.status?.phase)
        assertEquals(attemptA, updates.unseenFailureKey)
    }

    /** Regression #12: retry confirmation uses `answeredFailureId` precedence (never `OR`) and expires at 30s. */
    @Test fun retryConfirmationUsesAttemptIdentityPrecedence() = runBlocking {
        val attemptA = "11111111-2222-4333-8444-555555555555"
        val attemptB = "22222222-2222-4333-8444-555555555555"
        fun failed(attemptId: String, recoveryOffer: String) = HostUpdate.of(
            """{"platform":"mac","phase":"failed","current":"1.3.0","target":"1.4.0","attemptId":"$attemptId","recoveryOfferId":"$recoveryOffer","capabilities":["retry","skip","check"],"dataState":"untouched"}""",
        )!!

        clock = 1_700_000_000_000L
        val f1 = failed(attemptA, offerId)
        updates.hear(f1)
        updates.choose(Action.Retry, f1)
        assertTrue(updates.isUnderWay)
        assertFalse(updates.hasFailed)
        assertEquals(HostUpdates.ThreadRowState.Running, updates.threadRowState("1.4.0"))

        // (a) Same attemptId + rotated recoveryOfferId keeps waiting inside the 30s confirmation window.
        clock += 29_000L
        val f1Rotated = failed(attemptA, again)
        updates.hear(f1Rotated)
        assertTrue(updates.isUnderWay)
        assertFalse(updates.hasFailed)

        // (b) At 30s, answered-failure suppression ends and recovery surfaces again.
        clock += 1_000L
        updates.hear(f1Rotated)
        assertFalse(updates.isUnderWay)
        assertTrue(updates.hasFailed)
        assertEquals(HostUpdates.ThreadRowState.Failed(canRetry = true), updates.threadRowState("1.4.0"))

        // (c) Different attemptId + UNCHANGED recoveryOfferId immediately ends retry inside 30s.
        clock += 1_000L
        updates.choose(Action.Retry, f1Rotated)
        clock += 5_000L
        val f2SameOffer = failed(attemptB, again)
        updates.hear(f2SameOffer)
        assertFalse(updates.isUnderWay)
        assertTrue(updates.hasFailed)
        assertEquals(attemptB, updates.unseenFailureKey)
        assertEquals(HostUpdates.ThreadRowState.Failed(canRetry = true), updates.threadRowState("1.4.0"))

        // (d) Genuine running evidence survives past the 30s confirmation window.
        clock += 5_000L
        updates.choose(Action.Retry, f2SameOffer)
        val downloading = HostUpdate.of(
            """{"platform":"mac","phase":"downloading","current":"1.3.0","target":"1.4.0","attemptId":"33333333-2222-4333-8444-555555555555"}""",
        )!!
        clock += 10_000L
        updates.hear(downloading)
        clock += 50_000L
        updates.hear(downloading)
        assertTrue(updates.isUnderWay)
        assertFalse(updates.hasFailed)
    }

    /** Regression #14: cold re-entry preserves failure acknowledgement across rotated `recoveryOfferId` and silence clock. */
    @Test fun coldReentryPreservesFailureAcknowledgementAndSilenceAcrossRelaunch() = runBlocking {
        val attemptA = "11111111-2222-4333-8444-555555555555"
        fun failed(recoveryOffer: String) = HostUpdate.of(
            """{"platform":"mac","phase":"failed","current":"1.3.0","target":"1.4.0","attemptId":"$attemptA","recoveryOfferId":"$recoveryOffer","capabilities":["retry","check"],"dataState":"untouched"}""",
        )!!

        updates.hear(failed(offerId))
        assertEquals(attemptA, updates.unseenFailureKey)
        updates.markFailureSeen(attemptA)
        assertNull(updates.unseenFailureKey)

        val reopened = started()
        reopened.hear(failed(again))
        assertNull(reopened.unseenFailureKey)

        // Silence timestamp persists across relaunch.
        clock = 1_700_000_000_000L
        reopened.hear(null)
        val relaunchedOffline = started()
        clock += 200_000L
        relaunchedOffline.hear(null)
        assertEquals(200_000L, relaunchedOffline.silentFor)
    }

    /** Regression #15 & #20: `lastFailure` surfaces without action authority, exact-key acknowledgement never hides
     * a newer failure, and rollback wording is accurate with zero em-dashes. */
    @Test fun supersededLastFailureExactKeyAcknowledgementAndRollbackWording() = runBlocking {
        val attemptA = "11111111-2222-4333-8444-555555555555"
        val attemptB = "22222222-2222-4333-8444-555555555555"
        val withLastFailure = HostUpdate.of(
            """{"platform":"mac","phase":"available","current":"1.3.0","target":"1.5.0","offerId":"$offerId",
            "lastFailure":{"attemptId":"$attemptA","phase":"failed","target":"1.4.0","reason":"busy_timeout","dataState":"untouched","at":1700000000000}}""",
        )!!
        updates.hear(withLastFailure)
        assertEquals(attemptA, updates.unseenFailureKey)
        assertEquals(false, updates.activeFailure?.isLive)
        assertNull(withLastFailure.answer(Action.Retry))
        assertTrue(updates.canAccept)

        val rolledBack = HostUpdate.of(
            """{"platform":"mac","phase":"rolledBack","current":"1.3.0","target":"1.4.0","attemptId":"$attemptB","dataState":"restored"}""",
        )!!
        updates.hear(rolledBack)
        val copy = failureWords(updates.activeFailure!!)
        assertEquals("The update didn’t work", copy.headline)
        assertEquals("Life put version 1.3.0 back. Your data is safe.", copy.detail)
        assertFalse("Nothing changed" in copy.detail)
        assertFalse("—" in copy.headline || "—" in copy.detail)
        assertFalse("–" in copy.headline || "–" in copy.detail)

        updates.markFailureSeen(attemptA)
        assertEquals(attemptB, updates.unseenFailureKey)
        updates.markFailureSeen(attemptB)
        assertNull(updates.unseenFailureKey)

        // Visibility-gated acknowledgement: offline, checking, covered, backgrounded NEVER acknowledge; visible DOES.
        val attemptC = "33333333-2222-4333-8444-555555555555"
        val liveFailure = HostUpdate.of(
            """{"platform":"mac","phase":"failed","current":"1.3.0","target":"1.4.0","attemptId":"$attemptC","capabilities":["check"],"dataState":"untouched"}""",
        )!!
        updates.hear(liveFailure)
        assertNull(updates.displayedFailureKey(hasNetwork = false, isResumed = true, isInFront = true))
        assertNull(updates.displayedFailureKey(hasNetwork = true, isResumed = false, isInFront = true))
        assertNull(updates.displayedFailureKey(hasNetwork = true, isResumed = true, isInFront = false))
        assertEquals(attemptC, updates.displayedFailureKey(hasNetwork = true, isResumed = true, isInFront = true))

        // While actively checking (`isLooking`), failure copy is replaced by "Checking for updates" so key stays null.
        val enteredCheck = CompletableDeferred<Unit>()
        val holdCheck = CompletableDeferred<HostUpdateReply>()
        read = {
            enteredCheck.complete(Unit)
            holdCheck.await()
        }
        val checkingJob = launch { updates.check() }
        enteredCheck.await()
        assertTrue(updates.isLooking)
        assertNull(updates.displayedFailureKey(hasNetwork = true, isResumed = true, isInFront = true))
        holdCheck.complete(HostUpdateReply.Status(liveFailure))
        checkingJob.join()

        // Full sequence: start 1.4.0 -> disconnect -> failure -> superseding 1.5.0 offer -> reconnect within 10m.
        clock = 1_700_000_000_000L
        val offer14 = HostUpdate.of(
            """{"platform":"mac","phase":"available","current":"1.3.0","target":"1.4.0","offerId":"$offerId"}""",
        )!!
        val attemptD = "44444444-2222-4333-8444-555555555555"
        updates.hear(offer14)
        updates.choose(Action.Update, offer14)
        assertTrue(updates.isUnderWay)
        clock += 30_000L
        updates.hear(null)
        assertTrue(updates.isUnderWay)
        clock += 90_000L
        val superseded15 = HostUpdate.of(
            """{"platform":"mac","phase":"available","current":"1.3.0","target":"1.5.0","offerId":"$again",
            "lastFailure":{"attemptId":"$attemptD","phase":"failed","target":"1.4.0","reason":"busy_timeout","dataState":"untouched","at":1700000060000}}""",
        )!!
        updates.hear(superseded15)
        assertFalse(updates.isUnderWay)
        assertEquals(attemptD, updates.unseenFailureKey)
        assertTrue(updates.canAccept)
    }
}
