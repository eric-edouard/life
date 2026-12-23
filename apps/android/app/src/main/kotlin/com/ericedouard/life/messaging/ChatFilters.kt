package com.ericedouard.life.messaging

import androidx.compose.foundation.background
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.material3.minimumInteractiveComponentSize
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.toggleableState
import androidx.compose.ui.state.ToggleableState
import androidx.compose.ui.unit.dp
import com.ericedouard.life.connector.ListedNetwork
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.DesignBasic
import com.ericedouard.life.ui.LocalDesign
import com.ericedouard.life.ui.small

/** Which chats show, over the list: by person, and each network, several at once. None picked is all of them; a long
 * press picks that one alone. */
@Composable
internal fun ChatFilters(networks: List<ListedNetwork>, chats: Chats, showBy: (person: Boolean) -> Unit) {
    Row(
        Modifier.horizontalScroll(rememberScrollState()).padding(horizontal = LocalDesign.current[DesignBasic.Gutter].dp),
        Arrangement.spacedBy(8.dp),
    ) {
        Chip(isOn = chats.isByPerson, says = "By person", tap = { showBy(!chats.isByPerson) }) { ChipWords("By person", chats.isByPerson) }
        // One he picked stays here to be taken off, though its network left.
        val listed = networks + chats.sources.orEmpty().filter { source -> networks.none { it.source == source } }.map { ListedNetwork(it, networkName(it)) }
        listed.forEach { network ->
            val isOn = network.source in chats.sources.orEmpty()
            Chip(
                isOn, says = network.label + if (network.unread > 0) ", ${network.unread} unread" else "", tap = { chats.toggle(network.source) },
                only = "Only ${network.label}" to { chats.showOnly(network.source) },
            ) {
                NetworkMark(network.source, Modifier.size(18.dp))
                ChipWords(network.label, isOn)
            }
        }
    }
}

@Composable
private fun ChipWords(words: String, isOn: Boolean) = Brand.current.let { BasicText(words, style = small(if (isOn) it.page else it.ink)) }

/** As a filter chip of Material's, filled like `Pill` (the brand draws no borders), and with a long press. */
@Composable
private fun Chip(isOn: Boolean, says: String, tap: () -> Unit, only: Pair<String, () -> Unit>? = null, content: @Composable RowScope.() -> Unit) {
    val brand = Brand.current
    val haptics = LocalHapticFeedback.current
    Row(
        Modifier.minimumInteractiveComponentSize().clip(CircleShape).background(if (isOn) brand.ink else brand.tint)
            .combinedClickable(
                role = Role.Checkbox, onLongClickLabel = only?.first, onLongClick = only?.second,
                onClick = {
                    haptics.performHapticFeedback(HapticFeedbackType.SegmentTick)
                    tap()
                },
            )
            .semantics(mergeDescendants = true) {
                toggleableState = if (isOn) ToggleableState.On else ToggleableState.Off
                contentDescription = says
            }
            .heightIn(min = 36.dp).padding(horizontal = 14.dp),
        Arrangement.spacedBy(6.dp), Alignment.CenterVertically, content,
    )
}
