package com.ericedouard.life.shell

import android.app.PendingIntent
import android.content.Intent
import android.graphics.drawable.Icon
import android.os.Build
import android.service.quicksettings.Tile
import android.service.quicksettings.TileService
import com.ericedouard.life.connector.MainScreenIntent
import com.ericedouard.life.R

/** Quick Settings tile that opens Life where he left it (`C169`, mirroring iPhone's `OpenLifeControl`). */
class OpenLifeTile : TileService() {
    override fun onStartListening() {
        super.onStartListening()
        val tile = qsTile ?: return
        tile.state = Tile.STATE_INACTIVE
        tile.label = "Life"
        tile.icon = Icon.createWithResource(this, R.drawable.ic_mark)
        tile.updateTile()
    }

    override fun onClick() {
        super.onClick()
        val intent = MainScreenIntent.view(this, ScreenLink.THREAD_LINK)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        if (Build.VERSION.SDK_INT >= 34) {
            val pending = PendingIntent.getActivity(this, 0, intent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
            startActivityAndCollapse(pending)
        } else {
            @Suppress("DEPRECATION")
            startActivityAndCollapse(intent)
        }
    }
}
