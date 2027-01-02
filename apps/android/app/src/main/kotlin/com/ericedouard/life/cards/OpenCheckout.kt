package com.ericedouard.life.cards

import android.content.ActivityNotFoundException
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import com.ericedouard.life.screen.BrowserTurnLaunch
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.MIN_TOUCH_TARGET_DP
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.customTabIntent
import com.ericedouard.life.ui.small
import kotlin.math.roundToInt

/**
 * A checkout card's one way to its page (`OpenCheckout.swift`). With its own address it opens in his own browser, a
 * sheet over the card; else, or when he asks, it is the page on his computer. Neither answers the card.
 */
@Composable
internal fun OpenCheckout(launch: BrowserTurnLaunch, isOutOfReach: Boolean, onOpenOnComputer: (BrowserTurnLaunch) -> Unit) {
    val url = launch.checkoutUrl
    val inApp = url == null && launch.inAppCheckout
    val window = LocalWindowInfo.current
    // What the browser answers says nothing of whether he paid.
    val tab = rememberLauncherForActivityResult(ActivityResultContracts.StartActivityForResult()) { }
    Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally) {
        Pill(
            text = "Open checkout",
            primary = true,
            // His own browser needs nothing of his computer; in-app and computer checkout both need the Mac link.
            enabled = url != null || !isOutOfReach,
            modifier = Modifier.fillMaxWidth(),
        ) {
            if (url == null) {
                onOpenOnComputer(launch.copy(startInApp = inApp))
            } else {
                try {
                    tab.launch(customTabIntent(url, heightPx = (window.containerSize.height * SHEET_HEIGHT).roundToInt()))
                } catch (_: ActivityNotFoundException) {
                    onOpenOnComputer(launch.copy(startInApp = false))
                }
            }
        }
        if (url != null || inApp) {
            Box(
                Modifier
                    .heightIn(min = MIN_TOUCH_TARGET_DP.dp)
                    .clickable(enabled = !isOutOfReach, role = Role.Button) {
                        onOpenOnComputer(launch.copy(startInApp = false))
                    }
                    .alpha(if (isOutOfReach) 0.45f else 1f),
                contentAlignment = Alignment.Center,
            ) {
                BasicText("Open on computer instead", style = small(Brand.current.muted))
            }
        }
    }
}

private const val SHEET_HEIGHT = 0.88f
