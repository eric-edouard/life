package com.ericedouard.life.signin

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.SecureTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.platform.LocalAutofillManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.ericedouard.life.answers.AdminCommand
import com.ericedouard.life.answers.RequestForOwner
import com.ericedouard.life.answers.RequestForOwner.Option
import com.ericedouard.life.settings.fieldColors
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.small

/**
 * An admin command card's approval (`AdminForm.swift` + `AskActionsSection.swift`, C5).
 * Only an explicit owner tap starts an approval — never a view appearing or recomposing.
 */
@Composable
fun AdminPart(
    card: RequestForOwner,
    option: Option,
    command: AdminCommand,
    held: AdminRuns.Flow?,
    adminRuns: AdminRuns,
    isOutOfReach: Boolean,
    isPick: Boolean,
    refresh: () -> Unit,
) {
    // A card that changed under an open form closes it so the owner reviews the new version first.
    val flow = held?.takeIf { it.isBusy || it.accepted || it.cardVersion == card.cardVersion }
    if (flow != null) {
        AdminForm(card, command, flow, adminRuns, isOutOfReach, refresh)
    } else if (!isOutOfReach) {
        Pill(option.label, primary = isPick, Modifier.fillMaxWidth()) {
            // Explicit tap: with a kept password, prompt biometrics immediately; else open the password field.
            if (adminRuns.isPasswordKept()) {
                adminRuns.run(card, typed = null, computer = command.computer, onSettled = refresh)
            } else {
                adminRuns.open(card)
            }
        }
    }
}

/**
 * Password + "Run once" approval form (Vault plan section 4).
 * Empties the password on send, on dispose and when leaving the foreground; never stored in saved state.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun AdminForm(
    card: RequestForOwner,
    command: AdminCommand,
    flow: AdminRuns.Flow,
    adminRuns: AdminRuns,
    isOutOfReach: Boolean,
    refresh: () -> Unit,
) {
    val brand = Brand.current
    val context = LocalContext.current
    val autofill = LocalAutofillManager.current
    val lifecycleOwner = LocalLifecycleOwner.current

    var password by remember(card.ref, card.cardVersion) { mutableStateOf(TextFieldState()) }
    var isKept by remember(card.ref, flow.isBusy) { mutableStateOf(adminRuns.isPasswordKept()) }
    var biometry by remember(context, flow.isBusy) { mutableStateOf(PhoneBiometry.current(context)) }

    OutOfRecents()
    OutOfPasswordManager(listOf(password))

    // Empty typed password when leaving the screen or backgrounding; refresh kept/biometry metadata on resume.
    DisposableEffect(card.ref, lifecycleOwner) {
        val observer = LifecycleEventObserver { _, event ->
            when (event) {
                Lifecycle.Event.ON_STOP -> password = TextFieldState()
                Lifecycle.Event.ON_RESUME -> {
                    isKept = adminRuns.isPasswordKept()
                    biometry = PhoneBiometry.current(context)
                }
                else -> {}
            }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose {
            lifecycleOwner.lifecycle.removeObserver(observer)
            password = TextFieldState()
            adminRuns.left(card.ref)
        }
    }

    val canRun = !flow.isBusy && !flow.accepted && !isOutOfReach && (isKept || password.text.isNotEmpty())

    fun submit() {
        if (!canRun) return
        val typed = if (isKept) null else password.text.toString()
        autofill?.cancel()
        password = TextFieldState()
        adminRuns.run(card, typed = typed, computer = command.computer, onSettled = refresh)
    }

    Column(Modifier.fillMaxWidth(), Arrangement.spacedBy(10.dp)) {
        val spoken = Modifier.semantics { liveRegion = LiveRegionMode.Polite }
        if (flow.accepted) {
            BasicText("Running on ${command.computer}", spoken, style = body(brand.ink))
            return@Column
        }
        if (flow.isBusy) {
            Row(Modifier.fillMaxWidth(), Arrangement.spacedBy(8.dp), Alignment.CenterVertically) {
                CircularProgressIndicator(Modifier.size(16.dp), strokeWidth = 2.dp, color = brand.muted)
                BasicText("Confirming…", spoken, style = small(brand.muted))
            }
        } else {
            if (!isKept) {
                ComputerPasswordField(password, ::submit)
            }
            Pill(
                text = "Run once",
                primary = true,
                modifier = Modifier.fillMaxWidth().alpha(if (canRun) 1f else 0.4f),
                onClick = ::submit,
            )
        }
        flow.said?.let { BasicText(it, spoken, style = small(brand.flag)) }
        BasicText(biometry.adminNote(command.computer, isKept), style = small(brand.muted))
    }
}


@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun ComputerPasswordField(password: TextFieldState, submit: () -> Unit) {
    SecureTextField(
        state = password,
        modifier = Modifier.fillMaxWidth(),
        label = { Text("Computer password") },
        keyboardOptions = KeyboardOptions(
            autoCorrectEnabled = false,
            keyboardType = KeyboardType.Password,
            imeAction = ImeAction.Go,
        ),
        onKeyboardAction = { submit() },
        shape = RoundedCornerShape(Brand.panel),
        colors = fieldColors(),
    )
}
