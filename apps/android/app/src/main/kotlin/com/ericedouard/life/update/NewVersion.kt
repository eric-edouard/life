package com.ericedouard.life.update

import android.content.Context
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import com.ericedouard.life.App
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.connector.readNewestVersion
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.LocalOpenLink
import com.ericedouard.life.ui.Panel
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.SectionHeading
import com.ericedouard.life.ui.body

/** Life's newest file for Android phones, always (`docs/releasing.md`). The app never asks it itself: his browser does, on his tap. */
private const val FILE = "https://github.com/eric-edouard/life/releases/latest/download/Life.apk"

/** The version installed; null for a build for development (`0.0.0`), over which no release installs. */
fun installedVersion(context: Context): String? =
    context.packageManager.getPackageInfo(context.packageName, 0).versionName.takeIf { it != "0.0.0" }

/** Whether `offered`, as his computer says it, is newer than `installed`. Anything but two versions is not. */
internal fun isNewer(offered: String?, installed: String?): Boolean {
    val (new, held) = listOf(offered, installed).map { it.orEmpty().split(".").map(String::toIntOrNull) }
    if (new.size != 3 || held.size != 3 || null in new || null in held) return false
    return new.zip(held).firstOrNull { (a, b) -> a != b }?.let { (a, b) -> a!! > b!! } ?: false
}

/** A later version of this app than the one installed, as his computer knows it. `api`: the computer paired now. */
class LaterVersion(private val installed: String?, private val api: () -> LifeAPI?) {
    var offered by mutableStateOf<String?>(null)
        private set

    /** Asked each time the app comes to the front. Out of reach, what was known stays. */
    suspend fun read() {
        val asked = api() ?: return
        try {
            val newest = asked.readNewestVersion()
            // Forgotten or paired again meanwhile: another computer's answer.
            if (api()?.pairingId != asked.pairingId) return
            offered = newest?.takeIf { isNewer(it, installed) }
        } catch (_: LifeError) {
        }
    }

    /** The pairing ended. */
    fun forget() {
        offered = null
    }
}

/** Whether the panel below shows: a computer that goes first is updated first (`HostUpdates.Next`). */
val App.hasNewVersion: Boolean get() = laterVersion.offered != null && hostUpdates.isPhonesTurn

/** A new version of the app, while there is one and the phone is next: what it is, and the file. */
@Composable
fun NewVersion(app: App) {
    val version = app.laterVersion.offered?.takeIf { app.hasNewVersion } ?: return
    val open = LocalOpenLink.current
    Panel {
        SectionHeading("Life $version is ready for this phone")
        BasicText("Your browser downloads it. Open the file and tap Update. Your pairing stays.", style = body(Brand.current.ink))
        Pill("Get Life $version", primary = true, Modifier.fillMaxWidth()) { open(FILE) }
    }
}
