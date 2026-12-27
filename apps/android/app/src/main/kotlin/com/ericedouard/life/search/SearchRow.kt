package com.ericedouard.life.search

import androidx.annotation.DrawableRes
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.ericedouard.life.R
import com.ericedouard.life.messaging.NetworkMark
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Face
import com.ericedouard.life.ui.MIN_TOUCH_TARGET_DP
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.isLargeText
import com.ericedouard.life.ui.small

private val ROW_FACE = 44.dp
private val NETWORK_BADGE = 16.dp

/**
 * One search result row (ported from iOS `SearchRow.swift`): face or mark on the left,
 * title + optional timestamp, and up to two muted lines with matched query tokens in full ink.
 */
@Composable
internal fun SearchRow(
    title: String,
    tokens: List<String>,
    onClick: () -> Unit,
    time: String? = null,
    detail: String? = null,
    leading: @Composable () -> Unit,
) {
    val brand = Brand.current
    val isLarge = isLargeText
    Row(
        Modifier
            .fillMaxWidth()
            .heightIn(min = MIN_TOUCH_TARGET_DP.dp)
            .clickable(role = Role.Button, onClick = onClick)
            .padding(vertical = 10.dp)
            .semantics(mergeDescendants = true) {},
        horizontalArrangement = Arrangement.spacedBy(12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(Modifier.size(ROW_FACE), contentAlignment = Alignment.Center) { leading() }
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Row(
                Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                BasicText(
                    title,
                    Modifier.weight(1f),
                    maxLines = if (isLarge) 2 else 1,
                    overflow = TextOverflow.Ellipsis,
                    style = body(brand.ink).copy(fontWeight = FontWeight.Medium),
                )
                if (!isLarge && time != null) {
                    BasicText(
                        time,
                        maxLines = 1,
                        style = small(brand.muted),
                    )
                }
            }
            if (isLarge && time != null) {
                BasicText(time, maxLines = 1, style = small(brand.muted))
            }
            if (!detail.isNullOrEmpty()) {
                BasicText(
                    emphasized(detail, tokens, brand.ink),
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                    style = small(brand.muted),
                )
            }
        }
    }
}

/** The mark of a result that is no one's: Life's answer, what was said aloud, a setting. */
@Composable
internal fun SearchMark(@DrawableRes icon: Int) {
    val brand = Brand.current
    Box(
        Modifier.size(ROW_FACE).background(brand.tint, CircleShape),
        contentAlignment = Alignment.Center,
    ) {
        Icon(
            painterResource(icon),
            contentDescription = null,
            Modifier.size(20.dp),
            tint = brand.ink,
        )
    }
}

/** Face with optional network badge(s) at the bottom-end corner, matching chat list rows. */
@Composable
internal fun SearchChatFace(
    name: String,
    isOrganization: Boolean,
    picture: ImageBitmap?,
    networks: List<String>,
) {
    val brand = Brand.current
    Box(Modifier.size(ROW_FACE)) {
        Face(name, isOrganization, picture, ROW_FACE)
        if (networks.isNotEmpty()) {
            Row(Modifier.align(Alignment.BottomEnd).offset(3.dp, 2.dp)) {
                networks.forEach { network ->
                    val badge = Modifier.background(brand.page, CircleShape).padding(2.dp).size(NETWORK_BADGE)
                    if (network == "mail") Icon(painterResource(R.drawable.ic_mail), null, badge, tint = brand.ink)
                    else NetworkMark(network, badge)
                }
            }
        }
    }
}

internal fun emphasized(text: String, tokens: List<String>, highlight: Color): AnnotatedString {
    val ranges = GlobalSearch.matchRanges(text, tokens)
    if (ranges.isEmpty()) return AnnotatedString(text)
    return buildAnnotatedString {
        append(text)
        for (range in ranges) {
            addStyle(
                SpanStyle(color = highlight, fontWeight = FontWeight.SemiBold),
                start = range.first,
                end = range.last + 1,
            )
        }
    }
}
