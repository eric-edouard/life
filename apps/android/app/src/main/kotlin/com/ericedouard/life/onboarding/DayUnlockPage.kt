package com.ericedouard.life.onboarding

import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.ericedouard.life.settings.phone.ComputerState
import com.ericedouard.life.settings.phone.LaptopPicture
import com.ericedouard.life.ui.Pill

/**
 * Setup on a phone that doesn't keep the computer's password, where he uses Unlock: it never leaves the phone it was
 * typed on, so a new one asks for it here rather than at the first locked computer (`DayUnlockPage.swift`).
 */
@Composable
internal fun DayUnlockPage(isLit: Boolean, onSetUp: () -> Unit, leave: (DayLeave) -> Unit) = DayPage(
    heading = if (isLit) "This phone has the key" else "Unlock your computer\nfrom this phone",
    lead = if (isLit) "When your computer is locked, tap Unlock." else "Type its password once.\nIt stays on this phone.",
    picture = { LaptopPicture(ComputerState(ComputerState.Power.Awake, isLocked = !isLit)) },
    foot = {
        if (isLit) {
            Pill("Next", primary = true, Modifier.fillMaxWidth()) { leave(DayLeave.Next) }
        } else {
            Pill("Set up Unlock", primary = true, Modifier.fillMaxWidth(), onClick = onSetUp)
            Spacer(Modifier.height(8.dp))
            Pill("Not now", primary = false, Modifier.fillMaxWidth()) { leave(DayLeave.Later) }
        }
    },
)
