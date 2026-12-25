package com.ericedouard.life.health

import android.content.Context
import android.content.Intent
import android.provider.Settings
import androidx.core.net.toUri
import androidx.health.connect.client.HealthConnectClient
import androidx.health.connect.client.permission.HealthPermission
import androidx.health.connect.client.records.ActiveCaloriesBurnedRecord
import androidx.health.connect.client.records.ExerciseSessionRecord
import androidx.health.connect.client.records.SleepSessionRecord
import androidx.health.connect.client.request.AggregateRequest
import androidx.health.connect.client.request.ReadRecordsRequest
import androidx.health.connect.client.time.TimeRangeFilter
import java.time.Instant

/**
 * Thin Android wrapper around Health Connect (`androidx.health.connect:connect-client`).
 * Read-only: never writes records, never caches raw health data to disk.
 */
object HealthConnectReader {
    private const val PROVIDER_PACKAGE = "com.google.android.apps.healthdata"

    val readPermissions: Set<String> = setOf(
        HealthPermission.getReadPermission(SleepSessionRecord::class),
        HealthPermission.getReadPermission(ExerciseSessionRecord::class),
        HealthPermission.getReadPermission(ActiveCaloriesBurnedRecord::class),
    )

    fun availability(context: Context): HealthAvailability = runCatching {
        when (HealthConnectClient.getSdkStatus(context, PROVIDER_PACKAGE)) {
            HealthConnectClient.SDK_AVAILABLE -> HealthAvailability.Available
            HealthConnectClient.SDK_UNAVAILABLE_PROVIDER_UPDATE_REQUIRED -> HealthAvailability.UpdateRequired
            else -> HealthAvailability.Unavailable
        }
    }.getOrDefault(HealthAvailability.Unavailable)

    suspend fun grantedPermissions(context: Context): Set<String> {
        if (availability(context) != HealthAvailability.Available) return emptySet()
        return HealthConnectClient.getOrCreate(context).permissionController.getGrantedPermissions()
    }

    suspend fun readSleep(context: Context, fromMs: Long, toMs: Long): List<HealthMeasurement.Sleep> {
        val client = HealthConnectClient.getOrCreate(context)
        val filter = TimeRangeFilter.between(Instant.ofEpochMilli(fromMs), Instant.ofEpochMilli(toMs))
        val out = mutableListOf<HealthMeasurement.Sleep>()
        var pageToken: String? = null
        do {
            val response = client.readRecords(
                ReadRecordsRequest(
                    recordType = SleepSessionRecord::class,
                    timeRangeFilter = filter,
                    pageToken = pageToken,
                ),
            )
            for (record in response.records) {
                val stages = record.stages.map { Triple(it.startTime.toEpochMilli(), it.endTime.toEpochMilli(), it.stage) }
                out += HealthMeasurement.sleepOf(
                    sessionId = record.metadata.id,
                    sessionStartMs = record.startTime.toEpochMilli(),
                    sessionEndMs = record.endTime.toEpochMilli(),
                    stages = stages,
                )
            }
            pageToken = response.pageToken
        } while (pageToken != null)
        return out
    }

    suspend fun readWorkouts(
        context: Context,
        fromMs: Long,
        toMs: Long,
        includeCalories: Boolean,
    ): List<HealthMeasurement.Workout> {
        val client = HealthConnectClient.getOrCreate(context)
        val filter = TimeRangeFilter.between(Instant.ofEpochMilli(fromMs), Instant.ofEpochMilli(toMs))
        val out = mutableListOf<HealthMeasurement.Workout>()
        var pageToken: String? = null
        do {
            val response = client.readRecords(
                ReadRecordsRequest(
                    recordType = ExerciseSessionRecord::class,
                    timeRangeFilter = filter,
                    pageToken = pageToken,
                ),
            )
            for (record in response.records) {
                val kcal = if (includeCalories) {
                    runCatching {
                        val agg = client.aggregate(
                            AggregateRequest(
                                metrics = setOf(ActiveCaloriesBurnedRecord.ACTIVE_CALORIES_TOTAL),
                                timeRangeFilter = TimeRangeFilter.between(record.startTime, record.endTime),
                            ),
                        )
                        agg[ActiveCaloriesBurnedRecord.ACTIVE_CALORIES_TOTAL]?.inKilocalories
                    }.getOrNull()
                } else {
                    null
                }
                HealthMeasurement.workoutOf(
                    sessionId = record.metadata.id,
                    startMs = record.startTime.toEpochMilli(),
                    endMs = record.endTime.toEpochMilli(),
                    exerciseType = record.exerciseType,
                    kcal = kcal,
                )?.let(out::add)
            }
            pageToken = response.pageToken
        } while (pageToken != null)
        return out
    }

    /** Opens Health Connect settings so the owner can change or revoke read permissions. */
    fun openSettings(context: Context) {
        val intent = Intent(HealthConnectClient.ACTION_HEALTH_CONNECT_SETTINGS)
        if (runCatching { context.startActivity(intent) }.isFailure) {
            runCatching {
                context.startActivity(
                    Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, "package:${context.packageName}".toUri()),
                )
            }
        }
    }

    /** Opens the Health Connect listing in Play Store when an update or install is required. */
    fun openUpdate(context: Context) {
        val market = Intent(Intent.ACTION_VIEW, "market://details?id=$PROVIDER_PACKAGE".toUri())
            .setPackage("com.android.vending")
        if (runCatching { context.startActivity(market) }.isFailure) {
            runCatching {
                context.startActivity(
                    Intent(Intent.ACTION_VIEW, "https://play.google.com/store/apps/details?id=$PROVIDER_PACKAGE".toUri()),
                )
            }
        }
    }
}
