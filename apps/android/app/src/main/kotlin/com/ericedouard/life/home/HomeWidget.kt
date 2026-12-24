package com.ericedouard.life.home

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.text.format.DateFormat
import android.view.View
import android.widget.RemoteViews
import androidx.core.net.toUri
import com.ericedouard.life.MainActivity
import com.ericedouard.life.R
import com.ericedouard.life.Store
import com.ericedouard.life.answers.HisClock
import com.ericedouard.life.shell.ScreenLink
import java.time.ZoneId

/**
 * Life on his home screen (`C168`, mirroring iPhone's `HomeWidget`): Small, Medium and Large layouts drawn strictly from
 * what the app last read (`HomeGlanceStore`). It asks Life nothing itself, no tap here sends anything, and once unpaired
 * it shows nothing of any owner data (only "Open Life").
 */
class HomeWidget : AppWidgetProvider() {
    override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) {
        render(context, manager, ids)
    }

    override fun onAppWidgetOptionsChanged(context: Context, manager: AppWidgetManager, appWidgetId: Int, newOptions: Bundle) {
        render(context, manager, intArrayOf(appWidgetId))
    }

    companion object {
        private val renderLock = Any()

        /** Serializes snapshot loading and widget publication so a slow background render never overwrites an unpair refresh. */
        internal fun renderSerialized(load: () -> HomeGlance?, publish: (HomeGlance?) -> Unit) {
            synchronized(renderLock) {
                publish(load())
            }
        }

        /** Updates every placed instance right away (after a fresh read or unpairing). */
        fun refresh(context: Context) {
            val manager = AppWidgetManager.getInstance(context) ?: return
            val ids = manager.getAppWidgetIds(ComponentName(context, HomeWidget::class.java))
            if (ids.isNotEmpty()) render(context, manager, ids)
        }

        private fun render(context: Context, manager: AppWidgetManager, ids: IntArray) {
            val store = Store.of(context)
            renderSerialized(load = { store.homeGlance.load(store.pairing.load()?.pairingId) }) { glance ->
                val clock = HisClock(ZoneId.systemDefault(), DateFormat.is24HourFormat(context))
                val now = System.currentTimeMillis()
                for (id in ids) {
                    val options = manager.getAppWidgetOptions(id)
                    val size = HomeWidgetSize.of(
                        minWidthDp = options.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH, 110),
                        minHeightDp = options.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT, 110),
                    )
                    manager.updateAppWidget(id, views(context, size, glance, now, clock))
                }
            }
        }

        private fun views(context: Context, size: HomeWidgetSize, glance: HomeGlance?, now: Long, clock: HisClock): RemoteViews =
            when (size) {
                HomeWidgetSize.Small -> smallViews(context, glance, now, clock)
                HomeWidgetSize.Medium -> mediumViews(context, glance, now, clock)
                HomeWidgetSize.Large -> largeViews(context, glance, now, clock)
            }

        private fun smallViews(context: Context, glance: HomeGlance?, now: Long, clock: HisClock): RemoteViews {
            val rv = RemoteViews(context.packageName, R.layout.home_widget_small)
            if (glance == null) {
                // Unpaired: show nothing personal at all.
                rv.setViewVisibility(R.id.home_mark, View.VISIBLE)
                rv.setViewVisibility(R.id.home_extra, View.GONE)
                rv.setTextViewText(R.id.home_title, HomeWords.OPEN_LIFE)
                rv.setViewVisibility(R.id.home_detail, View.GONE)
                rv.setContentDescription(R.id.home_root, HomeWords.OPEN_LIFE)
                rv.setOnClickPendingIntent(R.id.home_root, openLink(context, ScreenLink.THREAD_LINK))
                return rv
            }
            val shown = glance.shown(now)
            when (val lead = shown.lead) {
                is HomeGlance.Lead.OfCard -> {
                    rv.setViewVisibility(R.id.home_mark, View.GONE)
                    rv.setViewVisibility(R.id.home_extra, if (shown.waiting > 0) View.VISIBLE else View.GONE)
                    rv.setTextViewText(R.id.home_extra, "+${shown.waiting}")
                    rv.setTextViewText(R.id.home_title, lead.card.title)
                    val age = HomeWords.age(shown.asOf, clock)
                    rv.setTextViewText(R.id.home_detail, age)
                    rv.setViewVisibility(R.id.home_detail, if (age == null) View.GONE else View.VISIBLE)
                    rv.setContentDescription(
                        R.id.home_root,
                        HomeWords.sentence(lead.card.title, age, if (shown.waiting > 0) "${shown.waiting} more waiting" else null),
                    )
                    rv.setOnClickPendingIntent(R.id.home_root, openLink(context, HomeWords.linkOrThread(lead.card.link)))
                }
                is HomeGlance.Lead.OfEvent -> {
                    rv.setViewVisibility(R.id.home_mark, View.GONE)
                    rv.setViewVisibility(R.id.home_extra, View.GONE)
                    rv.setTextViewText(R.id.home_title, HomeWords.minutesUntil(lead.event.startsAt, now))
                    val detail = HomeWords.sentence(
                        lead.event.title,
                        HomeWords.at(lead.event, clock),
                        HomeWords.age(shown.asOf, clock),
                    )
                    rv.setTextViewText(R.id.home_detail, detail)
                    rv.setViewVisibility(R.id.home_detail, View.VISIBLE)
                    rv.setContentDescription(R.id.home_root, detail)
                    rv.setOnClickPendingIntent(R.id.home_root, openLink(context, ScreenLink.THREAD_LINK))
                }
                HomeGlance.Lead.NothingWaiting, HomeGlance.Lead.CatchUp -> {
                    rv.setViewVisibility(R.id.home_mark, View.VISIBLE)
                    rv.setViewVisibility(R.id.home_extra, View.GONE)
                    val title = when {
                        lead == HomeGlance.Lead.CatchUp -> HomeWords.CATCH_UP
                        shown.asOf != null -> HomeWords.nothingWasWaiting(shown.asOf, clock)
                        else -> HomeWords.NOTHING_WAITING_SHORT
                    }
                    rv.setTextViewText(R.id.home_title, title)
                    val eventLine = shown.event?.line(now, clock)
                    rv.setTextViewText(R.id.home_detail, eventLine)
                    rv.setViewVisibility(R.id.home_detail, if (eventLine == null) View.GONE else View.VISIBLE)
                    rv.setContentDescription(R.id.home_root, HomeWords.sentence(title, eventLine))
                    rv.setOnClickPendingIntent(R.id.home_root, openLink(context, ScreenLink.THREAD_LINK))
                }
            }
            return rv
        }

        private fun mediumViews(context: Context, glance: HomeGlance?, now: Long, clock: HisClock): RemoteViews {
            val rv = RemoteViews(context.packageName, R.layout.home_widget_medium)
            if (glance == null) {
                rv.setViewVisibility(R.id.home_mark, View.VISIBLE)
                rv.setTextViewText(R.id.home_title, HomeWords.OPEN_LIFE)
                rv.setViewVisibility(R.id.home_detail, View.GONE)
                rv.setViewVisibility(R.id.home_draft, View.GONE)
                rv.setViewVisibility(R.id.home_action, View.GONE)
                rv.setContentDescription(R.id.home_root, HomeWords.OPEN_LIFE)
                rv.setOnClickPendingIntent(R.id.home_root, openLink(context, ScreenLink.THREAD_LINK))
                return rv
            }
            val shown = glance.shown(now)
            when (val lead = shown.lead) {
                is HomeGlance.Lead.OfCard -> {
                    val age = HomeWords.age(shown.asOf, clock)
                    rv.setViewVisibility(R.id.home_mark, View.GONE)
                    rv.setTextViewText(R.id.home_title, lead.card.title)
                    rv.setTextViewText(R.id.home_detail, age)
                    rv.setViewVisibility(R.id.home_detail, if (age == null) View.GONE else View.VISIBLE)
                    rv.setTextViewText(R.id.home_draft, lead.card.draft)
                    rv.setViewVisibility(R.id.home_draft, if (lead.card.draft == null) View.GONE else View.VISIBLE)
                    val label = if (lead.card.hasDraft) HomeWords.OPEN_DRAFT else HomeWords.OPEN
                    rv.setTextViewText(R.id.home_action, label)
                    rv.setViewVisibility(R.id.home_action, View.VISIBLE)
                    val link = openLink(context, HomeWords.linkOrThread(lead.card.link))
                    rv.setOnClickPendingIntent(R.id.home_root, link)
                    rv.setOnClickPendingIntent(R.id.home_action, link)
                    rv.setContentDescription(R.id.home_root, HomeWords.sentence(lead.card.title, age))
                }
                is HomeGlance.Lead.OfEvent -> {
                    val mins = HomeWords.minutesUntil(lead.event.startsAt, now)
                    val detail = HomeWords.sentence(lead.event.title, HomeWords.at(lead.event, clock), HomeWords.age(shown.asOf, clock))
                    rv.setViewVisibility(R.id.home_mark, View.GONE)
                    rv.setTextViewText(R.id.home_title, mins)
                    rv.setTextViewText(R.id.home_detail, detail)
                    rv.setViewVisibility(R.id.home_detail, View.VISIBLE)
                    rv.setViewVisibility(R.id.home_draft, View.GONE)
                    rv.setTextViewText(R.id.home_action, HomeWords.OPEN)
                    rv.setViewVisibility(R.id.home_action, View.VISIBLE)
                    val link = openLink(context, ScreenLink.THREAD_LINK)
                    rv.setOnClickPendingIntent(R.id.home_root, link)
                    rv.setOnClickPendingIntent(R.id.home_action, link)
                    rv.setContentDescription(R.id.home_root, HomeWords.sentence(mins, detail))
                }
                HomeGlance.Lead.NothingWaiting, HomeGlance.Lead.CatchUp -> {
                    val title = when {
                        lead == HomeGlance.Lead.CatchUp -> HomeWords.CATCH_UP
                        shown.asOf != null -> HomeWords.nothingWasWaiting(shown.asOf, clock)
                        else -> HomeWords.NOTHING_WAITING
                    }
                    val eventLine = shown.event?.line(now, clock)
                    rv.setViewVisibility(R.id.home_mark, View.VISIBLE)
                    rv.setTextViewText(R.id.home_title, title)
                    rv.setTextViewText(R.id.home_detail, eventLine)
                    rv.setViewVisibility(R.id.home_detail, if (eventLine == null) View.GONE else View.VISIBLE)
                    rv.setViewVisibility(R.id.home_draft, View.GONE)
                    rv.setViewVisibility(R.id.home_action, View.GONE)
                    rv.setOnClickPendingIntent(R.id.home_root, openLink(context, ScreenLink.THREAD_LINK))
                    rv.setContentDescription(R.id.home_root, HomeWords.sentence(title, eventLine))
                }
            }
            return rv
        }

        private fun largeViews(context: Context, glance: HomeGlance?, now: Long, clock: HisClock): RemoteViews {
            val rv = RemoteViews(context.packageName, R.layout.home_widget_large)
            val threadLink = openLink(context, ScreenLink.THREAD_LINK)
            rv.setOnClickPendingIntent(R.id.home_ask, threadLink)
            if (glance == null) {
                rv.setViewVisibility(R.id.home_mark, View.VISIBLE)
                rv.setTextViewText(R.id.home_title, HomeWords.OPEN_LIFE)
                rv.setViewVisibility(R.id.home_detail, View.GONE)
                rv.setViewVisibility(R.id.home_draft, View.GONE)
                rv.setViewVisibility(R.id.home_action, View.GONE)
                rv.setViewVisibility(R.id.home_row1, View.GONE)
                rv.setViewVisibility(R.id.home_row2, View.GONE)
                rv.setViewVisibility(R.id.home_ask, View.GONE)
                rv.setContentDescription(R.id.home_root, HomeWords.OPEN_LIFE)
                rv.setOnClickPendingIntent(R.id.home_root, threadLink)
                return rv
            }
            rv.setViewVisibility(R.id.home_ask, View.VISIBLE)
            val shown = glance.shown(now)
            when (val lead = shown.lead) {
                is HomeGlance.Lead.OfCard -> {
                    val age = HomeWords.age(shown.asOf, clock)
                    rv.setViewVisibility(R.id.home_mark, View.GONE)
                    rv.setTextViewText(R.id.home_title, lead.card.title)
                    rv.setTextViewText(R.id.home_detail, age)
                    rv.setViewVisibility(R.id.home_detail, if (age == null) View.GONE else View.VISIBLE)
                    rv.setTextViewText(R.id.home_draft, lead.card.draft)
                    rv.setViewVisibility(R.id.home_draft, if (lead.card.draft == null) View.GONE else View.VISIBLE)
                    rv.setTextViewText(R.id.home_action, if (lead.card.hasDraft) HomeWords.OPEN_DRAFT else HomeWords.OPEN)
                    rv.setViewVisibility(R.id.home_action, View.VISIBLE)
                    val link = openLink(context, HomeWords.linkOrThread(lead.card.link))
                    rv.setOnClickPendingIntent(R.id.home_root, link)
                    rv.setOnClickPendingIntent(R.id.home_action, link)
                    rv.setContentDescription(R.id.home_root, HomeWords.sentence(lead.card.title, age))
                }
                is HomeGlance.Lead.OfEvent -> {
                    val mins = HomeWords.minutesUntil(lead.event.startsAt, now)
                    val detail = HomeWords.sentence(lead.event.title, HomeWords.at(lead.event, clock), HomeWords.age(shown.asOf, clock))
                    rv.setViewVisibility(R.id.home_mark, View.GONE)
                    rv.setTextViewText(R.id.home_title, mins)
                    rv.setTextViewText(R.id.home_detail, detail)
                    rv.setViewVisibility(R.id.home_detail, View.VISIBLE)
                    rv.setViewVisibility(R.id.home_draft, View.GONE)
                    rv.setTextViewText(R.id.home_action, HomeWords.OPEN)
                    rv.setViewVisibility(R.id.home_action, View.VISIBLE)
                    rv.setOnClickPendingIntent(R.id.home_root, threadLink)
                    rv.setOnClickPendingIntent(R.id.home_action, threadLink)
                    rv.setContentDescription(R.id.home_root, HomeWords.sentence(mins, detail))
                }
                HomeGlance.Lead.NothingWaiting, HomeGlance.Lead.CatchUp -> {
                    val title = when {
                        lead == HomeGlance.Lead.CatchUp -> HomeWords.CATCH_UP
                        shown.asOf != null -> HomeWords.nothingWasWaiting(shown.asOf, clock)
                        else -> HomeWords.NOTHING_WAITING
                    }
                    rv.setViewVisibility(R.id.home_mark, View.VISIBLE)
                    rv.setTextViewText(R.id.home_title, title)
                    rv.setViewVisibility(R.id.home_detail, View.GONE)
                    rv.setViewVisibility(R.id.home_draft, View.GONE)
                    rv.setViewVisibility(R.id.home_action, View.GONE)
                    rv.setOnClickPendingIntent(R.id.home_root, threadLink)
                    rv.setContentDescription(R.id.home_root, title)
                }
            }
            val rows = buildList {
                for (card in shown.cards) {
                    add(Triple(card.title, HomeWords.trailing(card, now, clock), HomeWords.linkOrThread(card.link)))
                }
                shown.event?.let { event ->
                    val whenText = event.whenWords(now, clock).replaceFirstChar { it.uppercase() }
                    add(Triple(event.title, whenText, ScreenLink.THREAD_LINK))
                }
                for (doing in shown.work) {
                    add(Triple(doing, HomeWords.WORKING, ScreenLink.THREAD_LINK))
                }
            }.take(2)
            bindRow(context, rv, R.id.home_row1, R.id.home_row1_title, R.id.home_row1_meta, rows.getOrNull(0))
            bindRow(context, rv, R.id.home_row2, R.id.home_row2_title, R.id.home_row2_meta, rows.getOrNull(1))
            return rv
        }

        private fun bindRow(
            context: Context,
            rv: RemoteViews,
            rowId: Int,
            titleId: Int,
            metaId: Int,
            row: Triple<String, String?, String>?,
        ) {
            if (row == null) {
                rv.setViewVisibility(rowId, View.GONE)
                return
            }
            val (title, meta, link) = row
            rv.setViewVisibility(rowId, View.VISIBLE)
            rv.setTextViewText(titleId, title)
            rv.setTextViewText(metaId, meta)
            rv.setViewVisibility(metaId, if (meta == null) View.GONE else View.VISIBLE)
            rv.setOnClickPendingIntent(rowId, openLink(context, link))
        }

        private fun openLink(context: Context, link: String): PendingIntent {
            val intent = Intent(Intent.ACTION_VIEW, link.toUri(), context, MainActivity::class.java)
                .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
            return PendingIntent.getActivity(
                context,
                link.hashCode(),
                intent,
                PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
            )
        }
    }
}
