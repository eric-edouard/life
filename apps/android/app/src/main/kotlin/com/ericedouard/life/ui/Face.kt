package com.ericedouard.life.ui

import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import com.ericedouard.life.R

/** Someone's face, as the iPhone's `Face`: their `picture`, else their initial in their hue, else (a bare number) a
 * person. An organization's is a rounded square, anyone else's round. Drawn only: whoever shows it says the name. */
@Composable
fun Face(name: String, isOrganization: Boolean, picture: ImageBitmap?, size: Dp, modifier: Modifier = Modifier) {
    val hues = Brand.current.faces
    val hue = hues[hueOf(name, hues.size)]
    val initial = initialOf(name)
    Box(modifier.size(size).clip(faceShape(isOrganization)).background(hue.copy(alpha = 0.16f)), contentAlignment = Alignment.Center) {
        when {
            picture != null -> Image(picture, contentDescription = null, Modifier.size(size), contentScale = ContentScale.Crop)
            initial == null -> Icon(painterResource(R.drawable.ic_person), contentDescription = null, Modifier.size(size / 2), tint = hue)
            // As large as its face, whatever his text size.
            else -> BasicText(initial, style = TextStyle(fontWeight = FontWeight.SemiBold, fontSize = with(LocalDensity.current) { (size * 0.42f).toSp() }, color = hue))
        }
    }
}

fun faceShape(isOrganization: Boolean): Shape = if (isOrganization) RoundedCornerShape(percent = 29) else CircleShape

/** The first letter of a name; null for a bare number. */
internal fun initialOf(name: String): String? = name.split(" ").mapNotNull(String::firstOrNull).firstOrNull(Char::isLetter)?.uppercase()

/** The same hue for a name every time, on every phone. */
internal fun hueOf(name: String, hues: Int): Int = name.codePoints().sum() % hues
