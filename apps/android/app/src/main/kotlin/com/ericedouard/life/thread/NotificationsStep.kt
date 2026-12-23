package com.ericedouard.life.thread

import android.Manifest
import android.app.Application
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.core.app.NotificationManagerCompat
import com.ericedouard.life.App
import com.ericedouard.life.onboarding.AskPermission
import com.ericedouard.life.onboarding.SetupStep
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Panel
import com.ericedouard.life.ui.heading
import com.ericedouard.life.ui.small

/** Notifications: today Life's answers (`ToldStore`), the cards it marks (`CardsTold`), the computer's silence (`ReachStore`) and the pendant's alerts (`PendantAlerts`), all with its sync alone, so it promises no more. */
object NotificationsStep : SetupStep {
    override val id = "notifications"
    override val title = "Notifications"
    override val lead = "Life tells you when it has answered you, when something needs you, when your computer stops answering, and when your pendant does, like a low battery. For now, only with your pendant’s sync on."

    override fun isDone(app: App) = NotificationManagerCompat.from(app.getApplication<Application>()).areNotificationsEnabled()

    @Composable override fun Content(app: App, leave: () -> Unit) {
        val brand = Brand.current
        // Made up.
        Panel {
            BasicText("Life", style = heading(brand.ink))
            BasicText("The table at Café Lumen is free at 19:30 on Friday.", style = small(brand.muted))
        }
        AskPermission(app, Manifest.permission.POST_NOTIFICATIONS, allow = "Allow notifications", name = "notifications")
    }
}
