package com.ericedouard.life.connection

import android.text.format.DateFormat
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.ericedouard.life.App
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.connector.MintedPairingCode
import com.ericedouard.life.connector.mintPairingCode
import com.ericedouard.life.settings.PlainRow
import com.ericedouard.life.settings.Said
import com.ericedouard.life.settings.inset
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.CopyButton
import com.ericedouard.life.ui.Pill
import java.time.Instant
import java.util.Date
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** A one-use code that approves another app (Claude, ChatGPT): asked for by his tap, shown while it lasts. */
@Composable
fun PairingCodeRows(app: App) {
    val scope = rememberCoroutineScope()
    var minted by remember { mutableStateOf<MintedPairingCode?>(null) }
    var isMinting by remember { mutableStateOf(false) }
    var failure by remember { mutableStateOf<String?>(null) }
    minted?.let { CodeRow(it) }
    failure?.let { Said(it, isProblem = true) }
    Pill(
        if (isMinting) "Getting a code…" else if (minted == null) "Get a pairing code" else "Get a new code",
        primary = false, Modifier.inset.padding(vertical = 4.dp),
    ) {
        val api = app.store.api()
        if (isMinting || api == null) return@Pill
        isMinting = true
        failure = null
        scope.launch {
            try {
                minted = api.mintPairingCode()
            } catch (e: LifeError) {
                failure = e.reason
                // The computer may have made a new one: this one may no longer work.
                if (e.isLost) minted = null
            } finally {
                isMinting = false
            }
        }
    }
}

@Composable
private fun CodeRow(minted: MintedPairingCode) {
    var now by remember(minted) { mutableStateOf(Instant.now()) }
    val left = minted.left(now)
    LaunchedEffect(minted) {
        while (minted.left(now) != null) {
            delay(1_000)
            now = Instant.now()
        }
    }
    val brand = Brand.current
    // Read letter by letter: it is typed, not said as a word.
    BasicText(
        minted.code, Modifier.inset.padding(top = 8.dp).semantics { contentDescription = minted.code.toList().joinToString(" ") },
        style = TextStyle(
            fontFamily = Brand.mono, fontWeight = FontWeight.SemiBold, fontSize = 32.sp, letterSpacing = 4.sp,
            color = if (left == null) brand.muted else brand.ink,
        ),
    )
    val until = DateFormat.getTimeFormat(LocalContext.current).format(Date.from(minted.expiresAt))
    PlainRow(
        if (left == null) "Code expired" else "Expires at $until", left?.let { "$it left" },
        trailing = if (left == null) null else { { CopyButton(minted.code, isSecret = true) } },
    )
}
