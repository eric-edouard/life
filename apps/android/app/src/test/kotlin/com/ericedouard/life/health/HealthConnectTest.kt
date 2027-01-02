package com.ericedouard.life.health

import androidx.health.connect.client.records.ExerciseSessionRecord
import androidx.health.connect.client.records.SleepSessionRecord
import com.ericedouard.life.FakePreferences
import com.ericedouard.life.maclink.Pairing
import com.ericedouard.life.onboarding.PermissionRefusals
import com.ericedouard.life.pairing.PairingStore
import com.sun.net.httpserver.HttpServer
import java.io.File
import java.net.InetSocketAddress
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.double
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import com.ericedouard.life.signedVoice
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Pure JVM checks for Health Connect wire schema, cursor/unpair resets, availability, and opt-out guards (O2a). */
class HealthConnectTest {
    private val originMs = 1_700_000_000_000L

    @Test fun encodesOnlyEachKindsFieldsMatchingServerContract() {
        val sleep = HealthMeasurement.Sleep("birch-sleep", originMs, originMs + 60_000L, HealthStage.Rem).toJson()
        assertEquals(setOf("id", "kind", "startAt", "endAt", "stage"), sleep.keys)
        assertEquals("sleep", sleep["kind"]?.jsonPrimitive?.content)
        assertEquals("rem", sleep["stage"]?.jsonPrimitive?.content)
        assertEquals("2023-11-14T22:13:20Z", sleep["startAt"]?.jsonPrimitive?.content)

        val workoutWithKcal = HealthMeasurement.Workout("cedar-run", originMs, originMs + 3_600_000L, "running", 240.5).toJson()
        assertEquals(setOf("id", "kind", "startAt", "endAt", "activity", "kcal"), workoutWithKcal.keys)
        assertEquals("workout", workoutWithKcal["kind"]?.jsonPrimitive?.content)
        assertEquals("running", workoutWithKcal["activity"]?.jsonPrimitive?.content)
        assertEquals(240.5, workoutWithKcal["kcal"]?.jsonPrimitive?.double ?: -1.0, 0.0001)

        val workoutNoKcal = HealthMeasurement.Workout("maple-yoga", originMs, originMs + 1_800_000L, "yoga", null).toJson()
        assertEquals(setOf("id", "kind", "startAt", "endAt", "activity"), workoutNoKcal.keys)
        assertFalse("kcal" in workoutNoKcal)
    }

    @Test fun mapsStagesActivitiesAndDropsInvalidRecords() {
        val stages = listOf(
            Triple(originMs, originMs + 60_000L, SleepSessionRecord.STAGE_TYPE_AWAKE),
            Triple(originMs + 60_000L, originMs + 120_000L, SleepSessionRecord.STAGE_TYPE_LIGHT),
            Triple(originMs + 120_000L, originMs + 180_000L, SleepSessionRecord.STAGE_TYPE_DEEP),
            Triple(originMs + 180_000L, originMs + 240_000L, SleepSessionRecord.STAGE_TYPE_REM),
            Triple(originMs + 240_000L, originMs + 300_000L, SleepSessionRecord.STAGE_TYPE_AWAKE_IN_BED),
            Triple(originMs + 300_000L, originMs + 360_000L, SleepSessionRecord.STAGE_TYPE_OUT_OF_BED),
            Triple(originMs + 360_000L, originMs + 420_000L, SleepSessionRecord.STAGE_TYPE_SLEEPING),
        )
        val mapped = HealthMeasurement.sleepOf("oakridge-session", originMs, originMs + 420_000L, stages)
        assertEquals(
            listOf(
                HealthStage.Awake,
                HealthStage.Core,
                HealthStage.Deep,
                HealthStage.Rem,
                HealthStage.InBed,
                HealthStage.Asleep,
            ),
            mapped.map { it.stage },
        )
        assertTrue(mapped.all { it.id.length <= HealthMeasurement.MAX_ID_LENGTH })

        val fallback = HealthMeasurement.sleepOf("birch-raw", originMs, originMs + 3_600_000L, emptyList())
        assertEquals(listOf(HealthStage.Asleep), fallback.map { it.stage })

        val longId = "x".repeat(250)
        val clamped = HealthMeasurement.sleepOf(longId, originMs, originMs + 1000L, listOf(Triple(originMs, originMs + 1000L, SleepSessionRecord.STAGE_TYPE_DEEP)))
        assertEquals(HealthMeasurement.MAX_ID_LENGTH, clamped.single().id.length)

        assertEquals("running", HealthMeasurement.workoutActivityOf(ExerciseSessionRecord.EXERCISE_TYPE_RUNNING))
        assertEquals("running", HealthMeasurement.workoutActivityOf(ExerciseSessionRecord.EXERCISE_TYPE_RUNNING_TREADMILL))
        assertEquals("walking", HealthMeasurement.workoutActivityOf(ExerciseSessionRecord.EXERCISE_TYPE_WALKING))
        assertEquals("cycling", HealthMeasurement.workoutActivityOf(ExerciseSessionRecord.EXERCISE_TYPE_BIKING))
        assertEquals("swimming", HealthMeasurement.workoutActivityOf(ExerciseSessionRecord.EXERCISE_TYPE_SWIMMING_POOL))
        assertEquals("strength_training", HealthMeasurement.workoutActivityOf(ExerciseSessionRecord.EXERCISE_TYPE_STRENGTH_TRAINING))
        assertEquals("strength_training", HealthMeasurement.workoutActivityOf(ExerciseSessionRecord.EXERCISE_TYPE_WEIGHTLIFTING))
        assertEquals("hiking", HealthMeasurement.workoutActivityOf(ExerciseSessionRecord.EXERCISE_TYPE_HIKING))
        assertEquals("yoga", HealthMeasurement.workoutActivityOf(ExerciseSessionRecord.EXERCISE_TYPE_YOGA))
        assertEquals("hiit", HealthMeasurement.workoutActivityOf(ExerciseSessionRecord.EXERCISE_TYPE_HIGH_INTENSITY_INTERVAL_TRAINING))
        assertEquals("other", HealthMeasurement.workoutActivityOf(999))

        assertNull(HealthMeasurement.workoutOf("bad-range", originMs + 1000L, originMs, ExerciseSessionRecord.EXERCISE_TYPE_RUNNING, 10.0))
        assertNull(HealthMeasurement.workoutOf("   ", originMs, originMs + 1000L, ExerciseSessionRecord.EXERCISE_TYPE_RUNNING, 10.0))
        assertNull(HealthMeasurement.workoutOf("neg-kcal", originMs, originMs + 1000L, ExerciseSessionRecord.EXERCISE_TYPE_RUNNING, -5.0)?.kcal)
        assertNull(HealthMeasurement.workoutOf("nan-kcal", originMs, originMs + 1000L, ExerciseSessionRecord.EXERCISE_TYPE_RUNNING, Double.NaN)?.kcal)
    }

    @Test fun chunksInEndOrderAndComputesSafeQueryWindow() {
        val items = (0 until 2001).reversed().map { idx ->
            HealthMeasurement.Sleep(
                id = "sleep-$idx",
                startAtMs = originMs + idx * 3_600_000L,
                endAtMs = originMs + (idx + 1) * 3_600_000L,
                stage = HealthStage.Asleep,
            )
        }
        val chunks = HealthMeasurement.chunksOf(items)
        assertEquals(listOf(1000, 1000, 1), chunks.map { it.size })
        assertEquals("sleep-0", chunks[0][0].id)
        val acknowledged = chunks[0].last().endAtMs
        assertEquals(acknowledged - HealthMeasurement.OVERLAP_MILLIS, HealthMeasurement.queryStartOf(acknowledged, originMs))
        assertEquals(originMs - HealthMeasurement.INITIAL_LOOKBACK_MILLIS, HealthMeasurement.queryStartOf(null, originMs))
        assertTrue(chunks[1][0].endAtMs > acknowledged)
        assertTrue(HealthMeasurement.chunksOf(emptyList()).isEmpty())
    }

    @Test fun syncAdvancesCursorOnlyAfterUploadAndResetsOnUnpair() = runBlocking {
        val prefs = FakePreferences()
        val store = HealthCursorStore(prefs)
        assertTrue(HealthCursorStore.PREFIX in PairingStore.OF_PAIRING)

        val sleepSample = HealthMeasurement.Sleep("birch-1", originMs, originMs + 3_600_000L, HealthStage.Deep)
        val workoutSample = HealthMeasurement.Workout("cedar-1", originMs, originMs + 1_800_000L, "walking", 95.0)
        val uploaded = mutableListOf<List<String>>()
        var failUploads = true

        val sync = HealthSync(
            availability = { HealthAvailability.Available },
            grantedPermissions = { HealthPermissions.ALL },
            cursors = store,
            currentPairingId = { "pair-birch" },
            readSleep = { _, _ -> listOf(sleepSample) },
            readWorkouts = { _, _, includeCalories ->
                assertTrue(includeCalories)
                listOf(workoutSample)
            },
            nowMs = { originMs + 7_200_000L },
        )

        val failed = sync.sync { throw RuntimeException("offline") }
        assertEquals(HealthSync.Outcome.Failed, failed)
        assertNull(store.syncedThrough(HealthKind.Sleep))
        assertNull(store.syncedThrough(HealthKind.Workout))

        failUploads = false
        val ok = sync.sync { chunk ->
            if (failUploads) throw RuntimeException("offline")
            uploaded += chunk.map { it.id }
        }
        assertEquals(HealthSync.Outcome.Synced(2), ok)
        assertEquals(listOf(listOf("birch-1"), listOf("cedar-1")), uploaded)
        assertEquals(sleepSample.endAtMs, store.syncedThrough(HealthKind.Sleep))
        assertEquals(workoutSample.endAtMs, store.syncedThrough(HealthKind.Workout))

        store.setEnabled(false)
        assertNull(store.syncedThrough(HealthKind.Sleep))
        assertNull(store.syncedThrough(HealthKind.Workout))

        store.setSyncedThrough(HealthKind.Sleep, originMs)
        store.reset()
        assertTrue(store.isEnabled.value)
        assertNull(store.syncedThrough(HealthKind.Sleep))
    }

    @Test fun syncSkipsOnUnavailableOptOutRevokedAndPairingChange() = runBlocking {
        val prefs = FakePreferences()
        val store = HealthCursorStore(prefs)
        var readCalls = 0
        var uploadCalls = 0

        val unavailable = HealthSync(
            availability = { HealthAvailability.Unavailable },
            grantedPermissions = { HealthPermissions.ALL },
            cursors = store,
            currentPairingId = { "pair-1" },
            readSleep = { _, _ -> readCalls++; emptyList() },
            readWorkouts = { _, _, _ -> readCalls++; emptyList() },
        )
        assertEquals(HealthSync.Outcome.Skipped(HealthSync.SkipReason.Unavailable), unavailable.sync { uploadCalls++ })

        val updateRequired = HealthSync(
            availability = { HealthAvailability.UpdateRequired },
            grantedPermissions = { HealthPermissions.ALL },
            cursors = store,
            currentPairingId = { "pair-1" },
            readSleep = { _, _ -> readCalls++; emptyList() },
            readWorkouts = { _, _, _ -> readCalls++; emptyList() },
        )
        assertEquals(HealthSync.Outcome.Skipped(HealthSync.SkipReason.Unavailable), updateRequired.sync { uploadCalls++ })

        val revoked = HealthSync(
            availability = { HealthAvailability.Available },
            grantedPermissions = { emptySet() },
            cursors = store,
            currentPairingId = { "pair-1" },
            readSleep = { _, _ -> readCalls++; emptyList() },
            readWorkouts = { _, _, _ -> readCalls++; emptyList() },
        )
        assertEquals(HealthSync.Outcome.Skipped(HealthSync.SkipReason.NoPermission), revoked.sync { uploadCalls++ })

        store.setEnabled(false)
        val optedOut = HealthSync(
            availability = { HealthAvailability.Available },
            grantedPermissions = { HealthPermissions.ALL },
            cursors = store,
            currentPairingId = { "pair-1" },
            readSleep = { _, _ -> readCalls++; emptyList() },
            readWorkouts = { _, _, _ -> readCalls++; emptyList() },
        )
        assertEquals(HealthSync.Outcome.Skipped(HealthSync.SkipReason.OptedOut), optedOut.sync { uploadCalls++ })
        assertEquals(0, readCalls)
        assertEquals(0, uploadCalls)

        // Partial permission without calories still uploads workouts with kcal omitted.
        store.setEnabled(true)
        var caloriesRequested = true
        val partial = HealthSync(
            availability = { HealthAvailability.Available },
            grantedPermissions = { setOf(HealthPermissions.READ_EXERCISE) },
            cursors = store,
            currentPairingId = { "pair-1" },
            readSleep = { _, _ -> readCalls++; emptyList() },
            readWorkouts = { _, _, includeCalories ->
                caloriesRequested = includeCalories
                listOf(HealthMeasurement.Workout("maple-walk", originMs, originMs + 60_000L, "walking", null))
            },
            nowMs = { originMs + 120_000L },
        )
        assertEquals(HealthSync.Outcome.Synced(1), partial.sync { uploadCalls++ })
        assertFalse(caloriesRequested)
        assertEquals(0, readCalls)
        assertEquals(1, uploadCalls)

        // Re-pair mid-upload must not write a cursor for the new pairing.
        store.reset()
        var activePairing = "pair-old"
        val raceSync = HealthSync(
            availability = { HealthAvailability.Available },
            grantedPermissions = { setOf(HealthPermissions.READ_SLEEP) },
            cursors = store,
            currentPairingId = { activePairing },
            readSleep = { _, _ -> listOf(HealthMeasurement.Sleep("birch-race", originMs, originMs + 60_000L, HealthStage.Core)) },
            readWorkouts = { _, _, _ -> emptyList() },
            nowMs = { originMs + 120_000L },
        )
        val outcome = raceSync.sync { activePairing = "pair-new" }
        assertEquals(HealthSync.Outcome.Skipped(HealthSync.SkipReason.PairingChanged), outcome)
        assertNull(store.syncedThrough(HealthKind.Sleep))
    }

    @Test fun syncRejectsExpectedPairingMismatchAndReturnsNonRetriableOnSecurityException() = runBlocking {
        val prefs = FakePreferences()
        val store = HealthCursorStore(prefs)
        var readCalls = 0
        var uploadCalls = 0

        val mismatch = HealthSync(
            availability = { HealthAvailability.Available },
            grantedPermissions = { HealthPermissions.ALL },
            cursors = store,
            currentPairingId = { "pair-current" },
            readSleep = { _, _ -> readCalls++; emptyList() },
            readWorkouts = { _, _, _ -> readCalls++; emptyList() },
        )
        assertEquals(
            HealthSync.Outcome.Skipped(HealthSync.SkipReason.PairingChanged),
            mismatch.sync(expectedPairingId = "pair-stale") { uploadCalls++ },
        )
        assertEquals(0, readCalls)
        assertEquals(0, uploadCalls)

        val grantedBlocked = HealthSync(
            availability = { HealthAvailability.Available },
            grantedPermissions = { throw SecurityException("background read denied") },
            cursors = store,
            currentPairingId = { "pair-current" },
            readSleep = { _, _ -> readCalls++; emptyList() },
            readWorkouts = { _, _, _ -> readCalls++; emptyList() },
        )
        assertEquals(
            HealthSync.Outcome.Skipped(HealthSync.SkipReason.BackgroundRestricted),
            grantedBlocked.sync(expectedPairingId = "pair-current") { uploadCalls++ },
        )

        val sleepBlocked = HealthSync(
            availability = { HealthAvailability.Available },
            grantedPermissions = { HealthPermissions.ALL },
            cursors = store,
            currentPairingId = { "pair-current" },
            readSleep = { _, _ -> throw SecurityException("READ_HEALTH_DATA_IN_BACKGROUND required") },
            readWorkouts = { _, _, _ -> readCalls++; emptyList() },
            nowMs = { originMs + 120_000L },
        )
        assertEquals(
            HealthSync.Outcome.Skipped(HealthSync.SkipReason.BackgroundRestricted),
            sleepBlocked.sync(expectedPairingId = "pair-current") { uploadCalls++ },
        )

        val workoutBlocked = HealthSync(
            availability = { HealthAvailability.Available },
            grantedPermissions = { setOf(HealthPermissions.READ_EXERCISE) },
            cursors = store,
            currentPairingId = { "pair-current" },
            readSleep = { _, _ -> emptyList() },
            readWorkouts = { _, _, _ -> throw SecurityException("READ_HEALTH_DATA_IN_BACKGROUND required") },
            nowMs = { originMs + 120_000L },
        )
        assertEquals(
            HealthSync.Outcome.Skipped(HealthSync.SkipReason.BackgroundRestricted),
            workoutBlocked.sync(expectedPairingId = "pair-current") { uploadCalls++ },
        )
        assertEquals(0, readCalls)
        assertEquals(0, uploadCalls)
    }

    @Test fun statusMatchesAvailabilityPermissionsAndToggle() {
        val all = HealthAccess.State(HealthPermissions.ALL)
        val none = HealthAccess.State()
        assertEquals(HealthStatus.Unavailable, HealthStatus.of(HealthAvailability.Unavailable, all, true))
        assertEquals(HealthStatus.Unavailable, HealthStatus.of(HealthAvailability.Unavailable, none.copy(isRefused = true), true))
        assertEquals(HealthStatus.UpdateRequired, HealthStatus.of(HealthAvailability.UpdateRequired, all, true))
        assertEquals(HealthStatus.NeedsPermission, HealthStatus.of(HealthAvailability.Available, none, true))
        assertEquals(HealthStatus.Refused, HealthStatus.of(HealthAvailability.Available, none.copy(isRefused = true), true))
        assertEquals(HealthStatus.Unread, HealthStatus.of(HealthAvailability.Available, none.copy(isUnread = true), true))
        assertEquals("what was known stays", HealthStatus.On, HealthStatus.of(HealthAvailability.Available, all.copy(isUnread = true), true))
        assertEquals(HealthStatus.Off, HealthStatus.of(HealthAvailability.Available, all, false))
        assertEquals(HealthStatus.Partial, HealthStatus.of(HealthAvailability.Available, HealthAccess.State(setOf(HealthPermissions.READ_SLEEP)), true))
        assertEquals(HealthStatus.On, HealthStatus.of(HealthAvailability.Available, all, true))
    }

    // Regression case: android-health-refusal-repeated.
    @Test fun aRefusalIsKeptUntilHeAllowsItInHealthConnect() = runBlocking {
        val prefs = FakePreferences()
        var held = emptySet<String>()
        fun access() = HealthAccess(PermissionRefusals(prefs)) { held }
        val health = access()
        assertFalse("never asked", health.refresh())
        assertFalse(health.state.value.isRefused)
        assertFalse(health.refresh(answer = emptySet()))
        assertTrue(health.state.value.isRefused)
        val restarted = access()
        assertTrue("the app started again", restarted.state.value.isRefused)
        assertFalse("back without allowing it", restarted.refresh())
        assertTrue(restarted.state.value.isRefused)
        held = setOf(HealthPermissions.READ_SLEEP)
        assertTrue("allowed there, so reading starts", restarted.refresh())
        assertFalse(restarted.state.value.isRefused)
        assertFalse("and starts once", restarted.refresh())
        held = emptySet()
        restarted.refresh()
        assertFalse("taken back there, it can be asked again", restarted.state.value.isRefused)
    }

    @Test fun aReadThatFailedIsNeitherARefusalNorOff() = runBlocking {
        var broken = true
        val health = HealthAccess(PermissionRefusals(FakePreferences())) { if (broken) error("no answer") else emptySet() }
        assertFalse(health.refresh(answer = emptySet()))
        assertEquals(HealthAccess.State(isUnread = true), health.state.value)
        broken = false
        health.refresh()
        assertEquals(HealthAccess.State(), health.state.value)
        assertTrue("his yes needs no second read", health.refresh(answer = HealthPermissions.ALL))
        broken = true
        health.refresh()
        assertEquals(HealthAccess.State(HealthPermissions.ALL, isUnread = true), health.state.value)
    }

    @Test fun manifestDeclaresOnlyReadOnlyHealthPermissionsAndRationale() {
        val manifest = File("src/main/AndroidManifest.xml").readText()
        val healthPerms = Regex("""android\.permission\.health\.[A-Z0-9_]+""").findAll(manifest).map { it.value }.toSet()
        assertEquals(HealthPermissions.ALL, healthPerms)
        assertFalse(healthPerms.any { "WRITE_" in it })
        assertTrue(manifest.contains("androidx.health.ACTION_SHOW_PERMISSIONS_RATIONALE"))
        assertTrue(manifest.contains("android.intent.action.VIEW_PERMISSION_USAGE"))
        assertTrue(manifest.contains("android.intent.category.HEALTH_PERMISSIONS"))
    }

    @Test fun healthApiPostsExpectedJsonToAppleHealthEndpoint() = runBlocking {
        var path = ""
        var auth = ""
        var body = ""
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.createContext("/apple-health") { ex ->
            path = "${ex.requestMethod} ${ex.requestURI.path}"
            auth = ex.requestHeaders.getFirst("authorization").orEmpty()
            body = ex.requestBody.readBytes().decodeToString()
            ex.sendResponseHeaders(200, 0)
            ex.responseBody.use { it.write("""{"stored":2}""".toByteArray()) }
        }
        server.start()
        try {
            val api = HealthAPI(Pairing("http://127.0.0.1:${server.address.port}", "tok-oakridge-123456"), signedVoice("tok-oakridge-123456"))
            api.upload(
                listOf(
                    HealthMeasurement.Sleep("birch-s1", originMs, originMs + 60_000L, HealthStage.Deep),
                    HealthMeasurement.Workout("cedar-w1", originMs, originMs + 120_000L, "hiking", 180.0),
                ),
            )
            assertEquals("POST /apple-health", path)
            assertEquals("Bearer tok-oakridge-123456", auth)
            val parsed = Json.parseToJsonElement(body).jsonObject["measurements"]!!.jsonArray
            assertEquals(2, parsed.size)
            assertEquals("deep", parsed[0].jsonObject["stage"]?.jsonPrimitive?.content)
            assertEquals("hiking", parsed[1].jsonObject["activity"]?.jsonPrimitive?.content)
            assertFalse(body.contains("null"))
        } finally {
            server.stop(0)
        }
    }
}
