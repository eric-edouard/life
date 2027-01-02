package com.ericedouard.life.cards

import android.app.KeyguardManager
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.provider.Settings
import androidx.compose.runtime.Composable
import androidx.compose.ui.platform.LocalContext
import com.ericedouard.life.answers.PhoneProtection
import com.ericedouard.life.signin.PhoneBiometry
import com.ericedouard.life.ui.Pill

/** Whether this phone has it now, as Android says. */
internal fun PhoneProtection.isSet(context: Context): Boolean = when (this) {
    PhoneProtection.ScreenLock -> context.getSystemService(KeyguardManager::class.java).isDeviceSecure
    PhoneProtection.Biometrics -> PhoneBiometry.current(context).available
}

/** Android's page for a screen lock, a fingerprint and a face. */
internal fun Context.openSecuritySettings() = try {
    startActivity(Intent(Settings.ACTION_SECURITY_SETTINGS))
} catch (_: ActivityNotFoundException) {
    startActivity(Intent(Settings.ACTION_SETTINGS))
}

/** Under why this phone can't tell it is him, when what it lacks is known. */
@Composable
internal fun SecuritySettingsPill() {
    val context = LocalContext.current
    Pill("Open security settings", primary = false) { context.openSecuritySettings() }
}
