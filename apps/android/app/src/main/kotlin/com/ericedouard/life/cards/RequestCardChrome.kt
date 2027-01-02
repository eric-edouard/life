package com.ericedouard.life.cards

import android.text.format.DateFormat
import androidx.compose.foundation.LocalIndication
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.ericedouard.life.R
import com.ericedouard.life.answers.Answers
import com.ericedouard.life.answers.HisClock
import com.ericedouard.life.answers.RequestForOwner
import com.ericedouard.life.answers.RequestForOwner.Option
import com.ericedouard.life.answers.effect
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.MIN_TOUCH_TARGET_DP
import com.ericedouard.life.ui.heading
import com.ericedouard.life.ui.ifItFits
import com.ericedouard.life.ui.keepsRoomOnly
import com.ericedouard.life.ui.overItsLabel
import com.ericedouard.life.ui.small
import com.ericedouard.life.ui.springPress
import java.time.Instant
import java.time.ZoneId

/** A round key beside a draft: his pencil, or the sparkle that asks Life. */
@Composable
internal fun DraftKey(icon: Int, label: String, isOn: Boolean = false, onClick: () -> Unit) {
    val brand = Brand.current
    IconButton(
        onClick,
        Modifier.size(MIN_TOUCH_TARGET_DP.dp).semantics { selected = isOn }.clip(CircleShape).background(if (isOn) brand.ink else brand.tint),
    ) {
        Icon(painterResource(icon), label, Modifier.size(18.dp), tint = if (isOn) brand.page else brand.ink)
    }
}

@Composable
internal fun OptionWithEffect(
    card: RequestForOwner, option: Option, answers: Answers, label: String, isBusy: Boolean, busyStatus: String?, confirmedLabel: String?,
    isHidden: Boolean, now: Instant, clock: HisClock, modifier: Modifier = Modifier, isPrimary: Boolean = false, onClick: () -> Unit,
) = Column(modifier.alpha(if (isHidden) 0f else 1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
    OptionButton(label, isPrimary = isPrimary, isBusy = isBusy, busyStatus = busyStatus, confirmedLabel = confirmedLabel, isHidden = isHidden, onClick = onClick)
    OptionEffect(card, option, answers, now, clock, isHidden = isBusy || confirmedLabel != null)
}

private const val SET_UP_UNLOCK = "Set up Unlock on this phone first. You type your computer’s password once."

/** What a tap does, under its button. An unlock says first that this phone has to be set up for it; once it is, the line goes and keeps its room. */
@Composable
internal fun OptionEffect(card: RequestForOwner, option: Option, answers: Answers, now: Instant, clock: HisClock, isHidden: Boolean) {
    val needsSetUp = option.unlocksHost && answers.needsUnlockSetUp
    val beganWithoutPassword = remember(card.ref, option.id) { needsSetUp }
    val effect = (if (needsSetUp || beganWithoutPassword) SET_UP_UNLOCK else card.effect(option, now, clock)) ?: return
    BasicText(
        effect,
        Modifier.keepsRoomOnly(beganWithoutPassword && !needsSetUp).alpha(if (isHidden) 0f else 1f),
        style = small(Brand.current.muted),
    )
}

@Composable
internal fun OptionButton(
    label: String, isPrimary: Boolean, isBusy: Boolean, busyStatus: String? = null, confirmedLabel: String? = null,
    isHidden: Boolean = false, modifier: Modifier = Modifier, onClick: () -> Unit,
) {
    val brand = Brand.current
    val isConfirmed = confirmedLabel != null
    val isInteractive = !isBusy && !isConfirmed && !isHidden
    val interactionSource = remember { MutableInteractionSource() }
    val fill = when {
        isConfirmed -> brand.ok
        isPrimary -> brand.ink
        else -> brand.tint
    }
    val contentColor = if (isConfirmed || isPrimary) brand.page else brand.ink
    Box(
        modifier
            .alpha(if (isHidden) 0f else 1f)
            .springPress(interactionSource, enabled = isInteractive)
            .clip(RoundedCornerShape(50))
            .background(fill)
            .clickable(
                interactionSource = interactionSource,
                indication = LocalIndication.current,
                enabled = isInteractive,
                role = Role.Button,
                onClick = onClick,
            )
            .heightIn(min = MIN_TOUCH_TARGET_DP.dp)
            .padding(horizontal = 20.dp, vertical = 12.dp),
        contentAlignment = Alignment.Center,
    ) {
        BasicText(
            label,
            modifier = Modifier.alpha(if (isBusy || isConfirmed) 0f else 1f),
            style = TextStyle(fontWeight = FontWeight.SemiBold, fontSize = 16.sp, textAlign = TextAlign.Center, color = contentColor),
        )
        if (isBusy) {
            Row(Modifier.matchParentSize().overItsLabel(), verticalAlignment = Alignment.CenterVertically) {
                CircularProgressIndicator(Modifier.size(16.dp), strokeWidth = 2.dp, color = contentColor)
                if (!busyStatus.isNullOrEmpty()) {
                    BasicText(
                        busyStatus, Modifier.ifItFits(), maxLines = 1,
                        style = TextStyle(fontWeight = FontWeight.SemiBold, fontSize = 16.sp, textAlign = TextAlign.Center, color = contentColor),
                    )
                }
            }
        } else if (isConfirmed) {
            Row(Modifier.matchParentSize().overItsLabel(), verticalAlignment = Alignment.CenterVertically) {
                Icon(painterResource(R.drawable.ic_tick), contentDescription = null, tint = contentColor, modifier = Modifier.size(16.dp))
                if (confirmedLabel.isNotEmpty()) {
                    BasicText(
                        confirmedLabel, Modifier.ifItFits(), maxLines = 1,
                        style = TextStyle(fontWeight = FontWeight.SemiBold, fontSize = 16.sp, textAlign = TextAlign.Center, color = contentColor),
                    )
                }
            }
        }
    }
}

@Composable
internal fun RequestCardHeader(title: String, matterLine: (@Composable () -> Unit)?) {
    val brand = Brand.current
    if (matterLine != null) {
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            BasicText(title, style = heading(brand.ink))
            matterLine()
        }
    } else {
        BasicText(title, style = heading(brand.ink))
    }
}

/** The title of a card that leaves some of its request out, over "View request ↗": a tap on either opens the whole of it,
 * as on iPhone (`ThreadActionRequestBody.swift`). Null `title`: the row above already shows it. */
@Composable
internal fun ViewRequestHeader(title: String?, open: () -> Unit) {
    val brand = Brand.current
    Column(
        Modifier.fillMaxWidth().clickable(role = Role.Button, onClick = open).heightIn(min = MIN_TOUCH_TARGET_DP.dp),
        verticalArrangement = Arrangement.spacedBy(2.dp, Alignment.CenterVertically),
    ) {
        if (title != null) BasicText(title, style = heading(brand.ink))
        BasicText("View request\u00A0↗", style = small(brand.muted))
    }
}

@Composable
internal fun hisClock() = HisClock(ZoneId.systemDefault(), DateFormat.is24HourFormat(LocalContext.current))
