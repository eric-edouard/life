package com.ericedouard.life.thread

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.dp
import com.ericedouard.life.R
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.isLargeText
import com.ericedouard.life.ui.small

/** What he replied to, at the top of his bubble; a tap opens the page he wrote on (`ReplyHeader.swift`). */
@Composable
internal fun ReplyHeader(about: WireEntry.About, modifier: Modifier = Modifier, open: () -> Unit) {
    val brand = Brand.current
    Row(
        modifier.clip(RoundedCornerShape(Brand.control)).background(brand.tint)
            .clickable(onClickLabel = "Open", role = Role.Button, onClick = open)
            .heightIn(min = 48.dp).padding(horizontal = 12.dp, vertical = 8.dp),
        Arrangement.spacedBy(8.dp), Alignment.CenterVertically,
    ) {
        val icon = when (about.kind) {
            "mail" -> R.drawable.ic_mail
            "matter" -> R.drawable.ic_doc
            "person" -> R.drawable.ic_person
            else -> R.drawable.ic_chat
        }
        Icon(painterResource(icon), contentDescription = null, Modifier.size(16.dp), tint = brand.muted)
        Column(Modifier.weight(1f)) {
            BasicText(
                about.title, style = small(brand.ink).copy(fontWeight = FontWeight.SemiBold),
                maxLines = if (isLargeText) Int.MAX_VALUE else 2, overflow = TextOverflow.Ellipsis,
            )
            BasicText(about.line, style = small(brand.muted))
        }
        Icon(painterResource(R.drawable.ic_open), contentDescription = null, Modifier.size(16.dp), tint = brand.muted)
    }
}

/** A header over his words: as wide as his words and never narrower than the header needs, so its arrow stands at the
 * bubble's edge. Each is measured once. */
@Composable
internal fun ReplyBubble(modifier: Modifier, content: @Composable () -> Unit) = Layout(content, modifier) { parts, bounds ->
    val words = parts.getOrNull(1)?.measure(bounds.copy(minWidth = 0, minHeight = 0))
    val width = maxOf(words?.width ?: 0, minOf(290.dp.roundToPx(), bounds.maxWidth))
    val header = parts[0].measure(Constraints.fixedWidth(width))
    layout(width, header.height + (words?.height ?: 0)) {
        header.placeRelative(0, 0)
        words?.placeRelative(0, header.height)
    }
}
