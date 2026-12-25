package com.ericedouard.life.health

import androidx.health.connect.client.records.ExerciseSessionRecord
import androidx.health.connect.client.records.SleepSessionRecord
import java.time.Instant
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/** Sleep stages matching the voice server's `POST /apple-health` contract (`SleepStage`). */
enum class HealthStage(val wire: String) {
    InBed("in_bed"),
    Awake("awake"),
    Core("core"),
    Deep("deep"),
    Rem("rem"),
    Asleep("asleep"),
}

/** Measurement kinds accepted by `POST /apple-health`. */
enum class HealthKind(val wire: String) {
    Sleep("sleep"),
    Workout("workout"),
}

/**
 * One read-only health measurement matching `apps/voice-server/src/routes/apple-health.ts`.
 * Raw measurements are streamed straight to the paired computer and never written to disk or backups.
 */
sealed class HealthMeasurement {
    abstract val id: String
    abstract val startAtMs: Long
    abstract val endAtMs: Long
    abstract val kind: HealthKind

    data class Sleep(
        override val id: String,
        override val startAtMs: Long,
        override val endAtMs: Long,
        val stage: HealthStage,
    ) : HealthMeasurement() {
        override val kind: HealthKind get() = HealthKind.Sleep
    }

    data class Workout(
        override val id: String,
        override val startAtMs: Long,
        override val endAtMs: Long,
        val activity: String,
        val kcal: Double? = null,
    ) : HealthMeasurement() {
        override val kind: HealthKind get() = HealthKind.Workout
    }

    /** Encodes only each kind's accepted fields so the payload stays identical to `AppleHealthMeasurement`. */
    fun toJson(): JsonObject = buildJsonObject {
        put("id", id)
        put("kind", kind.wire)
        put("startAt", Instant.ofEpochMilli(startAtMs).toString())
        put("endAt", Instant.ofEpochMilli(endAtMs).toString())
        when (this@HealthMeasurement) {
            is Sleep -> put("stage", stage.wire)
            is Workout -> {
                put("activity", activity)
                kcal?.let { put("kcal", it) }
            }
        }
    }

    /** Whether this record satisfies every server bound before upload. */
    fun isValid(): Boolean {
        if (id.isEmpty() || id.length > MAX_ID_LENGTH) return false
        if (endAtMs < startAtMs) return false
        return when (this) {
            is Sleep -> true
            is Workout -> activity.length in 1..MAX_ACTIVITY_LENGTH &&
                ACTIVITY_SHAPE.matches(activity) &&
                (kcal == null || (kcal.isFinite() && kcal >= 0.0))
        }
    }

    companion object {
        const val MAX_CHUNK_SIZE = 1000
        const val MAX_ID_LENGTH = 200
        const val MAX_ACTIVITY_LENGTH = 80
        const val OVERLAP_MILLIS = 7L * 24L * 60L * 60L * 1_000L
        const val INITIAL_LOOKBACK_MILLIS = 30L * 24L * 60L * 60L * 1_000L
        private val ACTIVITY_SHAPE = Regex("^[a-z]+(?:_[a-z]+)*$")

        /**
         * Lower bound for the next read. Re-reads a 7-day overlap once a cursor exists, or the last 30 days on first
         * sync (stays within Health Connect's default 30-day window without requiring historical read permission).
         */
        fun queryStartOf(syncedThroughMs: Long?, nowMs: Long): Long =
            if (syncedThroughMs != null) syncedThroughMs - OVERLAP_MILLIS else nowMs - INITIAL_LOOKBACK_MILLIS

        /** End-time order makes each accepted chunk's last `endAtMs` a resumable cursor across overlapping sleeps. */
        fun chunksOf(measurements: List<HealthMeasurement>, maxSize: Int = MAX_CHUNK_SIZE): List<List<HealthMeasurement>> {
            val ordered = measurements
                .filter(HealthMeasurement::isValid)
                .sortedWith(compareBy<HealthMeasurement>({ it.endAtMs }, { it.id }))
            if (ordered.isEmpty()) return emptyList()
            val size = maxSize.coerceIn(1, MAX_CHUNK_SIZE)
            return ordered.chunked(size)
        }

        /** Encodes one chunk as the `POST /apple-health` request body. */
        fun encodeBody(chunk: List<HealthMeasurement>): JsonObject = buildJsonObject {
            put("measurements", JsonArray(chunk.map(HealthMeasurement::toJson)))
        }

        /**
         * Maps Health Connect `SleepSessionRecord.STAGE_TYPE_*` values to the server's `SleepStage`.
         */
        fun sleepStageOf(stageType: Int): HealthStage? = when (stageType) {
            SleepSessionRecord.STAGE_TYPE_AWAKE -> HealthStage.Awake
            SleepSessionRecord.STAGE_TYPE_SLEEPING -> HealthStage.Asleep
            SleepSessionRecord.STAGE_TYPE_LIGHT -> HealthStage.Core
            SleepSessionRecord.STAGE_TYPE_DEEP -> HealthStage.Deep
            SleepSessionRecord.STAGE_TYPE_REM -> HealthStage.Rem
            SleepSessionRecord.STAGE_TYPE_AWAKE_IN_BED -> HealthStage.InBed
            else -> null
        }

        /** Builds sleep measurements for one session; falls back to one `asleep` span when stage breakdown is empty. */
        fun sleepOf(
            sessionId: String,
            sessionStartMs: Long,
            sessionEndMs: Long,
            stages: List<Triple<Long, Long, Int>>,
        ): List<HealthMeasurement.Sleep> {
            val cleanId = sessionId.trim().take(MAX_ID_LENGTH)
            if (cleanId.isEmpty() || sessionEndMs < sessionStartMs) return emptyList()
            if (stages.isEmpty()) {
                return listOf(HealthMeasurement.Sleep(cleanId, sessionStartMs, sessionEndMs, HealthStage.Asleep))
            }
            return stages.mapIndexedNotNull { index, (startMs, endMs, type) ->
                val stage = sleepStageOf(type) ?: return@mapIndexedNotNull null
                if (endMs < startMs) return@mapIndexedNotNull null
                val suffix = ":$index"
                val id = cleanId.take(MAX_ID_LENGTH - suffix.length) + suffix
                HealthMeasurement.Sleep(id, startMs, endMs, stage)
            }
        }

        /**
         * Maps Health Connect `ExerciseSessionRecord.EXERCISE_TYPE_*` values to the activity names used by
         * `AppleHealthMeasurement.activityOf` (matching `^[a-z]+(?:_[a-z]+)*$`).
         */
        fun workoutActivityOf(exerciseType: Int): String = when (exerciseType) {
            ExerciseSessionRecord.EXERCISE_TYPE_RUNNING,
            ExerciseSessionRecord.EXERCISE_TYPE_RUNNING_TREADMILL,
            -> "running"
            ExerciseSessionRecord.EXERCISE_TYPE_WALKING -> "walking"
            ExerciseSessionRecord.EXERCISE_TYPE_BIKING,
            ExerciseSessionRecord.EXERCISE_TYPE_BIKING_STATIONARY,
            -> "cycling"
            ExerciseSessionRecord.EXERCISE_TYPE_SWIMMING_OPEN_WATER,
            ExerciseSessionRecord.EXERCISE_TYPE_SWIMMING_POOL,
            -> "swimming"
            ExerciseSessionRecord.EXERCISE_TYPE_STRENGTH_TRAINING,
            ExerciseSessionRecord.EXERCISE_TYPE_WEIGHTLIFTING,
            -> "strength_training"
            ExerciseSessionRecord.EXERCISE_TYPE_HIKING -> "hiking"
            ExerciseSessionRecord.EXERCISE_TYPE_YOGA -> "yoga"
            ExerciseSessionRecord.EXERCISE_TYPE_HIGH_INTENSITY_INTERVAL_TRAINING -> "hiit"
            else -> "other"
        }

        /** Builds one workout measurement, dropping negative or non-finite calorie readings. */
        fun workoutOf(
            sessionId: String,
            startMs: Long,
            endMs: Long,
            exerciseType: Int,
            kcal: Double?,
        ): HealthMeasurement.Workout? {
            val cleanId = sessionId.trim().take(MAX_ID_LENGTH)
            if (cleanId.isEmpty() || endMs < startMs) return null
            val cleanKcal = kcal?.takeIf { it.isFinite() && it >= 0.0 }
            return HealthMeasurement.Workout(cleanId, startMs, endMs, workoutActivityOf(exerciseType), cleanKcal)
        }
    }
}
