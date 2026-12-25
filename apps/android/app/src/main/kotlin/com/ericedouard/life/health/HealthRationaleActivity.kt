package com.ericedouard.life.health

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.text.BasicText
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.small
import com.ericedouard.life.ui.title

/**
 * Shown when the owner taps the privacy policy link inside Health Connect's permission dialog
 * (`ACTION_SHOW_PERMISSIONS_RATIONALE` on Android 13, `VIEW_PERMISSION_USAGE` on Android 14+).
 */
class HealthRationaleActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        setContent {
            val brand = Brand.current
            Column(
                Modifier
                    .fillMaxSize()
                    .background(brand.page)
                    .windowInsetsPadding(WindowInsets.safeDrawing)
                    .padding(24.dp),
                verticalArrangement = Arrangement.spacedBy(16.dp),
            ) {
                BasicText("Sleep and workouts in Life", style = title(brand.ink))
                BasicText(
                    "Life asks to read your sleep stages, workouts, and active calories burned from Health Connect. It never writes to Health Connect.",
                    style = body(brand.ink),
                )
                BasicText(
                    "Those readings go only to your paired computer, where the AI provider you chose uses them to understand your days. Life does not cache raw health readings on this phone and excludes them from backups.",
                    style = body(brand.muted),
                )
                BasicText(
                    "You can turn this off or revoke access anytime in Settings > Phone > Permissions or inside Health Connect.",
                    style = small(brand.muted),
                )
                Spacer(Modifier.height(8.dp))
                Pill("Close", primary = true, Modifier.fillMaxWidth()) { finish() }
            }
        }
    }
}
