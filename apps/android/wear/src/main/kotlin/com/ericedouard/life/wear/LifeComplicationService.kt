package com.ericedouard.life.wear

import android.app.PendingIntent
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import androidx.wear.watchface.complications.data.ComplicationData
import androidx.wear.watchface.complications.data.ComplicationType
import androidx.wear.watchface.complications.data.LongTextComplicationData
import androidx.wear.watchface.complications.data.PlainComplicationText
import androidx.wear.watchface.complications.data.RangedValueComplicationData
import androidx.wear.watchface.complications.data.ShortTextComplicationData
import androidx.wear.watchface.complications.datasource.ComplicationDataSourceService
import androidx.wear.watchface.complications.datasource.ComplicationDataSourceUpdateRequester
import androidx.wear.watchface.complications.datasource.ComplicationDataTimeline
import androidx.wear.watchface.complications.datasource.ComplicationRequest
import androidx.wear.watchface.complications.datasource.TimeInterval
import androidx.wear.watchface.complications.datasource.TimelineEntry
import com.ericedouard.life.watch.ComplicationReading
import com.ericedouard.life.watch.WatchRecordingGlance
import java.time.Instant

/**
 * Watch face complication showing Life pendant/waiting status and temporary 1-minute action outcome notes
 * (`C146` & `C147`). Delivers a [ComplicationDataTimeline] whenever a [com.ericedouard.life.watch.FaceNote]
 * is active so Wear OS reverts automatically to normal status after 60s even in Doze or after process kill.
 */
class LifeComplicationService : ComplicationDataSourceService() {
    override fun getPreviewData(type: ComplicationType): ComplicationData? {
        val sample = ComplicationReading(
            shortText = "Rec",
            shortTitle = "84%",
            longText = "Recording · 84%",
            contentDescription = "Life. Recording. Battery 84%",
            batteryPercent = 84,
        )
        return buildData(type, sample, tapAction = null)
    }

    override fun onComplicationRequest(
        request: ComplicationRequest,
        listener: ComplicationRequestListener,
    ) {
        val store = WatchSnapshotStore.of(applicationContext)
        val snapshot = store.snapshot.value
        val note = store.faceNote.value
        val now = System.currentTimeMillis()
        val normalReading = ComplicationReading.of(snapshot = snapshot, note = null, nowMillis = now)
        val defaultData = buildData(request.complicationType, normalReading, tapIntent(normalReading.toggleRequest))
        if (defaultData == null) {
            listener.onComplicationData(null)
            return
        }
        val activeNote = note?.takeIf { it.isActive(now) }
        if (activeNote != null) {
            val noteReading = ComplicationReading.of(snapshot = snapshot, note = activeNote, nowMillis = now)
            val noteData = buildData(request.complicationType, noteReading, tapIntent(noteReading.toggleRequest))
            if (noteData != null) {
                val timeline = ComplicationDataTimeline(
                    defaultComplicationData = defaultData,
                    timelineEntries = listOf(
                        TimelineEntry(
                            validity = TimeInterval(
                                start = Instant.ofEpochMilli(now),
                                end = Instant.ofEpochMilli(activeNote.untilMillis),
                            ),
                            complicationData = noteData,
                        ),
                    ),
                )
                listener.onComplicationDataTimeline(timeline)
                return
            }
        }
        listener.onComplicationData(defaultData)
    }

    private fun tapIntent(toggle: WatchRecordingGlance.Request?): PendingIntent {
        val intent = Intent(applicationContext, WearMainActivity::class.java).apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
            if (toggle != null) {
                putExtra(
                    WearMainActivity.EXTRA_COMPLICATION_TOGGLE,
                    if (toggle == WatchRecordingGlance.Request.Resume) WearMainActivity.TOGGLE_RESUME else WearMainActivity.TOGGLE_PAUSE,
                )
            }
        }
        val requestCode = when (toggle) {
            WatchRecordingGlance.Request.Resume -> 101
            WatchRecordingGlance.Request.Pause -> 102
            null -> 100
        }
        return PendingIntent.getActivity(
            applicationContext,
            requestCode,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
    }

    private fun buildData(
        type: ComplicationType,
        reading: ComplicationReading,
        tapAction: PendingIntent?,
    ): ComplicationData? {
        val description = PlainComplicationText.Builder(reading.contentDescription).build()
        return when (type) {
            ComplicationType.SHORT_TEXT -> ShortTextComplicationData.Builder(
                text = PlainComplicationText.Builder(reading.shortText).build(),
                contentDescription = description,
            ).apply {
                reading.shortTitle?.let { setTitle(PlainComplicationText.Builder(it).build()) }
                tapAction?.let(::setTapAction)
            }.build()

            ComplicationType.LONG_TEXT -> LongTextComplicationData.Builder(
                text = PlainComplicationText.Builder(reading.longText).build(),
                contentDescription = description,
            ).apply {
                tapAction?.let(::setTapAction)
            }.build()

            ComplicationType.RANGED_VALUE -> RangedValueComplicationData.Builder(
                value = (reading.batteryPercent ?: 0).toFloat(),
                min = 0f,
                max = 100f,
                contentDescription = description,
            ).apply {
                setText(PlainComplicationText.Builder(reading.shortText).build())
                reading.shortTitle?.let { setTitle(PlainComplicationText.Builder(it).build()) }
                tapAction?.let(::setTapAction)
            }.build()

            else -> null
        }
    }

    companion object {
        /** Requests an immediate refresh of all active Life complications on this watch. */
        fun requestUpdate(context: Context) {
            runCatching {
                val app = context.applicationContext
                ComplicationDataSourceUpdateRequester
                    .create(app, ComponentName(app, LifeComplicationService::class.java))
                    .requestUpdateAll()
            }
        }
    }
}
