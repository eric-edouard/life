package com.ericedouard.life.thread

import com.ericedouard.life.FakePreferences
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.connector.PhoneRing
import com.ericedouard.life.connector.PhoneRinging
import com.ericedouard.life.connector.PhoneRings
import com.ericedouard.life.connector.Reminder
import com.ericedouard.life.connector.ReminderAnswer
import com.ericedouard.life.connector.ReminderAnswered
import com.ericedouard.life.connector.ThreadPage
import com.ericedouard.life.connector.WireEntry
import com.ericedouard.life.pairing.PairingStore
import java.time.Instant
import java.time.ZoneId
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

/** Pure JVM port of the core `ReminderRingTests` suite (Order T3a, `C162-C164`). */
class ReminderRingTest {
    private val paris = ZoneId.of("Europe/Paris")
    private val newYork = ZoneId.of("America/New_York")
    private val utc = ZoneId.of("UTC")
    private val paired = RingPairing("pair_1", "https://life.test", "client_1")
    private val beforeThePlan = Instant.parse("2026-11-19T07:00:00Z")

    private class FakeScheduler(var exactAllowed: Boolean = true) : RingAlarmScheduler {
        val scheduled = linkedMapOf<String, Pair<LocalRing, Instant>>()
        val exactFlags = mutableMapOf<String, Boolean>()
        val log = mutableListOf<String>()
        val cancelled = mutableListOf<String>()
        val silenced = mutableListOf<Set<String>>()
        val deliveredCleared = mutableSetOf<String>()
        var clearedAll = false
        var failSchedule = false

        override fun canScheduleExact(): Boolean = exactAllowed

        override fun schedule(ring: LocalRing, at: Instant, exact: Boolean): Boolean {
            if (failSchedule) return false
            log += "add ${ring.identifier} exact=$exact"
            scheduled[ring.identifier] = ring to at
            exactFlags[ring.identifier] = exact
            return true
        }

        override fun cancel(identifiers: Set<String>) {
            for (id in identifiers) {
                cancelled += id
                if (scheduled.remove(id) != null) {
                    exactFlags.remove(id)
                    log += "remove $id"
                }
            }
        }

        override fun silence(identifiers: Set<String>) {
            if (identifiers.isNotEmpty()) silenced += identifiers
        }

        override fun removeDelivered(reminders: Set<String>) {
            deliveredCleared += reminders
        }

        override fun removeAllDelivered() {
            clearedAll = true
        }
    }

    private class FakePermission(var allowed: Boolean = true) : RingPermission {
        override fun isNotificationsAllowed(): Boolean = allowed
    }

    private class FakeAPI : ReminderRingingAPI {
        var nextRings: PhoneRings? = null
        var ringingError: LifeError? = null
        val ringings = mutableListOf<PhoneRinging>()
        val answers = mutableListOf<ReminderAnswer>()
        val replyQueue = ArrayDeque<Result<ReminderAnswered>>()
        var answerError: LifeError? = null

        override suspend fun ringing(request: PhoneRinging): PhoneRings {
            ringings += request
            ringingError?.let { throw it }
            return nextRings ?: throw LifeError.Unreachable
        }

        override suspend fun answerReminder(answer: ReminderAnswer): ReminderAnswered {
            answers += answer
            answerError?.let { throw it }
            return replyQueue.removeFirstOrNull()?.getOrThrow() ?: throw LifeError.Unreachable
        }
    }

    private fun plan(): PhoneRings = Json.decodeFromString(
        """
        {"gone":[],"plan":[
          {"id":"rem_a","at":"2026-11-19T08:00:00Z","due":"2026-11-19T08:00:00Z","pushId":"p1","title":"Call the bakery",
           "revision":1,"ring":0,"wall":"2026-11-19T09:00"},
          {"id":"rem_a","at":"2026-11-19T08:10:00Z","due":"2026-11-19T08:00:00Z","pushId":"p1","title":"Call the bakery",
           "revision":1,"ring":0},
          {"id":"rem_b","at":"2026-11-20T08:00:00Z","due":"2026-11-20T08:00:00Z","pushId":"p2","title":"Vitamins",
           "revision":1,"ring":0,"wall":"2026-11-20T09:00","repeat":"day"}]}
        """.trimIndent(),
    )

    private fun one(fields: String, count: Int = 0): PhoneRings = Json.decodeFromString(
        """{"gone":[],"plan":[{"id":"rem_a","pushId":"p1","title":"Call the bakery","revision":1,"ring":$count,$fields}]}""",
    )

    private fun alarmPlan(at: String = "2026-11-19T08:00:00Z", revision: Int = 1): PhoneRings = Json.decodeFromString(
        """{"gone":[],"plan":[{"id":"rem_a","at":"$at","due":"$at","pushId":"p1","title":"Catch the flight","revision":$revision,"ring":0,"alarm":true}]}""",
    )

    private class Rig(
        exactAllowed: Boolean = true,
        val prefs: FakePreferences = FakePreferences(),
    ) {
        val api = FakeAPI()
        val scheduler = FakeScheduler(exactAllowed)
        val permission = FakePermission()
        val store = ReminderRingerStore(prefs)
        val toldMarks = mutableListOf<Pair<String, Reminder>>()
        var inexactWarnings = 0
        var exactPrompts = 0
        val ringer = ReminderRinger(
            api = api,
            scheduler = scheduler,
            permission = permission,
            store = store,
            markTold = { p, r -> toldMarks += p to r },
            onInexactFallbackOnce = { inexactWarnings += 1 },
            onPromptExactAlarm = { exactPrompts += 1 },
        )
    }

    @Test fun thePhoneSetsThePlanAndReportsHeldRingsWhenExactAllowed() = runBlocking {
        val rig = Rig(exactAllowed = true)
        rig.api.nextRings = plan()
        rig.ringer.sync(paired, pushToken = "tok", now = beforeThePlan, zone = paris)
        assertEquals(3, rig.scheduler.scheduled.size)
        assertEquals(listOf<Int?>(null, 3), rig.api.ringings.map { it.held?.size })
        assertEquals(true, rig.api.ringings.last().held?.last()?.repeat)
        assertEquals(listOf("tok", "tok"), rig.api.ringings.map { it.pushToken })
        assertEquals(false, rig.api.ringings.last().isAlarmRefused)
        assertEquals(0, rig.inexactWarnings)
    }

    @Test fun missingExactAlarmPermissionFallsBackToInexactWarnsOnceAndReportsNothingHeld() = runBlocking {
        val rig = Rig(exactAllowed = false)
        rig.api.nextRings = plan()
        rig.ringer.sync(paired, now = beforeThePlan, zone = paris)
        rig.ringer.sync(paired, now = beforeThePlan, zone = paris)
        assertEquals(3, rig.scheduler.scheduled.size)
        assertTrue(rig.scheduler.exactFlags.values.all { !it })
        assertEquals(0, rig.api.ringings.last().held?.size)
        assertEquals(true, rig.api.ringings.last().isAlarmRefused)
        assertEquals(1, rig.inexactWarnings)
        assertEquals(1, rig.exactPrompts)
    }

    @Test fun grantingExactAlarmPermissionPromotesRingsAndReportsHeld() = runBlocking {
        val rig = Rig(exactAllowed = false)
        rig.api.nextRings = alarmPlan()
        rig.ringer.sync(paired, now = beforeThePlan, zone = utc)
        assertEquals(0, rig.api.ringings.last().held?.size)
        assertTrue(rig.store.warnedInexact)

        rig.scheduler.exactAllowed = true
        rig.ringer.onEnvironmentChanged(paired, now = beforeThePlan, zone = utc)
        assertFalse(rig.store.warnedInexact)
        assertEquals(true, rig.scheduler.exactFlags["reminder.rem_a.2026-11-19T08:00:00Z"])
        assertEquals(1, rig.api.ringings.last().held?.size)
        assertEquals(true, rig.api.ringings.last().held?.single()?.alarm)
    }

    @Test fun aDoneOfflineStandsAtOnceRemovesRetryRingAndSendsOnceWhenBack() = runBlocking {
        val rig = Rig()
        rig.api.nextRings = plan()
        rig.ringer.sync(paired, now = beforeThePlan, zone = paris)
        rig.api.nextRings = null
        val row = rig.scheduler.scheduled["reminder.rem_a.2026-11-19T08:00:00Z"]!!.first.toReminder()
        val done = ReminderAnswer(ReminderAnswer.Word.DONE, row, due = "2026-11-19T08:00:00Z")
        assertNull(rig.ringer.answer(done, paired, now = beforeThePlan, zone = paris))
        assertEquals(setOf("reminder.rem_b.repeat"), rig.scheduler.scheduled.keys)
        rig.api.replyQueue += Result.success(ReminderAnswered(done = true))
        rig.ringer.sync(paired, now = beforeThePlan, zone = paris)
        rig.ringer.sync(paired, now = beforeThePlan, zone = paris)
        assertEquals(2, rig.api.answers.size)
        assertEquals(done, rig.api.answers.last())
        assertTrue(rig.store.queue.isEmpty())
    }

    @Test fun aRefusedAnswerLeavesTheQueueAndNeverBlocksTheNextOne() = runBlocking {
        val rig = Rig()
        rig.api.nextRings = plan()
        rig.ringer.sync(paired, now = beforeThePlan, zone = paris)
        val row = rig.scheduler.scheduled["reminder.rem_a.2026-11-19T08:00:00Z"]!!.first.toReminder()
        rig.api.answerError = LifeError.Refused("already closed")
        try {
            rig.ringer.answer(ReminderAnswer(ReminderAnswer.Word.DONE, row), paired, now = beforeThePlan, zone = paris)
            fail("expected Refused")
        } catch (_: LifeError.Refused) {
        }
        assertTrue(rig.store.queue.isEmpty())
        rig.api.answerError = null
        rig.ringer.sync(paired, now = beforeThePlan, zone = paris)
        assertEquals(1, rig.api.answers.size)
    }

    @Test fun anOfflineLaterForARingThatLeftThePlanIsStillScheduledFromPast() = runBlocking {
        val rig = Rig()
        rig.api.nextRings = plan()
        rig.ringer.sync(paired, now = beforeThePlan, zone = paris)
        val row = rig.scheduler.scheduled["reminder.rem_a.2026-11-19T08:00:00Z"]!!.first.toReminder()
        rig.api.nextRings = PhoneRings(plan = emptyList())
        rig.ringer.sync(paired, now = beforeThePlan.plusSeconds(3600), zone = paris)
        rig.api.nextRings = null
        val at = "2026-11-19T09:00:00Z"
        assertNull(rig.ringer.answer(ReminderAnswer(ReminderAnswer.Word.LATER, row, at = at), paired, now = beforeThePlan, zone = paris))
        assertTrue("reminder.rem_a.$at" in rig.scheduler.scheduled)
    }

    @Test fun notPairedClearsRingsAndPreservesUnsentQueue() = runBlocking {
        val rig = Rig()
        rig.api.nextRings = plan()
        rig.ringer.sync(paired, now = beforeThePlan, zone = paris)
        rig.api.nextRings = null
        val row = rig.scheduler.scheduled["reminder.rem_a.2026-11-19T08:00:00Z"]!!.first.toReminder()
        rig.ringer.answer(ReminderAnswer(ReminderAnswer.Word.DONE, row), paired, now = beforeThePlan, zone = paris)
        rig.api.ringingError = LifeError.NotPaired
        rig.ringer.sync(paired, now = beforeThePlan, zone = paris)
        assertTrue(rig.scheduler.scheduled.isEmpty())
        assertTrue(rig.scheduler.clearedAll)
        assertEquals(1, rig.store.queue.size)
    }

    @Test fun forgetAndPairingStoreOfPairingClearRingsOnlyAndKeepQueue() = runBlocking {
        val rig = Rig()
        rig.api.nextRings = plan()
        rig.ringer.sync(paired, now = beforeThePlan, zone = paris)
        rig.api.nextRings = null
        val row = rig.scheduler.scheduled["reminder.rem_a.2026-11-19T08:00:00Z"]!!.first.toReminder()
        rig.ringer.answer(ReminderAnswer(ReminderAnswer.Word.DONE, row), paired, now = beforeThePlan, zone = paris)
        // Wipe OF_PAIRING keys directly on prefs (matching PairingStore.write) before `left()` invokes `forget()`.
        rig.prefs.edit().apply {
            rig.prefs.all.keys.filter { name -> PairingStore.OF_PAIRING.any(name::startsWith) }.forEach(::remove)
        }.commit()
        rig.ringer.forget()
        assertTrue(rig.scheduler.scheduled.isEmpty())
        assertEquals(1, rig.store.queue.size)
        assertFalse(PairingStore.OF_PAIRING.any { ReminderRingerStore.QUEUE_KEY.startsWith(it) })
        assertTrue(ReminderRingerStore.PLAN_KEY in PairingStore.OF_PAIRING)
        assertTrue(ReminderRingerStore.PAST_KEY in PairingStore.OF_PAIRING)
        assertTrue(ReminderRingerStore.ALARMS_KEY in PairingStore.OF_PAIRING)
        assertTrue(ReminderRingerStore.WARNED_INEXACT_KEY in PairingStore.OF_PAIRING)
    }

    @Test fun syncWithNullPairingLeavesExistingRingsUntouched() = runBlocking {
        val rig = Rig()
        rig.api.nextRings = plan()
        rig.ringer.sync(paired, now = beforeThePlan, zone = paris)
        rig.ringer.sync(null, now = beforeThePlan, zone = paris)
        assertEquals(3, rig.scheduler.scheduled.size)
    }

    @Test fun syncLeavesImminentRingDueWithinSixtySeconds() = runBlocking {
        val rig = Rig()
        val now = Instant.parse("2026-11-19T07:59:40Z")
        rig.api.nextRings = one(""""at":"2026-11-19T08:00:00Z","due":"2026-11-19T08:00:00Z"""")
        rig.ringer.sync(paired, now = now, zone = utc)
        rig.api.nextRings = PhoneRings(plan = emptyList())
        rig.ringer.sync(paired, now = now, zone = utc)
        assertEquals(1, rig.scheduler.scheduled.size)
    }

    @Test fun aRingThatJustSoundedIsNotSetAgainAndStaysHeld() = runBlocking {
        val rig = Rig()
        rig.api.nextRings = one(""""at":"2026-11-19T08:00:00Z","due":"2026-11-19T08:00:00Z"""")
        rig.ringer.sync(paired, now = beforeThePlan, zone = utc)
        rig.scheduler.scheduled.remove("reminder.rem_a.2026-11-19T08:00:00Z")
        rig.ringer.sync(paired, now = Instant.parse("2026-11-19T08:00:05Z"), zone = utc)
        assertEquals(1, rig.scheduler.log.count { it.startsWith("add ") })
        assertEquals(1, rig.api.ringings.last().held?.size)
    }

    @Test fun aWaitingMinuteRepeatIsLeftAloneAcrossSyncs() = runBlocking {
        val rig = Rig()
        for (count in 0..2) {
            rig.api.nextRings = one(""""at":"2026-11-19T08:0$count:00Z","due":"2026-11-19T08:0$count:00Z","repeat":"minute"""", count)
            rig.ringer.sync(paired, now = beforeThePlan, zone = utc)
        }
        assertEquals(listOf("add reminder.rem_a.repeat exact=true"), rig.scheduler.log)
    }

    @Test fun timezoneShiftMovesWallReminderAndChangesAlarmId() {
        val ring: PhoneRing = Json.decodeFromString(
            """{"id":"rem_a","at":"2026-11-20T06:00:00Z","due":"2026-11-20T06:00:00Z","pushId":"p1","title":"Wake up","revision":1,"ring":0,"alarm":true,"wall":"2026-11-20T07:00"}""",
        )
        val inParis = LocalRing.of(ring, paired, beforeThePlan, paris)!!
        val inNY = LocalRing.of(ring, paired, beforeThePlan, newYork)!!
        assertNotEquals(inParis.alarmId, inNY.alarmId)
        assertEquals(Instant.parse("2026-11-20T06:00:00Z"), inParis.fireAt(beforeThePlan, paris))
        assertEquals(Instant.parse("2026-11-20T12:00:00Z"), inNY.fireAt(beforeThePlan, newYork))
    }

    @Test fun wallTimeUsesGregorianCalendarStrictly() {
        val wall = LocalRing.parseWall("2026-11-19T09:00")!!
        assertEquals(LocalRing.Trigger.Wall(2026, 11, 19, 9, 0), wall)
        assertNull(LocalRing.parseWall("2026-13-01T09:00"))
    }

    @Test fun movedAlarmAddsReplacementBeforeCancellingOld() = runBlocking {
        val rig = Rig()
        rig.api.nextRings = alarmPlan(at = "2026-11-19T08:00:00Z", revision = 1)
        rig.ringer.sync(paired, now = beforeThePlan, zone = utc)
        rig.api.nextRings = alarmPlan(at = "2026-11-19T08:30:00Z", revision = 2)
        rig.ringer.sync(paired, now = beforeThePlan, zone = utc)
        val tail = rig.scheduler.log.takeLast(2)
        assertEquals(
            listOf("add reminder.rem_a.2026-11-19T08:30:00Z exact=true", "remove reminder.rem_a.2026-11-19T08:00:00Z"),
            tail,
        )
    }

    @Test fun soundingAlarmOutlastsDroppedPlanAndStopsWhenGone() = runBlocking {
        val rig = Rig()
        rig.api.nextRings = alarmPlan()
        rig.ringer.sync(paired, now = beforeThePlan, zone = utc)
        val local = rig.scheduler.scheduled.values.single().first
        assertTrue(rig.ringer.onRingFired(local, paired.pairingId))
        rig.api.nextRings = PhoneRings(plan = emptyList())
        rig.ringer.sync(paired, now = Instant.parse("2026-11-19T08:01:30Z"), zone = utc)
        assertEquals(1, rig.scheduler.scheduled.size)

        rig.api.nextRings = PhoneRings(plan = emptyList(), gone = listOf("rem_a"))
        rig.ringer.sync(paired, now = Instant.parse("2026-11-19T08:02:00Z"), zone = utc)
        assertTrue(rig.scheduler.scheduled.isEmpty())
        assertTrue(rig.scheduler.silenced.isNotEmpty())
    }

    @Test fun doneSilencesSoundingDailyAlarmAndKeepsTomorrowSet() = runBlocking {
        val rig = Rig()
        rig.api.nextRings = Json.decodeFromString(
            """{"gone":[],"plan":[{"id":"rem_a","at":"2026-11-19T08:00:00Z","due":"2026-11-19T08:00:00Z","pushId":"p1","title":"Wake up","revision":1,"ring":0,"alarm":true,"repeat":"day","wall":"2026-11-19T09:00"}]}""",
        )
        rig.ringer.sync(paired, now = beforeThePlan, zone = paris)
        val local = rig.scheduler.scheduled.values.single().first
        rig.ringer.onRingFired(local, paired.pairingId)
        rig.api.nextRings = null
        rig.ringer.answer(ReminderAnswer(ReminderAnswer.Word.DONE, local.toReminder()), paired, now = beforeThePlan, zone = paris)
        assertTrue(rig.scheduler.silenced.isNotEmpty())
        assertEquals(1, rig.scheduler.scheduled.size)
    }

    @Test fun dailyAlarmKeepsSameAlarmIdAcrossDays() {
        val day1: PhoneRing = Json.decodeFromString(
            """{"id":"rem_a","at":"2026-11-19T08:00:00Z","due":"2026-11-19T08:00:00Z","pushId":"p1","title":"Wake up","revision":1,"ring":0,"alarm":true,"repeat":"day","wall":"2026-11-19T09:00"}""",
        )
        val day2: PhoneRing = Json.decodeFromString(
            """{"id":"rem_a","at":"2026-11-20T08:00:00Z","due":"2026-11-20T08:00:00Z","pushId":"p1","title":"Wake up","revision":1,"ring":1,"alarm":true,"repeat":"day","wall":"2026-11-20T09:00"}""",
        )
        assertEquals(
            LocalRing.of(day1, paired, beforeThePlan, paris)!!.alarmId,
            LocalRing.of(day2, paired, beforeThePlan, paris)!!.alarmId,
        )
    }

    @Test fun onRingFiredMarksToldBeforeSoundingAndDedupesToldRingsOf() {
        val rig = Rig()
        val ring: PhoneRing = Json.decodeFromString(
            """{"id":"rem_a","at":"2026-11-19T08:00:00Z","due":"2026-11-19T08:00:00Z","pushId":"p1","title":"Vitamins","revision":1,"ring":2}""",
        )
        val local = LocalRing.of(ring, paired, beforeThePlan, utc)!!
        assertFalse(rig.ringer.onRingFired(local, currentPairingId = "other"))
        assertFalse(rig.ringer.onRingFired(local, currentPairingId = null))
        assertTrue(rig.toldMarks.isEmpty())

        assertTrue(rig.ringer.onRingFired(local, currentPairingId = paired.pairingId))
        assertEquals(listOf(paired.pairingId to local.toReminder()), rig.toldMarks)

        val told = Told().withRingTold(local.toReminder())
        val page = ThreadPage(
            entries = listOf(
                WireEntry(
                    id = 10,
                    at = beforeThePlan,
                    answer = "Vitamins\nNow",
                    reminder = local.toReminder(),
                ),
            ),
        )
        assertTrue(told.ringsOf(page, beforeThePlan).isEmpty())
    }

    @Test fun offlineExactPermissionRevokeReschedulesInexactUnreported() = runBlocking {
        val rig = Rig(exactAllowed = true)
        rig.api.nextRings = alarmPlan()
        rig.ringer.sync(paired, now = beforeThePlan, zone = utc)
        val sentBefore = rig.api.ringings.size
        rig.api.nextRings = null
        rig.scheduler.exactAllowed = false
        rig.ringer.sync(paired, now = beforeThePlan, zone = utc)
        assertEquals(false, rig.scheduler.exactFlags["reminder.rem_a.2026-11-19T08:00:00Z"])
        // Unreported: only the failed probe call ran, no held report.
        assertEquals(sentBefore + 1, rig.api.ringings.size)
        assertNull(rig.api.ringings.last().held)
    }

    @Test fun coldStartUnpairCancelsAlarmsEvenAfterOfPairingWipe() = runBlocking {
        val prefs = FakePreferences()
        val first = Rig(prefs = prefs)
        first.api.nextRings = plan()
        first.ringer.sync(paired, now = beforeThePlan, zone = paris)
        first.api.nextRings = null
        val row = first.scheduler.scheduled["reminder.rem_a.2026-11-19T08:00:00Z"]!!.first.toReminder()
        first.ringer.answer(ReminderAnswer(ReminderAnswer.Word.DONE, row), paired, now = beforeThePlan, zone = paris)

        // Fresh process: ReminderRingerStore is eagerly seeded before PairingStore wipes OF_PAIRING prefs.
        val coldStore = ReminderRingerStore(prefs)
        val coldScheduler = FakeScheduler()
        val coldRinger = ReminderRinger(FakeAPI(), coldScheduler, FakePermission(), coldStore)
        // Simulate PairingStore wiping OF_PAIRING keys before left() runs.
        prefs.edit().remove(ReminderRingerStore.PLAN_KEY).remove(ReminderRingerStore.PAST_KEY)
            .remove(ReminderRingerStore.ALARMS_KEY).remove(ReminderRingerStore.WARNED_INEXACT_KEY).commit()

        coldRinger.forget()
        assertTrue("reminder.rem_b.repeat" in coldScheduler.cancelled)
        assertTrue(coldStore.knownAlarmIds.isEmpty())
        assertEquals(1, coldStore.queue.size)
    }

    @Test fun dailyRepeatingAlarmMovesAcrossTimezonesAndReschedulesAfterFiring() = runBlocking {
        val rig = Rig()
        val daily: PhoneRings = Json.decodeFromString(
            """{"gone":[],"plan":[{"id":"rem_a","at":"2026-11-19T08:00:00Z","due":"2026-11-19T08:00:00Z","pushId":"p1","title":"Wake up","revision":1,"ring":0,"alarm":true,"repeat":"day","wall":"2026-11-19T09:00"}]}""",
        )
        rig.api.nextRings = daily
        rig.ringer.sync(paired, now = beforeThePlan, zone = paris)
        val parisAt = rig.scheduler.scheduled["reminder.rem_a.repeat"]!!.second
        val parisId = rig.scheduler.scheduled["reminder.rem_a.repeat"]!!.first.alarmId
        assertEquals(Instant.parse("2026-11-19T08:00:00Z"), parisAt)

        // Timezone shift: Paris -> New York moves the daily alarm and changes its alarmId.
        rig.ringer.sync(paired, now = beforeThePlan, zone = newYork)
        val nyAt = rig.scheduler.scheduled["reminder.rem_a.repeat"]!!.second
        val nyId = rig.scheduler.scheduled["reminder.rem_a.repeat"]!!.first.alarmId
        assertNotEquals(parisId, nyId)
        assertEquals(Instant.parse("2026-11-19T14:00:00Z"), nyAt)

        // After day 1 fires, syncing schedules day 2 in the same zone with the same alarmId.
        val afterDay1 = Instant.parse("2026-11-19T14:05:00Z")
        rig.ringer.sync(paired, now = afterDay1, zone = newYork)
        assertEquals(nyId, rig.scheduler.scheduled["reminder.rem_a.repeat"]!!.first.alarmId)
        assertEquals(Instant.parse("2026-11-20T14:00:00Z"), rig.scheduler.scheduled["reminder.rem_a.repeat"]!!.second)
    }

    @Test fun revokingBothNotificationsAndExactAlarmsStillReportsEmptyHeld() = runBlocking {
        val rig = Rig(exactAllowed = true)
        rig.api.nextRings = plan()
        rig.ringer.sync(paired, now = beforeThePlan, zone = paris)
        assertEquals(3, rig.api.ringings.last().held?.size)

        rig.permission.allowed = false
        rig.scheduler.exactAllowed = false
        rig.scheduler.failSchedule = true
        rig.ringer.sync(paired, now = beforeThePlan, zone = paris)
        val report = rig.api.ringings.last()
        assertEquals(emptyList<Any>(), report.held)
        assertEquals(true, report.isAlarmRefused)
        assertEquals(false, report.isAllowed)
    }
}
