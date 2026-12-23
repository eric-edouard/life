package com.ericedouard.life.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

/** A full pill: the primary one filled with ink, the others quiet. Labels of three words at most. */
@Composable
fun Pill(text: String, primary: Boolean, modifier: Modifier = Modifier, onClick: () -> Unit) {
    val brand = Brand.current
    Box(
        modifier
            .background(if (primary) brand.ink else brand.tint, RoundedCornerShape(50))
            .clickable(onClick = onClick)
            .padding(horizontal = 20.dp, vertical = 12.dp),
        contentAlignment = Alignment.Center,
    ) {
        BasicText(text, style = TextStyle(fontWeight = FontWeight.SemiBold, fontSize = 16.sp, color = if (primary) brand.page else brand.ink))
    }
}

fun body(color: Color) = TextStyle(fontFamily = Brand.sans, fontSize = 17.sp, lineHeight = 24.sp, color = color)
fun small(color: Color) = TextStyle(fontFamily = Brand.sans, fontSize = 14.sp, lineHeight = 20.sp, color = color)
fun heading(color: Color) = TextStyle(fontFamily = Brand.sans, fontWeight = FontWeight.SemiBold, fontSize = 17.sp, color = color)
fun title(color: Color) = TextStyle(fontFamily = Brand.sans, fontWeight = FontWeight.SemiBold, fontSize = 28.sp, color = color)

@Composable
fun Panel(content: @Composable () -> Unit) {
    Column(
        Modifier.fillMaxWidth().background(Brand.current.card, RoundedCornerShape(Brand.block)).padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp),
    ) { content() }
}

/** A label, then a status dot paired with its word. */
@Composable
fun Line(label: String, tone: Color, value: String) {
    val brand = Brand.current
    Row(verticalAlignment = Alignment.CenterVertically) {
        BasicText(label, style = body(brand.muted))
        // Right-aligned; a long value wraps beside its dot and the label keeps its width.
        Row(
            Modifier.weight(1f).padding(start = 16.dp),
            horizontalArrangement = Arrangement.End,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Box(Modifier.size(8.dp).background(tone, CircleShape))
            BasicText(
                value, Modifier.padding(start = 8.dp).weight(1f, fill = false),
                style = TextStyle(fontFamily = Brand.mono, fontWeight = FontWeight.Medium, fontSize = 13.sp, color = brand.ink),
            )
        }
    }
}

/** The draft's dashed outline: the one outline Life draws. */
fun Modifier.dashedOutline(color: Color) = drawBehind {
    drawRoundRect(
        color, cornerRadius = CornerRadius(Brand.control.toPx()),
        style = Stroke(width = 1.dp.toPx(), pathEffect = PathEffect.dashPathEffect(floatArrayOf(8f, 6f))),
    )
}
