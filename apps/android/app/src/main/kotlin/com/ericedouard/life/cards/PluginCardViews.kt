package com.ericedouard.life.cards

import androidx.compose.foundation.LocalIndication
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.ericedouard.life.R
import com.ericedouard.life.answers.RequestForOwner
import com.ericedouard.life.answers.RequestForOwner.Option
import com.ericedouard.life.answers.RequestForOwner.PluginCard
import com.ericedouard.life.answers.RequestThreadItem
import com.ericedouard.life.settings.pluginSymbolDrawable
import com.ericedouard.life.thread.ThreadRequestPresentation
import com.ericedouard.life.thread.ThreadRequestVerbPill
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.MIN_TOUCH_TARGET_DP
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.headline
import com.ericedouard.life.ui.heading
import com.ericedouard.life.ui.isLargeText
import com.ericedouard.life.ui.small
import com.ericedouard.life.ui.springPress

/** Maps a plugin fact icon to a bundled drawable; unknown icons give a neutral glyph, never a failed card. */
fun pluginFactIconDrawable(icon: PluginCard.Fact.Icon): Int = when (icon) {
    PluginCard.Fact.Icon.MICROPHONE -> R.drawable.ic_mic
    PluginCard.Fact.Icon.CHAT -> R.drawable.ic_chat
    PluginCard.Fact.Icon.MEMORY -> R.drawable.ic_archive
    PluginCard.Fact.Icon.MONEY -> R.drawable.ic_doc
    PluginCard.Fact.Icon.NETWORK -> R.drawable.ic_open
    PluginCard.Fact.Icon.COMPUTER -> R.drawable.ic_computer
    PluginCard.Fact.Icon.TOOL -> R.drawable.ic_settings
    PluginCard.Fact.Icon.UNKNOWN -> R.drawable.ic_sparkle
}

@Composable
internal fun pluginAccentColor(appearance: PluginCard.Appearance?): Color {
    val isDark = isSystemInDarkTheme()
    val brand = Brand.current
    return appearance?.resolveArgb(isDark)?.let(::Color) ?: brand.ai
}

/** Rounded tile showing the plugin's symbol in its accent, matching its Settings page look. */
@Composable
internal fun PluginTile(
    appearance: PluginCard.Appearance?,
    size: Dp,
    cornerRadius: Dp,
    iconSize: Dp,
) {
    val isDark = isSystemInDarkTheme()
    val accent = pluginAccentColor(appearance)
    val iconRes = pluginSymbolDrawable(appearance?.symbol) ?: R.drawable.ic_sparkle
    Box(
        Modifier
            .size(size)
            .clip(RoundedCornerShape(cornerRadius))
            .background(accent.copy(alpha = if (isDark) 0.20f else 0.14f)),
        contentAlignment = Alignment.Center,
    ) {
        Icon(
            painterResource(iconRes),
            contentDescription = null,
            tint = accent,
            modifier = Modifier.size(iconSize),
        )
    }
}

/** Chat row content for a plugin approval card (open or settled, solo or grouped). Never draws raw context text. */
@Composable
internal fun PluginCardRowContent(
    ask: RequestThreadItem,
    plugin: PluginCard,
    statusLine: CardLine?,
    isSettled: Boolean,
    verb: ThreadRequestPresentation.Verb?,
    isSoloOpen: Boolean,
) {
    val brand = Brand.current
    val settled = if (isSettled) pluginSettledStatus(ask) else null
    val subtitle = when {
        isSettled && settled != null -> null
        statusLine != null -> statusLine
        ask.isAnswerable -> CardLine(if (plugin.asks == PluginCard.Asks.ADD) "New plugin" else "Plugin")
        else -> null
    }
    val trailing: (@Composable () -> Unit)? = when {
        isSettled && settled != null -> {
            val (label, isAdded) = settled
            val color = if (isAdded) brand.ok else brand.muted
            {
                Row(
                    horizontalArrangement = Arrangement.spacedBy(5.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Icon(
                        painterResource(R.drawable.ic_tick),
                        contentDescription = null,
                        tint = color,
                        modifier = Modifier.size(16.dp),
                    )
                    BasicText(
                        label,
                        style = small(color).copy(fontWeight = FontWeight.Medium),
                        maxLines = 1,
                    )
                }
            }
        }
        verb != null && ask.isAnswerable -> {
            { ThreadRequestVerbPill(verb = verb, isPrimary = isSoloOpen) }
        }
        else -> null
    }

    if (isLargeText) {
        Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Row(
                Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                PluginTile(plugin.appearance, size = 44.dp, cornerRadius = 14.dp, iconSize = 22.dp)
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    BasicText(
                        plugin.name,
                        style = if (isSettled) body(brand.muted) else heading(brand.ink),
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                    )
                    subtitle?.let {
                        BasicText(
                            it.words,
                            style = small(if (it.isProblem) brand.flag else brand.muted),
                            maxLines = 2,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
            }
            trailing?.invoke()
        }
    } else {
        Row(
            Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            PluginTile(plugin.appearance, size = 44.dp, cornerRadius = 14.dp, iconSize = 22.dp)
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                BasicText(
                    plugin.name,
                    style = if (isSettled) body(brand.muted) else heading(brand.ink),
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
                subtitle?.let {
                    BasicText(
                        it.words,
                        style = small(if (it.isProblem) brand.flag else brand.muted),
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
            trailing?.invoke()
        }
    }
}

/** What a plugin's card says, open or settled: large tile, question headline, description and plain fact rows. */
@Composable
internal fun PluginCardSummary(plugin: PluginCard, question: String) {
    val brand = Brand.current
    val accent = pluginAccentColor(plugin.appearance)
    Column(Modifier.fillMaxWidth()) {
        Spacer(Modifier.height(12.dp))
        PluginTile(plugin.appearance, size = 76.dp, cornerRadius = 22.dp, iconSize = 38.dp)
        Spacer(Modifier.height(22.dp))
        BasicText(
            question,
            modifier = Modifier.semantics { heading() },
            style = headline(brand.ink),
        )
        plugin.description?.takeIf { it.isNotBlank() }?.let { description ->
            Spacer(Modifier.height(8.dp))
            BasicText(description, style = body(brand.muted))
        }
        Spacer(Modifier.height(28.dp))
        Column(verticalArrangement = Arrangement.spacedBy(20.dp)) {
            plugin.facts.forEach { fact ->
                Row(
                    Modifier
                        .fillMaxWidth()
                        .semantics(mergeDescendants = true) {},
                    horizontalArrangement = Arrangement.spacedBy(14.dp),
                    verticalAlignment = Alignment.Top,
                ) {
                    Icon(
                        painterResource(pluginFactIconDrawable(fact.icon)),
                        contentDescription = null,
                        tint = accent,
                        modifier = Modifier.padding(top = 2.dp).size(22.dp),
                    )
                    Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                        BasicText(
                            fact.title,
                            style = body(brand.ink).copy(fontWeight = FontWeight.Medium),
                        )
                        fact.detail?.takeIf { it.isNotBlank() }?.let { detail ->
                            BasicText(detail, style = small(brand.muted))
                        }
                    }
                }
            }
        }
    }
}

/** Full-screen plugin approval card: large tile, question headline, description, plain fact rows, and primary + quiet option. */
@Composable
internal fun PluginCardFullContent(
    card: RequestForOwner,
    plugin: PluginCard,
    options: List<Option>,
    primaryOption: Option?,
    isAnyBusy: Boolean,
    activeTappedId: String?,
    busyStatusFor: (Option) -> String?,
    confirmedLabelFor: (Option) -> String?,
    isHiddenOption: (String) -> Boolean,
    labelFor: (Option) -> String,
    failureLine: CardLine?,
    onTap: (Option) -> Unit,
) {
    val brand = Brand.current

    Column(Modifier.fillMaxWidth()) {
        PluginCardSummary(plugin, card.question.ifBlank { card.title.ifBlank { plugin.name } })
        Spacer(Modifier.height(32.dp))
        val primary = primaryOption ?: options.firstOrNull { it.id == "allow" } ?: options.firstOrNull()
        val secondary = options.filter { it != primary }
        Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            primary?.let { option ->
                OptionButton(
                    label = labelFor(option),
                    isPrimary = true,
                    isBusy = isAnyBusy && activeTappedId == option.id,
                    busyStatus = busyStatusFor(option),
                    confirmedLabel = confirmedLabelFor(option),
                    isHidden = isHiddenOption(option.id),
                    modifier = Modifier.fillMaxWidth(),
                    onClick = { onTap(option) },
                )
            }
            secondary.forEach { option ->
                QuietPluginOptionButton(
                    label = labelFor(option),
                    isBusy = isAnyBusy && activeTappedId == option.id,
                    busyStatus = busyStatusFor(option),
                    confirmedLabel = confirmedLabelFor(option),
                    isHidden = isHiddenOption(option.id),
                    onClick = { onTap(option) },
                )
            }
            failureLine?.let { line ->
                Spacer(Modifier.height(6.dp))
                BasicText(
                    line.words,
                    modifier = Modifier.fillMaxWidth(),
                    style = small(if (line.isProblem) brand.flag else brand.muted).copy(textAlign = TextAlign.Center),
                )
            }
        }
    }
}

/** Quiet full-width text button beneath the primary action on a plugin card (e.g. "Don't add"). */
@Composable
private fun QuietPluginOptionButton(
    label: String,
    isBusy: Boolean,
    busyStatus: String?,
    confirmedLabel: String?,
    isHidden: Boolean,
    onClick: () -> Unit,
) {
    val brand = Brand.current
    val isConfirmed = confirmedLabel != null
    val isInteractive = !isBusy && !isConfirmed && !isHidden
    val interactionSource = remember { MutableInteractionSource() }
    val contentColor = if (isConfirmed) brand.ok else brand.muted
    Box(
        Modifier
            .fillMaxWidth()
            .alpha(if (isHidden) 0f else 1f)
            .springPress(interactionSource, enabled = isInteractive)
            .clip(RoundedCornerShape(50))
            .clickable(
                interactionSource = interactionSource,
                indication = LocalIndication.current,
                enabled = isInteractive,
                role = Role.Button,
                onClick = onClick,
            )
            .heightIn(min = MIN_TOUCH_TARGET_DP.dp)
            .padding(horizontal = 20.dp, vertical = 14.dp),
        contentAlignment = Alignment.Center,
    ) {
        BasicText(
            label,
            modifier = Modifier.alpha(if (isBusy || isConfirmed) 0f else 1f),
            style = TextStyle(
                fontFamily = Brand.sans,
                fontWeight = FontWeight.Medium,
                fontSize = 16.sp,
                textAlign = TextAlign.Center,
                color = contentColor,
            ),
        )
        if (isBusy) {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                CircularProgressIndicator(Modifier.size(16.dp), strokeWidth = 2.dp, color = contentColor)
                if (!busyStatus.isNullOrEmpty()) {
                    BasicText(
                        busyStatus,
                        style = TextStyle(
                            fontFamily = Brand.sans,
                            fontWeight = FontWeight.Medium,
                            fontSize = 16.sp,
                            textAlign = TextAlign.Center,
                            color = contentColor,
                        ),
                    )
                }
            }
        } else if (isConfirmed) {
            Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
                Icon(painterResource(R.drawable.ic_tick), contentDescription = null, tint = contentColor, modifier = Modifier.size(16.dp))
                if (confirmedLabel.isNotEmpty()) {
                    BasicText(
                        confirmedLabel,
                        style = TextStyle(
                            fontFamily = Brand.sans,
                            fontWeight = FontWeight.Medium,
                            fontSize = 16.sp,
                            textAlign = TextAlign.Center,
                            color = contentColor,
                        ),
                    )
                }
            }
        }
    }
}
