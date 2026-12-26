package com.ericedouard.life.thread

import android.Manifest
import android.app.Application
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.ui.platform.LocalContext
import androidx.core.app.NotificationManagerCompat
import com.ericedouard.life.App
import com.ericedouard.life.onboarding.AskPermission
import com.ericedouard.life.onboarding.SetupStep
import com.ericedouard.life.push.NO_PLAY_SERVICES
import com.ericedouard.life.push.hasPlayServices
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.small

/** Notifications: Life's answers and reminders (`ToldStore`) and the cards it marks (`CardsTold`), by push; the computer's silence (`ReachStore`) and the pendant's alerts (`PendantAlerts`) with its sync alone. */
object NotificationsStep : SetupStep {
    override val id = "notifications"
    override val title = "Notifications"
    override val lead = "Only when something needs you."

    override fun isDone(app: App) = NotificationManagerCompat.from(app.getApplication<Application>()).areNotificationsEnabled()

    @Composable override fun Content(app: App, leave: () -> Unit) {
        val brand = Brand.current
        if (!hasPlayServices(LocalContext.current)) BasicText(NO_PLAY_SERVICES, style = small(brand.muted))
        AskPermission(app.store.refusals, app.setup::refresh, Manifest.permission.POST_NOTIFICATIONS, allow = "Allow notifications", name = "notifications")
    }
}
