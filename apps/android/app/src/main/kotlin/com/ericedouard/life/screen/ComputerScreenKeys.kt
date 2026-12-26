package com.ericedouard.life.screen

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.body

private data class ModifierKey(val modifier: ComputerScreen.Modifier, val mark: String, val label: String)
private data class NamedKey(val id: String, val mark: String, val label: String)

private val MAC_MODIFIERS = listOf(
    ModifierKey(ComputerScreen.Modifier.Command, "⌘", "Command"),
    ModifierKey(ComputerScreen.Modifier.Option, "⌥", "Option"),
    ModifierKey(ComputerScreen.Modifier.Control, "⌃", "Control"),
    ModifierKey(ComputerScreen.Modifier.Shift, "⇧", "Shift"),
)

private val WINDOWS_MODIFIERS = listOf(
    ModifierKey(ComputerScreen.Modifier.Control, "Ctrl", "Control"),
    ModifierKey(ComputerScreen.Modifier.Option, "Alt", "Alt"),
    ModifierKey(ComputerScreen.Modifier.Shift, "Shift", "Shift"),
    ModifierKey(ComputerScreen.Modifier.Command, "⊞", "Windows"),
)

private val NAMED_KEYS = listOf(
    NamedKey("escape", "esc", "Escape"),
    NamedKey("tab", "tab", "Tab"),
    NamedKey("left", "←", "Left"),
    NamedKey("down", "↓", "Down"),
    NamedKey("up", "↑", "Up"),
    NamedKey("right", "→", "Right"),
)

/** Platform-aware modifier and named-key strip shown while typing on the computer (`ComputerScreenKeys.swift`). */
@Composable
internal fun ModifierKeyStrip(
    isWindows: Boolean,
    hands: ComputerScreenHands,
    onPasteFromPhone: () -> Unit,
    modifier: Modifier = Modifier,
) {
    Row(
        modifier
            .overScreen(RoundedCornerShape(Brand.panel))
            .horizontalScroll(rememberScrollState())
            .padding(horizontal = 6.dp, vertical = 2.dp),
        horizontalArrangement = Arrangement.spacedBy(2.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        KeyChip(mark = "Paste", label = "Paste from phone", isHeld = false, onClick = onPasteFromPhone)
        val mods = if (isWindows) WINDOWS_MODIFIERS else MAC_MODIFIERS
        for (mod in mods) {
            val isHeld = mod.modifier in hands.modifiers
            KeyChip(mark = mod.mark, label = mod.label, isHeld = isHeld) { hands.toggle(mod.modifier) }
        }
        for (key in NAMED_KEYS) {
            KeyChip(mark = key.mark, label = key.label, isHeld = false) { hands.pressKey(key.id) }
        }
    }
}

@Composable
private fun KeyChip(
    mark: String,
    label: String,
    isHeld: Boolean,
    onClick: () -> Unit,
) {
    val brand = Brand.current
    Box(
        Modifier
            .heightIn(min = 44.dp)
            .widthIn(min = 36.dp)
            .clip(RoundedCornerShape(Brand.control))
            .background(if (isHeld) brand.ink else Color.Transparent)
            .clickable(role = Role.Button, onClick = onClick)
            .semantics {
                contentDescription = label
                selected = isHeld
            }
            .padding(horizontal = 8.dp),
        contentAlignment = Alignment.Center,
    ) {
        BasicText(mark, style = body(if (isHeld) brand.page else brand.ink))
    }
}
