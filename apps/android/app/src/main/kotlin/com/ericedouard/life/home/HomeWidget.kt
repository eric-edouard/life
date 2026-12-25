package com.ericedouard.life.home

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.res.Configuration
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Path
import android.graphics.Rect
import android.graphics.RectF
import android.graphics.Typeface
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
import java.io.File
import java.time.ZoneId
import kotlin.math.min
import kotlin.math.roundToInt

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
                    manager.updateAppWidget(id, views(context, size, glance, now, clock, store.homeGlance))
                }
            }
        }

        private fun views(
            context: Context,
            size: HomeWidgetSize,
            glance: HomeGlance?,
            now: Long,
            clock: HisClock,
            glanceStore: HomeGlanceStore,
        ): RemoteViews =
            when (size) {
                HomeWidgetSize.Small -> smallViews(context, glance, now, clock, glanceStore)
                HomeWidgetSize.Medium -> mediumViews(context, glance, now, clock, glanceStore)
                HomeWidgetSize.Large -> largeViews(context, glance, now, clock, glanceStore)
            }

        private fun smallViews(
            context: Context,
            glance: HomeGlance?,
            now: Long,
            clock: HisClock,
            glanceStore: HomeGlanceStore,
        ): RemoteViews {
            val rv = RemoteViews(context.packageName, R.layout.home_widget_small)
            if (glance == null) {
                // Unpaired: show nothing personal at all.
                rv.setViewVisibility(R.id.home_face, View.GONE)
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
                    val hasFace = bindFace(context, rv, R.id.home_face, lead.card.face, glanceStore, sizeDp = 28)
                    rv.setViewVisibility(R.id.home_mark, if (hasFace) View.GONE else View.VISIBLE)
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
                    rv.setViewVisibility(R.id.home_face, View.GONE)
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
                    rv.setOnClickPendingIntent(R.id.home_root, openEvent(context, lead.event, forDirections = false))
                }
                HomeGlance.Lead.NothingWaiting, HomeGlance.Lead.CatchUp -> {
                    rv.setViewVisibility(R.id.home_face, View.GONE)
                    rv.setViewVisibility(R.id.home_mark, View.VISIBLE)
                    rv.setViewVisibility(R.id.home_extra, View.GONE)
                    val title = when {
                        lead == HomeGlance.Lead.CatchUp -> HomeWords.CATCH_UP
                        shown.asOf != null -> HomeWords.nothingWasWaiting(shown.asOf, clock)
                        else -> HomeWords.NOTHING_WAITING_SHORT
                    }
                    rv.setTextViewText(R.id.home_title, title)
                    val event = shown.event
                    val eventLine = event?.line(now, clock)
                    rv.setTextViewText(R.id.home_detail, eventLine)
                    rv.setViewVisibility(R.id.home_detail, if (eventLine == null) View.GONE else View.VISIBLE)
                    rv.setContentDescription(R.id.home_root, HomeWords.sentence(title, eventLine))
                    rv.setOnClickPendingIntent(R.id.home_root, openLink(context, ScreenLink.THREAD_LINK))
                    if (event != null) {
                        rv.setOnClickPendingIntent(R.id.home_detail, openEvent(context, event, forDirections = false))
                    }
                }
            }
            return rv
        }

        private fun mediumViews(
            context: Context,
            glance: HomeGlance?,
            now: Long,
            clock: HisClock,
            glanceStore: HomeGlanceStore,
        ): RemoteViews {
            val rv = RemoteViews(context.packageName, R.layout.home_widget_medium)
            if (glance == null) {
                rv.setViewVisibility(R.id.home_face, View.GONE)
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
                    bindFace(context, rv, R.id.home_face, lead.card.face, glanceStore, sizeDp = 40)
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
                    rv.setViewVisibility(R.id.home_face, View.GONE)
                    rv.setViewVisibility(R.id.home_mark, View.GONE)
                    rv.setTextViewText(R.id.home_title, mins)
                    rv.setTextViewText(R.id.home_detail, detail)
                    rv.setViewVisibility(R.id.home_detail, View.VISIBLE)
                    rv.setViewVisibility(R.id.home_draft, View.GONE)
                    val hasDirections = !lead.event.place.isNullOrBlank()
                    rv.setTextViewText(R.id.home_action, if (hasDirections) HomeWords.DIRECTIONS else HomeWords.OPEN)
                    rv.setViewVisibility(R.id.home_action, View.VISIBLE)
                    rv.setOnClickPendingIntent(R.id.home_root, openEvent(context, lead.event, forDirections = false))
                    rv.setOnClickPendingIntent(R.id.home_action, openEvent(context, lead.event, forDirections = hasDirections))
                    rv.setContentDescription(R.id.home_root, HomeWords.sentence(mins, detail))
                }
                HomeGlance.Lead.NothingWaiting, HomeGlance.Lead.CatchUp -> {
                    val title = when {
                        lead == HomeGlance.Lead.CatchUp -> HomeWords.CATCH_UP
                        shown.asOf != null -> HomeWords.nothingWasWaiting(shown.asOf, clock)
                        else -> HomeWords.NOTHING_WAITING
                    }
                    val event = shown.event
                    val eventLine = event?.line(now, clock)
                    rv.setViewVisibility(R.id.home_face, View.GONE)
                    rv.setViewVisibility(R.id.home_mark, View.VISIBLE)
                    rv.setTextViewText(R.id.home_title, title)
                    rv.setTextViewText(R.id.home_detail, eventLine)
                    rv.setViewVisibility(R.id.home_detail, if (eventLine == null) View.GONE else View.VISIBLE)
                    rv.setViewVisibility(R.id.home_draft, View.GONE)
                    rv.setViewVisibility(R.id.home_action, View.GONE)
                    rv.setOnClickPendingIntent(R.id.home_root, openLink(context, ScreenLink.THREAD_LINK))
                    if (event != null) {
                        rv.setOnClickPendingIntent(R.id.home_detail, openEvent(context, event, forDirections = false))
                    }
                    rv.setContentDescription(R.id.home_root, HomeWords.sentence(title, eventLine))
                }
            }
            return rv
        }

        private fun largeViews(
            context: Context,
            glance: HomeGlance?,
            now: Long,
            clock: HisClock,
            glanceStore: HomeGlanceStore,
        ): RemoteViews {
            val rv = RemoteViews(context.packageName, R.layout.home_widget_large)
            val threadLink = openLink(context, ScreenLink.THREAD_LINK)
            rv.setOnClickPendingIntent(R.id.home_ask, threadLink)
            if (glance == null) {
                rv.setViewVisibility(R.id.home_face, View.GONE)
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
                    bindFace(context, rv, R.id.home_face, lead.card.face, glanceStore, sizeDp = 40)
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
                    rv.setViewVisibility(R.id.home_face, View.GONE)
                    rv.setViewVisibility(R.id.home_mark, View.GONE)
                    rv.setTextViewText(R.id.home_title, mins)
                    rv.setTextViewText(R.id.home_detail, detail)
                    rv.setViewVisibility(R.id.home_detail, View.VISIBLE)
                    rv.setViewVisibility(R.id.home_draft, View.GONE)
                    val hasDirections = !lead.event.place.isNullOrBlank()
                    rv.setTextViewText(R.id.home_action, if (hasDirections) HomeWords.DIRECTIONS else HomeWords.OPEN)
                    rv.setViewVisibility(R.id.home_action, View.VISIBLE)
                    rv.setOnClickPendingIntent(R.id.home_root, openEvent(context, lead.event, forDirections = false))
                    rv.setOnClickPendingIntent(R.id.home_action, openEvent(context, lead.event, forDirections = hasDirections))
                    rv.setContentDescription(R.id.home_root, HomeWords.sentence(mins, detail))
                }
                HomeGlance.Lead.NothingWaiting, HomeGlance.Lead.CatchUp -> {
                    val title = when {
                        lead == HomeGlance.Lead.CatchUp -> HomeWords.CATCH_UP
                        shown.asOf != null -> HomeWords.nothingWasWaiting(shown.asOf, clock)
                        else -> HomeWords.NOTHING_WAITING
                    }
                    rv.setViewVisibility(R.id.home_face, View.GONE)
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
                    add(WidgetRow(card.title, HomeWords.trailing(card, now, clock), openLink(context, HomeWords.linkOrThread(card.link)), card.face))
                }
                shown.event?.let { event ->
                    val whenText = event.whenWords(now, clock).replaceFirstChar { it.uppercase() }
                    add(WidgetRow(event.title, whenText, openEvent(context, event, forDirections = false), face = null))
                }
                for (doing in shown.work) {
                    add(WidgetRow(doing, HomeWords.WORKING, threadLink, face = null))
                }
            }.take(2)
            bindRow(context, rv, R.id.home_row1, R.id.home_row1_face, R.id.home_row1_title, R.id.home_row1_meta, rows.getOrNull(0), glanceStore)
            bindRow(context, rv, R.id.home_row2, R.id.home_row2_face, R.id.home_row2_title, R.id.home_row2_meta, rows.getOrNull(1), glanceStore)
            return rv
        }

        private data class WidgetRow(
            val title: String,
            val meta: String?,
            val intent: PendingIntent,
            val face: HomeGlance.Card.Face?,
        )

        private fun bindRow(
            context: Context,
            rv: RemoteViews,
            rowId: Int,
            faceId: Int,
            titleId: Int,
            metaId: Int,
            row: WidgetRow?,
            glanceStore: HomeGlanceStore,
        ) {
            if (row == null) {
                rv.setViewVisibility(rowId, View.GONE)
                return
            }
            rv.setViewVisibility(rowId, View.VISIBLE)
            if (row.face != null) {
                bindFace(context, rv, faceId, row.face, glanceStore, sizeDp = 22)
            } else {
                rv.setViewVisibility(faceId, View.GONE)
            }
            rv.setTextViewText(titleId, row.title)
            rv.setTextViewText(metaId, row.meta)
            rv.setViewVisibility(metaId, if (row.meta == null) View.GONE else View.VISIBLE)
            rv.setOnClickPendingIntent(rowId, row.intent)
        }

        private fun bindFace(
            context: Context,
            rv: RemoteViews,
            viewId: Int,
            face: HomeGlance.Card.Face,
            glanceStore: HomeGlanceStore,
            sizeDp: Int,
        ): Boolean {
            val bitmap = renderAvatarBitmap(context, face, glanceStore, sizeDp)
            if (bitmap == null) {
                rv.setViewVisibility(viewId, View.GONE)
                return false
            }
            rv.setImageViewBitmap(viewId, bitmap)
            rv.setViewVisibility(viewId, View.VISIBLE)
            return true
        }

        private fun renderAvatarBitmap(
            context: Context,
            face: HomeGlance.Card.Face,
            glanceStore: HomeGlanceStore,
            sizeDp: Int,
        ): Bitmap? {
            val spec = HomeWidgetAvatar.resolve(face) { id -> glanceStore.pictureFile(id)?.isFile == true }
            if (spec == HomeWidgetAvatar.Spec.None) return null
            val density = context.resources.displayMetrics.density
            val px = (sizeDp * density).roundToInt().coerceIn(24, HomeWidgetAvatar.MAX_PICTURE_PIXELS)
            val isDark = (context.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES
            return when (spec) {
                is HomeWidgetAvatar.Spec.LocalPicture -> {
                    val file = glanceStore.pictureFile(spec.pictureId) ?: return null
                    val source = decodeDownsampled(file, px) ?: return null
                    clipAvatar(source, px, spec.isOrganization).also { if (source != it) source.recycle() }
                }
                is HomeWidgetAvatar.Spec.Initial -> {
                    val palette = if (isDark) HomeWidgetAvatar.DARK_FACES else HomeWidgetAvatar.LIGHT_FACES
                    val hue = palette[spec.hueIndex % palette.size]
                    drawInitialAvatar(spec.letter, hue, px, spec.isOrganization)
                }
                HomeWidgetAvatar.Spec.None -> null
            }
        }

        private fun decodeDownsampled(file: File, targetPx: Int): Bitmap? = runCatching {
            val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
            BitmapFactory.decodeFile(file.absolutePath, bounds)
            if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null
            var sample = 1
            val minSide = min(bounds.outWidth, bounds.outHeight)
            while (minSide / (sample * 2) >= targetPx) sample *= 2
            BitmapFactory.decodeFile(file.absolutePath, BitmapFactory.Options().apply { inSampleSize = sample })
        }.getOrNull()

        private fun clipAvatar(source: Bitmap, sizePx: Int, isOrganization: Boolean): Bitmap {
            val out = Bitmap.createBitmap(sizePx, sizePx, Bitmap.Config.ARGB_8888)
            val canvas = Canvas(out)
            canvas.clipPath(avatarPath(sizePx.toFloat(), isOrganization))
            val crop = min(source.width, source.height)
            val left = (source.width - crop) / 2
            val top = (source.height - crop) / 2
            val src = Rect(left, top, left + crop, top + crop)
            val dst = Rect(0, 0, sizePx, sizePx)
            canvas.drawBitmap(source, src, dst, Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG))
            return out
        }

        private fun drawInitialAvatar(letter: String, hue: Int, sizePx: Int, isOrganization: Boolean): Bitmap {
            val out = Bitmap.createBitmap(sizePx, sizePx, Bitmap.Config.ARGB_8888)
            val canvas = Canvas(out)
            canvas.clipPath(avatarPath(sizePx.toFloat(), isOrganization))
            val bgPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                color = Color.argb((0.16f * 255).roundToInt(), Color.red(hue), Color.green(hue), Color.blue(hue))
            }
            canvas.drawRect(0f, 0f, sizePx.toFloat(), sizePx.toFloat(), bgPaint)
            val textPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                color = hue
                textSize = sizePx * 0.44f
                typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
                textAlign = Paint.Align.CENTER
            }
            val fm = textPaint.fontMetrics
            val baseline = sizePx / 2f - (fm.ascent + fm.descent) / 2f
            canvas.drawText(letter, sizePx / 2f, baseline, textPaint)
            return out
        }

        private fun avatarPath(size: Float, isOrganization: Boolean): Path = Path().apply {
            val rect = RectF(0f, 0f, size, size)
            if (isOrganization) {
                val radius = size * 0.29f
                addRoundRect(rect, radius, radius, Path.Direction.CW)
            } else {
                addOval(rect, Path.Direction.CW)
            }
        }

        private fun openEvent(context: Context, event: HomeGlance.Event, forDirections: Boolean): PendingIntent {
            val uri = HomeWords.eventUri(event, forDirections)
            val external = Intent(Intent.ACTION_VIEW, uri.toUri()).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            val resolved = if (external.resolveActivity(context.packageManager) != null) {
                external
            } else if (forDirections) {
                val cal = Intent(Intent.ACTION_VIEW, HomeWords.calendarUri(event.startsAt).toUri())
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                if (cal.resolveActivity(context.packageManager) != null) cal else null
            } else {
                null
            }
            if (resolved == null) return openLink(context, ScreenLink.THREAD_LINK)
            return PendingIntent.getActivity(
                context,
                uri.hashCode(),
                resolved,
                PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
            )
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
