package com.ericedouard.life.pendant

import com.ericedouard.life.connector.PendantThresholds

import android.Manifest
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.pm.PackageManager
import android.content.pm.PackageManager.PERMISSION_GRANTED
import android.view.View
import android.widget.RemoteViews
import com.ericedouard.life.R
import com.ericedouard.life.Store
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.combine

/** The pendant on his home screen (the iPhone's `RecordingWidget`); a tap opens its page. Drawn as what it says changes while the
 * app lives. Android asks again every half hour, so an app that ended leaves no "Syncing" behind for longer. */
class PendantWidget : AppWidgetProvider() {
    override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) {
        val store = Store.of(context)
        val pendant = store.pendant
        manager.updateAppWidget(ids, views(context, glance(context, pendant.status.value, pendant.chosen.value != null, pendant.isSyncOn, store.settings.phone.value)))
    }

    companion object {
        /** Disables the pendant home-screen widget when no pendant is paired, and re-enables it once paired. */
        fun setEnabled(context: Context, isEnabled: Boolean) {
            val state = if (isEnabled) {
                PackageManager.COMPONENT_ENABLED_STATE_ENABLED
            } else {
                PackageManager.COMPONENT_ENABLED_STATE_DISABLED
            }
            runCatching {
                context.packageManager.setComponentEnabledSetting(
                    ComponentName(context, PendantWidget::class.java),
                    state,
                    PackageManager.DONT_KILL_APP,
                )
            }
        }

        /** For as long as the app lives. */
        suspend fun follow(context: Context, store: Store) {
            val manager = AppWidgetManager.getInstance(context) ?: return
            val widget = ComponentName(context, PendantWidget::class.java)
            var shown: PendantGlance? = null
            val pendant = store.pendant
            combine(pendant.status, pendant.chosen, pendant.syncOn, store.settings.phone) { status, chosen, isSyncOn, settings ->
                { glance(context, status, chosen != null, isSyncOn, settings) } to status
            }.collectLatest { (glance, status) ->
                while (true) {
                    val next = glance()
                    if (next != shown) manager.updateAppWidget(widget, views(context, next))
                    shown = next
                    val now = System.currentTimeMillis()
                    delay((PendantGlance.changesAt(status, now) ?: return@collectLatest) - now)
                }
            }
        }

        private fun glance(context: Context, status: PendantStatus, hasPendant: Boolean, isSyncOn: Boolean, settings: PendantThresholds): PendantGlance {
            val isAllowed = SyncService.mayRun(isSyncOn = true) { context.checkSelfPermission(it) == PERMISSION_GRANTED }
            val now = System.currentTimeMillis()
            val reading = PendantReading.of(status, hasPendant, isSyncOn, if (isAllowed) NearbyAccess.Allowed else NearbyAccess.NotAsked, settings, now)
            return PendantGlance.of(reading, status.omi, now) { moment(context, it) }
        }

        internal fun views(context: Context, glance: PendantGlance) = RemoteViews(context.packageName, R.layout.pendant_widget).apply {
            setTextViewText(R.id.headline, glance.headline)
            setTextViewText(R.id.detail, glance.detail)
            setTextViewText(R.id.battery, glance.battery)
            setViewVisibility(R.id.detail, if (glance.detail.isEmpty()) View.GONE else View.VISIBLE)
            setViewVisibility(R.id.battery, if (glance.battery == null) View.GONE else View.VISIBLE)
            // By its name, not its value: the launcher follows dark mode by itself.
            setColor(
                R.id.dot, "setColorFilter",
                when (glance.tone) {
                    PendantGlance.Tone.Fine -> R.color.widget_ok
                    PendantGlance.Tone.NeedsHim -> R.color.widget_flag
                    PendantGlance.Tone.Off -> R.color.widget_muted
                },
            )
            setContentDescription(R.id.widget, glance.sentence)
            setOnClickPendingIntent(R.id.widget, pendantPage(context))
        }
    }
}
