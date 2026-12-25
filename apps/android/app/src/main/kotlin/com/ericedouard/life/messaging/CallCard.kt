package com.ericedouard.life.messaging

import androidx.compose.foundation.background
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
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.ericedouard.life.R
import com.ericedouard.life.connector.ChatMessage
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.chatColours
import com.ericedouard.life.ui.small

/**
 * A call in a chat (`CallCard.swift`, #5410): native bubble on its sender's side with direction, outcome, known
 * duration (tabular numerals), and time. Informational only: no dial or call-back action.
 */
@Composable
internal fun CallCard(
    call: ChatMessage.Call,
    fromMe: Boolean,
    time: String,
    network: String,
    isFlashed: Boolean = false,
    modifier: Modifier = Modifier,
) {
    val brand = Brand.current
    val colours = chatColours(network)
    val shown = call.presentation(fromMe = fromMe, time = time)
    val bubbleBrush = if (fromMe) colours.sent else SolidColor(brand.card)
    val bubbleInk = if (fromMe) colours.text else brand.ink
    val accentInk = if (shown.isMissedIncoming) brand.flag else bubbleInk
    val detailInk = if (fromMe) colours.text.copy(alpha = 0.78f) else brand.muted
    val wellColor = if (shown.isMissedIncoming) brand.flag.copy(alpha = 0.14f) else bubbleInk.copy(alpha = 0.1f)
    val icon = if (call.video) R.drawable.ic_camera else R.drawable.ic_phone

    Box(
        modifier
            .fillMaxWidth()
            .padding(
                top = 8.dp,
                start = if (fromMe) 48.dp else 0.dp,
                end = if (fromMe) 0.dp else 48.dp,
            ),
        contentAlignment = if (fromMe) Alignment.CenterEnd else Alignment.CenterStart,
    ) {
        Row(
            Modifier
                .clip(RoundedCornerShape(18.dp))
                .background(bubbleBrush)
                .background(if (isFlashed) brand.ai.copy(alpha = 0.25f) else Color.Transparent)
                .clearAndSetSemantics { contentDescription = shown.accessibilityLabel }
                .padding(horizontal = 12.dp, vertical = 10.dp),
            horizontalArrangement = Arrangement.spacedBy(10.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Box(
                Modifier.size(34.dp).background(wellColor, CircleShape),
                contentAlignment = Alignment.Center,
            ) {
                Icon(
                    painter = painterResource(icon),
                    contentDescription = null,
                    modifier = Modifier.size(18.dp),
                    tint = accentInk,
                )
            }
            Column(verticalArrangement = Arrangement.spacedBy(1.dp)) {
                BasicText(
                    shown.title,
                    style = body(accentInk).copy(fontWeight = FontWeight.SemiBold),
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
                BasicText(
                    shown.detail,
                    style = small(detailInk).copy(fontFeatureSettings = "tnum"),
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
    }
}
