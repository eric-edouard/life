package com.ericedouard.life.update

import android.content.Context
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import com.ericedouard.life.App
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

/** A new version of the app, while there is one: what it is, and the file. */
@Composable
fun NewVersion(app: App) {
    val version = app.newVersion ?: return
    val open = LocalOpenLink.current
    Panel {
        SectionHeading("Life $version is ready for this phone")
        BasicText("Your browser downloads it. Open the file and tap Update. Your pairing stays.", style = body(Brand.current.ink))
        Pill("Get Life $version", primary = true, Modifier.fillMaxWidth()) { open(FILE) }
    }
}
