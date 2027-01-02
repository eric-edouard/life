package com.ericedouard.life.screen

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.ericedouard.life.R
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.isLargeText
import com.ericedouard.life.ui.small

/** Bottom controls over the live screen: permission/UAC banners, refocus, key strip, display/clipboard menus, Type/Done. */
@Composable
internal fun ComputerScreenBottomBar(
    view: ComputerScreenView,
    hands: ComputerScreenHands,
    screen: ComputerScreen.Screen,
    onPasteFromPhone: () -> Unit,
    onCopyFromComputer: () -> Unit,
    onOpenUpdates: () -> Unit,
    card: ComputerScreenCard?,
    /** Fill card, while a shop's page is in his hands there; null: none is, or he types. */
    fillCard: (@Composable ColumnScope.() -> Unit)?,
    /** Whether the card's Done is the next thing to tap: not while his payment card is still to be filled. */
    isDoneNext: Boolean,
    onRefocus: (() -> Unit)?,
    modifier: Modifier = Modifier,
    /** Opens Accessibility's step, while the computer says it is still to do; null: trying again shows what changed. */
    onSetUpControl: (() -> Unit)? = null,
) {
    val brand = Brand.current
    val config = LocalConfiguration.current

    Column(modifier, verticalArrangement = Arrangement.spacedBy(8.dp)) {
        if (!screen.canControl) {
            ScreenNote("To tap and type here, open System Settings on your computer, then Privacy & Security, then Accessibility, and turn on Life.") {
                LookOnlyAction(onSetUpControl, view::open, it)
            }
        }
        view.updateNeeded?.let { why ->
            ScreenNote(why) { Pill("Open Updates", primary = false, it, onClick = onOpenUpdates) }
        }
        if (view.isOutOfReach) {
            BasicText(
                "What’s in front runs as administrator. Windows lets it be used only at the computer itself.",
                Modifier
                    .align(Alignment.CenterHorizontally)
                    .widthIn(max = 520.dp)
                    .overScreen(RoundedCornerShape(Brand.panel))
                    .padding(horizontal = 14.dp, vertical = 10.dp)
                    .semantics { liveRegion = LiveRegionMode.Polite },
                style = small(brand.ink),
            )
        }

        if (onRefocus != null) {
            Pill("Refocus", primary = false, Modifier.align(Alignment.CenterHorizontally).overScreen(), onClick = onRefocus)
        }
        fillCard?.invoke(this)
        // A card's Done keeps its place while he types: the keys stand over it.
        if (card != null && hands.isTyping) {
            ModifierKeyStrip(isWindows = screen.isWindows, hands = hands, onPasteFromPhone = onPasteFromPhone)
        }

        Row(
            Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            if (card != null) {
                Unit
            } else if (hands.isTyping) {
                ModifierKeyStrip(
                    isWindows = screen.isWindows,
                    hands = hands,
                    onPasteFromPhone = onPasteFromPhone,
                    modifier = Modifier.weight(1f),
                )
            } else {
                Spacer(Modifier.weight(1f))
            }

            if (screen.displays.size > 1 || screen.supportsPhoneScreen) {
                DisplayAndPhoneScreenMenu(
                    screen = screen,
                    onPickDisplay = view::showDisplay,
                    onPickPhoneScreen = {
                        view.showPhoneScreen(
                            width = config.screenWidthDp.toDouble(),
                            height = config.screenHeightDp.toDouble(),
                        )
                    },
                )
            }

            ClipboardMenu(
                preview = view.clipboardPreview,
                onPasteToComputer = onPasteFromPhone,
                onCopyFromComputer = onCopyFromComputer,
            )

            if (screen.canControl) {
                Pill(
                    text = if (!hands.isTyping) "Type" else if (card != null) "Hide" else "Done",
                    primary = false,
                    modifier = Modifier.overScreen(),
                ) { hands.isTyping = !hands.isTyping }
            }

            if (card != null && !isLargeText) {
                Spacer(Modifier.weight(1f))
                ComputerScreenDone(card, isNext = isDoneNext)
            }
        }
        if (card != null && isLargeText) ComputerScreenDone(card, Modifier.fillMaxWidth(), isDoneNext)
    }
}

/** Why something can't be done here, and the one thing to do about it: under the words in large text. */
@Composable
private fun ColumnScope.ScreenNote(words: String, action: @Composable (Modifier) -> Unit) {
    val panel = Modifier
        .align(Alignment.CenterHorizontally)
        .widthIn(max = 520.dp)
        .overScreen(RoundedCornerShape(Brand.panel))
        .padding(horizontal = 14.dp, vertical = 10.dp)
    val said = Modifier.semantics { liveRegion = LiveRegionMode.Polite }
    if (isLargeText) {
        Column(panel, Arrangement.spacedBy(12.dp)) {
            BasicText(words, said, style = small(Brand.current.ink))
            action(Modifier.fillMaxWidth())
        }
    } else {
        Row(panel, Arrangement.spacedBy(12.dp), Alignment.CenterVertically) {
            BasicText(words, said.weight(1f), style = small(Brand.current.ink))
            action(Modifier)
        }
    }
}

@Composable
private fun LookOnlyAction(onSetUp: (() -> Unit)?, onTryAgain: () -> Unit, modifier: Modifier = Modifier) {
    Box(modifier, propagateMinConstraints = true) {
        // The longer label holds the room, so a late read moves nothing.
        Pill("Try again", primary = false, Modifier.alpha(0f).clearAndSetSemantics {}) {}
        Pill(if (onSetUp != null) "Set up" else "Try again", primary = false, Modifier.matchParentSize(), onClick = onSetUp ?: onTryAgain)
    }
}

@Composable
private fun DisplayAndPhoneScreenMenu(
    screen: ComputerScreen.Screen,
    onPickDisplay: (Long) -> Unit,
    onPickPhoneScreen: () -> Unit,
) {
    var expanded by remember { mutableStateOf(false) }
    Box {
        ScreenIconButton(
            icon = if (screen.isPhoneScreen) R.drawable.ic_phone else R.drawable.ic_full,
            label = if (screen.isPhoneScreen) "Phone screen" else "Display",
        ) { expanded = true }

        DropdownMenu(expanded = expanded, onDismissRequest = { expanded = false }) {
            for (display in screen.displays) {
                val isSelected = !screen.isPhoneScreen && display.id == screen.display
                DropdownMenuItem(
                    text = { Text(if (isSelected) "✓ ${display.name}" else display.name) },
                    onClick = {
                        expanded = false
                        onPickDisplay(display.id)
                    },
                )
            }
            if (screen.supportsPhoneScreen) {
                if (screen.displays.isNotEmpty()) HorizontalDivider()
                DropdownMenuItem(
                    text = {
                        Column {
                            Text(if (screen.isPhoneScreen) "✓ Phone screen" else "Phone screen")
                            Text(
                                "Fits your phone, closes when you leave",
                                style = small(Brand.current.muted),
                            )
                        }
                    },
                    onClick = {
                        expanded = false
                        onPickPhoneScreen()
                    },
                )
            }
        }
    }
}

internal fun clipboardMenuHeader(preview: ComputerScreen.ClipboardPreview?): String = when (preview?.kind) {
    ComputerScreen.ClipboardKind.Text ->
        preview.preview?.takeIf { it.isNotEmpty() }?.let { "On computer: $it" } ?: "Computer clipboard is empty"
    ComputerScreen.ClipboardKind.Image -> "On computer: image"
    ComputerScreen.ClipboardKind.TooLarge -> "On computer: text over 64 KB"
    ComputerScreen.ClipboardKind.Empty -> "Computer clipboard is empty"
    null -> "Computer clipboard"
}

@Composable
private fun ClipboardMenu(
    preview: ComputerScreen.ClipboardPreview?,
    onPasteToComputer: () -> Unit,
    onCopyFromComputer: () -> Unit,
) {
    var expanded by remember { mutableStateOf(false) }
    val brand = Brand.current
    Box {
        ScreenIconButton(icon = R.drawable.ic_copy, label = "Clipboard") { expanded = true }

        DropdownMenu(expanded = expanded, onDismissRequest = { expanded = false }) {
            BasicText(
                clipboardMenuHeader(preview),
                Modifier.padding(horizontal = 16.dp, vertical = 8.dp),
                style = small(brand.muted),
            )
            HorizontalDivider()
            DropdownMenuItem(
                text = {
                    Column {
                        Text("Paste to computer")
                        Text("Sends your phone clipboard", style = small(brand.muted))
                    }
                },
                onClick = {
                    expanded = false
                    onPasteToComputer()
                },
            )
            DropdownMenuItem(
                text = {
                    Column {
                        Text("Copy from computer")
                        Text("Puts it on this phone", style = small(brand.muted))
                    }
                },
                onClick = {
                    expanded = false
                    onCopyFromComputer()
                },
            )
        }
    }
}

@Composable
internal fun ScreenIconButton(
    icon: Int,
    label: String,
    onClick: () -> Unit,
) {
    val brand = Brand.current
    Box(
        Modifier
            .size(44.dp)
            .overScreen(CircleShape)
            .clickable(role = Role.Button, onClick = onClick)
            .semantics { contentDescription = label },
        contentAlignment = Alignment.Center,
    ) {
        Icon(
            painterResource(icon),
            contentDescription = null,
            modifier = Modifier.size(18.dp),
            tint = brand.ink,
        )
    }
}
