package com.ericedouard.life.ui

import android.content.Context
import android.graphics.BitmapFactory
import androidx.compose.foundation.Image
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import com.ericedouard.life.R
import java.io.IOException
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.util.Locale
import java.util.concurrent.ConcurrentHashMap

/** A network's own mark, from the one set every app of Life draws (`assets/marks/networks`). */
@Composable
fun NetworkMark(network: String, modifier: Modifier, fallback: (@Composable () -> Unit)? = null) {
    val context = LocalContext.current
    val mark = remember(network) { networkMark(context, network) }
    when {
        mark != null -> Image(mark, contentDescription = null, modifier)
        fallback != null -> fallback()
        else -> Icon(painterResource(R.drawable.ic_chat), contentDescription = null, modifier, tint = Brand.current.muted)
    }
}

private val networkMarks = ConcurrentHashMap<String, ImageBitmap>()

private fun networkMark(context: Context, network: String): ImageBitmap? = networkMarks[network] ?: try {
    context.assets.open("$network.png").use { BitmapFactory.decodeStream(it) }?.asImageBitmap()?.also { networkMarks[network] = it }
} catch (_: IOException) {
    null
}

/** A day between messages: "Today", "Yesterday", "Thu 3 Dec", with its year before this one. */
fun dayLine(day: LocalDate, today: LocalDate): String = when (day) {
    today -> "Today"
    today.minusDays(1) -> "Yesterday"
    else -> DateTimeFormatter.ofPattern(if (day.year == today.year) "EEE d MMM" else "EEE d MMM yyyy", Locale.ENGLISH).format(day)
}
