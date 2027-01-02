package com.ericedouard.life.signin

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.clickable
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.withTransform
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.ericedouard.life.R
import com.ericedouard.life.settings.AreYouSure
import com.ericedouard.life.settings.PlainRow
import com.ericedouard.life.settings.Said
import com.ericedouard.life.settings.SettingsColumn
import com.ericedouard.life.settings.SettingsHeading
import com.ericedouard.life.settings.WhileInFront
import com.ericedouard.life.settings.inset
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.isLargeText
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch

/** Computer password subpage (§5.4): Unlock + Run once usage, safe delete capturing pairing link before confirm. */
@Composable
internal fun VaultComputerPasswordBody(
    summary: VaultSummary,
    pairedLink: String?,
    isAtComputerOnly: Boolean,
    refreshSettings: suspend () -> Unit,
    openConnection: () -> Unit,
    openUnlock: () -> Unit,
    forgetPassword: (expectedLink: String) -> Boolean,
    padding: PaddingValues,
) {
    OutOfRecents()
    val summaryState by summary.state.collectAsStateWithLifecycle()
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val biometry = remember(context) { PhoneBiometry.current(context) }

    var confirmDeleteLink by remember { mutableStateOf<String?>(null) }
    var deleteFailed by remember { mutableStateOf(false) }

    WhileInFront {
        coroutineScope {
            launch { refreshSettings() }
            launch { summary.refreshLocal() }
        }
    }

    val presence = summaryState.isComputerPasswordSaved
    // Keep showing saved if delete failed even if a subsequent read also failed (§5.4).
    val isSaved = deleteFailed || presence.lastValue == true
    val isCheckFailed = !deleteFailed && presence is VaultSummary.Read.Failed && presence.last == null

    SettingsColumn(padding) {
            Said("The password you type to open your computer.", isLarge = true)
            if (!isLargeText) {
                ComputerPasswordPicture(isSaved = isSaved)
            }

            when {
                pairedLink.isNullOrBlank() -> {
                    Said("Pair a computer first.")
                    Pill("Connection", primary = true, Modifier.fillMaxWidth().inset.padding(vertical = 8.dp), onClick = openConnection)
                }

                isCheckFailed -> {
                    Said("Couldn’t check whether it’s saved.", isProblem = true)
                    Pill("Try again", primary = false, Modifier.inset.padding(vertical = 4.dp)) {
                        scope.launch { summary.refreshLocal() }
                    }
                }

                isSaved -> {
                    Said("Saved on this phone, behind ${biometry.name}.", isEmphasized = true)
                    SettingsHeading("Used for")
                    PlainRow(
                        title = "Unlock from phone",
                        detail = "Opens your computer’s lock screen",
                        modifier = Modifier.clickable(role = Role.Button, onClick = openUnlock),
                        leading = { VaultIconTile(R.drawable.ic_lock) },
                        trailing = {
                            Icon(
                                painterResource(R.drawable.ic_chevron_right),
                                contentDescription = null,
                                modifier = Modifier.size(16.dp),
                                tint = Brand.current.muted.copy(alpha = 0.55f),
                            )
                        },
                    )
                    PlainRow(
                        title = "Run once",
                        detail = "Runs one command as administrator when you approve it",
                        leading = { VaultIconTile(R.drawable.ic_computer) },
                    )
                    Pill(
                        "Delete from this phone",
                        primary = false,
                        Modifier.fillMaxWidth().inset.padding(top = 16.dp, bottom = 4.dp),
                    ) {
                        // Capture link before opening confirmation (§5.4).
                        confirmDeleteLink = pairedLink
                    }
                    VaultStatusLine(
                        text = if (deleteFailed) {
                            "Couldn’t delete the computer password. Try again."
                        } else {
                            "Unlock stays on for your computer. Turn it off in Unlock from phone."
                        },
                        isProblem = deleteFailed,
                    )
                }

                presence is VaultSummary.Read.Unread -> {
                    // Wait quietly for local read without flashing Not saved.
                }

                !biometry.available -> {
                    Said("Needs ${biometry.name} on this phone.", isProblem = true)
                    Said(biometry.help)
                }

                isAtComputerOnly -> {
                    Said("A Windows computer can’t be unlocked from a phone.")
                }

                else -> {
                    Said("Not saved on this phone. Life asks for it when you set up Unlock.")
                    Pill("Set up Unlock", primary = true, Modifier.fillMaxWidth().inset.padding(vertical = 8.dp), onClick = openUnlock)
                }
            }
        }

    confirmDeleteLink?.let { expected ->
        AreYouSure(
            title = "Delete the computer password?",
            message = "You type it again the next time you unlock or run something.",
            action = "Delete",
            isDestructive = true,
        ) { isYes ->
            confirmDeleteLink = null
            if (isYes) {
                val ok = forgetPassword(expected)
                deleteFailed = !ok
                if (ok) scope.launch { summary.refreshLocal() }
            }
        }
    }
}

@Composable
private fun ComputerPasswordPicture(isSaved: Boolean) {
    val brand = Brand.current
    val isDark = isSystemInDarkTheme()
    val bodyFill = Color(if (isDark) 0xFF17191D else 0xFFDCDEE1)
    val frame = brand.muted.copy(alpha = 0.55f)
    Canvas(Modifier.fillMaxWidth().padding(vertical = 8.dp).height(112.dp).clearAndSetSemantics {}) {
        val scale = minOf(size.height / 112f, size.width / 300f)
        val dx = (size.width - 300f * scale) / 2f
        val dy = (size.height - 112f * scale) / 2f
        withTransform({
            translate(dx, dy)
            scale(scale, scale, Offset.Zero)
        }) {
            drawRoundRect(bodyFill, Offset(116f, 2f), Size(68f, 108f), CornerRadius(15f))
            drawRoundRect(frame, Offset(116f, 2f), Size(68f, 108f), CornerRadius(15f), style = Stroke(width = 4f))
            drawCircle(if (isSaved) brand.ink else brand.tint, radius = 18f, center = Offset(150f, 72f))
            val keyColor = if (isSaved) brand.page else brand.muted
            drawCircle(keyColor, radius = 4.5f, center = Offset(144f, 72f), style = Stroke(width = 2.2f))
            drawLine(keyColor, Offset(148.5f, 72f), Offset(160f, 72f), strokeWidth = 2.2f, cap = StrokeCap.Round)
            if (isSaved) {
                drawLine(keyColor, Offset(156f, 72f), Offset(156f, 76f), strokeWidth = 2.2f, cap = StrokeCap.Round)
                drawLine(keyColor, Offset(160f, 72f), Offset(160f, 77f), strokeWidth = 2.2f, cap = StrokeCap.Round)
            }
        }
    }
}
