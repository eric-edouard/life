package com.ericedouard.life.connector

import android.app.NotificationManager
import android.content.Context
import android.content.Intent
import android.os.Build
import androidx.core.net.toUri

/** Explicit intents targeting root `MainActivity` so subpackages never import the root package. */
object MainScreenIntent {
    private const val MAIN_ACTIVITY = "com.ericedouard.life.MainActivity"

    fun open(context: Context): Intent = Intent().setClassName(context, MAIN_ACTIVITY)

    fun view(context: Context, link: String): Intent =
        Intent(Intent.ACTION_VIEW, link.toUri()).setClassName(context, MAIN_ACTIVITY)

    fun action(context: Context, action: String): Intent =
        Intent(action).setClassName(context, MAIN_ACTIVITY)
}

/** Whether Android currently allows this app to post full-screen alarm notifications. */
internal fun NotificationManager.mayFillScreen(): Boolean = Build.VERSION.SDK_INT < 34 || canUseFullScreenIntent()
