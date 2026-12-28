package com.ericedouard.life.unlock

import androidx.activity.compose.LocalActivity
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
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
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalAutofillManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.ericedouard.life.App
import com.ericedouard.life.settings.AreYouSure
import com.ericedouard.life.settings.OnComputer
import com.ericedouard.life.settings.PhonePage
import com.ericedouard.life.settings.Said
import com.ericedouard.life.settings.SettingSave
import com.ericedouard.life.settings.SettingsColumn
import com.ericedouard.life.settings.SettingsMap
import com.ericedouard.life.settings.SettingsOpening
import com.ericedouard.life.settings.SettingsPath
import com.ericedouard.life.settings.SettingsPlace
import com.ericedouard.life.settings.WhileInFront
import com.ericedouard.life.settings.fieldColors
import com.ericedouard.life.settings.inset
import com.ericedouard.life.settings.isOn
import com.ericedouard.life.settings.openSettings
import com.ericedouard.life.settings.phone.ComputerState
import com.ericedouard.life.settings.phone.LaptopPicture
import com.ericedouard.life.settings.phone.computerState
import com.ericedouard.life.settings.phone.isLifeReached
import com.ericedouard.life.shell.PageFrame
import com.ericedouard.life.signin.OutOfPasswordManager
import com.ericedouard.life.signin.OutOfRecents
import com.ericedouard.life.signin.PhoneBiometry
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.SecureWindow
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.heading
import com.ericedouard.life.ui.small
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonPrimitive

/**
 * Unlock setup, password change, manage, and allow-typing page (`UnlockSheet.swift`).
 * Protects password entry with `FLAG_SECURE`, `OutOfRecents`, and `OutOfPasswordManager`, and wipes typed text on
 * submit, backgrounding (`ON_STOP`), and dispose.
 */
data object UnlockPage : SettingsPlace {
    @OptIn(ExperimentalMaterial3Api::class)
    @Composable
    override fun Content(app: App) {
        val store = app.store
        val unlock = store.unlockStore
        val model = store.settingsModel
        val context = LocalContext.current
        val scope = rememberCoroutineScope()
        val isOutOfReach = app.isLifeReached == false
        val biometry = remember(context, unlock.phase) { PhoneBiometry.current(context) }

        WhileInFront { model.refresh() }

        var isChanging by remember { mutableStateOf(false) }
        var isConfirmingOff by remember { mutableStateOf(false) }
        var isSaving by remember { mutableStateOf(false) }
        var error by remember { mutableStateOf<String?>(null) }

        val state = unlock.state(model.view)
        val isSwitchOn = model.view?.setting(SettingsMap.UNLOCK_FROM_PHONE)?.value?.isOn == true

        PageFrame(app, "Unlock from phone") { padding ->
            SettingsColumn(padding) {
                when {
                    unlock.gate == UnlockStore.Gate.AllowTyping -> {
                        LaptopPicture(app.computerState)
                        UnlockTitle("Let Life type on your computer")
                        Said("Allow Life in Accessibility on your computer.", isLarge = true)
                        OnComputer(app, "permission:accessibility", "Open on your computer", isPrimary = true)
                        Pill("Done", primary = false, Modifier.inset.padding(vertical = 4.dp)) {
                            unlock.clearGate()
                            app.pages.back()
                        }
                    }

                    state == UnlockState.AtComputerOnly -> {
                        LaptopPicture(ComputerState(ComputerState.Power.Awake, isLocked = true))
                        UnlockTitle("Unlock it at the computer")
                        Said("A Windows computer can’t be unlocked from a phone.", isLarge = true)
                        Pill("Done", primary = false, Modifier.inset.padding(vertical = 4.dp)) { app.pages.back() }
                    }

                    state == UnlockState.NoBiometry -> {
                        LaptopPicture(ComputerState(ComputerState.Power.Awake, isLocked = true))
                        UnlockTitle(UnlockTrouble.NoBiometry.title(biometry))
                        Said(biometry.help, isLarge = true)
                        if (isSwitchOn) {
                            Pill("Turn off", primary = false, Modifier.inset.padding(vertical = 4.dp)) {
                                isConfirmingOff = true
                            }
                        }
                        Pill("Done", primary = true, Modifier.inset.padding(vertical = 4.dp)) { app.pages.back() }
                    }

                    state == UnlockState.Unknown -> {
                        UnlockTitle("Unlock from phone")
                        Said("Life couldn’t read this from your computer.", isLarge = true)
                        Pill("Done", primary = false, Modifier.inset.padding(vertical = 4.dp)) { app.pages.back() }
                    }

                    state is UnlockState.Ready && !isChanging -> {
                        LaptopPicture(app.computerState)
                        UnlockTitle(if (state.isOpen) "Your computer is unlocked" else "Ready to unlock")
                        Said(
                            if (state.isUntried) "Your password stays on this phone behind ${biometry.name}. Try unlocking once to make sure it’s right."
                            else "Your password stays on this phone behind ${biometry.name}.",
                            isLarge = true,
                        )
                        if (state.canUnlockNow && !isOutOfReach) {
                            Pill(
                                if (unlock.phase.isBusy) unlock.phase.caption ?: "Unlocking…" else "Unlock now",
                                primary = true,
                                Modifier.inset.padding(vertical = 4.dp),
                            ) {
                                if (!unlock.phase.isBusy) app.launchUnlockHost()
                            }
                        }
                        Pill("Change password", primary = false, Modifier.inset.padding(vertical = 4.dp)) {
                            error = null
                            isChanging = true
                        }
                        Pill("Turn off", primary = false, Modifier.inset.padding(vertical = 4.dp)) {
                            isConfirmingOff = true
                        }
                        UnlockMoreInfo()
                    }

                    else -> {
                        UnlockPasswordEntry(
                            isChanging = isChanging,
                            again = (state as? UnlockState.NoPassword)?.again,
                            biometry = biometry,
                            isSaving = isSaving,
                            isOutOfReach = isOutOfReach,
                            error = error,
                            onSave = { typed ->
                                if (isSaving) return@UnlockPasswordEntry
                                isSaving = true
                                error = null
                                scope.launch {
                                    try {
                                        val saved = unlock.save(typed) {
                                            when (val save = model.save(SettingsMap.UNLOCK_FROM_PHONE, JsonPrimitive(true))) {
                                                SettingSave.Saved -> null
                                                SettingSave.Passed -> "Try again."
                                                is SettingSave.Refused -> save.why
                                                is SettingSave.Unknown -> save.why
                                            }
                                        }
                                        when (saved) {
                                            UnlockStore.Save.Kept -> {
                                                isChanging = false
                                                app.pages.back()
                                            }
                                            UnlockStore.Save.Cancelled -> {}
                                            UnlockStore.Save.BiometryLocked -> {
                                                error = "Too many tries. Unlock this phone with your screen lock, then try again."
                                            }
                                            is UnlockStore.Save.Refused -> error = saved.why
                                            UnlockStore.Save.NotKept -> {
                                                error = "This phone couldn’t keep the password behind ${biometry.name}. Try again."
                                            }
                                        }
                                    } finally {
                                        isSaving = false
                                    }
                                }
                            },
                            onCancel = if (isChanging) {
                                {
                                    isChanging = false
                                    error = null
                                }
                            } else null,
                        )
                        if (isSwitchOn && state is UnlockState.NoPassword) {
                            Pill("Turn off", primary = false, Modifier.inset.padding(vertical = 4.dp)) {
                                isConfirmingOff = true
                            }
                        }
                    }
                }
            }
        }

        if (isConfirmingOff) {
            AreYouSure(
                "Turn off Unlock from phone?",
                "This phone will forget your computer password.",
                "Turn off",
                isDestructive = true,
            ) { isYes ->
                isConfirmingOff = false
                if (isYes) {
                    unlock.forget()
                    app.store.scope.launch {
                        model.save(SettingsMap.UNLOCK_FROM_PHONE, JsonPrimitive(false))
                    }
                    app.pages.back()
                }
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun UnlockPasswordEntry(
    isChanging: Boolean,
    again: UnlockMemory.Again?,
    biometry: PhoneBiometry,
    isSaving: Boolean,
    isOutOfReach: Boolean,
    error: String?,
    onSave: (String) -> Unit,
    onCancel: (() -> Unit)?,
) {
    val activity = LocalActivity.current
    val autofill = LocalAutofillManager.current
    val lifecycleOwner = LocalLifecycleOwner.current
    var password by remember { mutableStateOf(TextFieldState()) }

    OutOfRecents()
    OutOfPasswordManager(listOf(password))
    DisposableEffect(activity, lifecycleOwner) {
        val releaseWindow = SecureWindow.hold(activity?.window)
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_STOP) password = TextFieldState()
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose {
            lifecycleOwner.lifecycle.removeObserver(observer)
            password = TextFieldState()
            releaseWindow()
        }
    }

    val title = when {
        isChanging -> "Change computer password"
        again == UnlockMemory.Again.Wrong -> "Type your computer password again"
        again == UnlockMemory.Again.BiometryChanged -> "${biometry.name.replaceFirstChar { it.uppercase() }} changed"
        else -> "Unlock from this phone"
    }
    val lead = when {
        again == UnlockMemory.Again.BiometryChanged -> "This phone forgot your password when ${biometry.name} changed. Type it again to turn Unlock back on."
        else -> "Your computer password stays on this phone behind ${biometry.name}. It leaves only sealed to your computer when you tap Unlock."
    }

    UnlockTitle(title)
    Said(lead, isLarge = true)
    if (!isChanging && again == null) Said("Type your computer’s password here once. If your computer needs permission, choose Unlock from phone in Life’s menu bar.")

    val text = password.text.toString()
    val tooLong = text.isNotEmpty() && !UnlockSeal.fits(text)
    val canSubmit = !isSaving && !isOutOfReach && text.isNotEmpty() && !tooLong

    fun submit() {
        if (!canSubmit) return
        val typed = password.text.toString()
        autofill?.cancel()
        password = TextFieldState()
        onSave(typed)
    }

    SecureTextField(
        state = password,
        modifier = Modifier.fillMaxWidth().inset.padding(vertical = 6.dp),
        label = { Text("Computer password") },
        keyboardOptions = KeyboardOptions(
            autoCorrectEnabled = false,
            keyboardType = KeyboardType.Password,
            imeAction = ImeAction.Done,
        ),
        onKeyboardAction = { submit() },
        shape = RoundedCornerShape(Brand.panel),
        colors = fieldColors(),
    )
    if (tooLong) Said("Passwords can be up to 255 bytes.", isProblem = true)
    if (isOutOfReach) Said("This needs your computer.", isProblem = true)
    error?.let { Said(it, isProblem = true) }

    if (isSaving) {
        Row(
            Modifier.inset.padding(vertical = 8.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            CircularProgressIndicator(Modifier.size(16.dp), strokeWidth = 2.dp, color = Brand.current.muted)
            BasicText("Saving…", style = small(Brand.current.muted))
        }
    } else {
        Pill(
            text = biometry.prompt,
            primary = true,
            modifier = Modifier.inset.padding(vertical = 4.dp).alpha(if (canSubmit) 1f else 0.4f),
            onClick = ::submit,
        )
        onCancel?.let {
            Pill("Cancel", primary = false, Modifier.inset.padding(vertical = 4.dp), onClick = it)
        }
    }
    UnlockMoreInfo()
}

@Composable
private fun UnlockMoreInfo() {
    var isMoreShown by remember { mutableStateOf(false) }
    val brand = Brand.current
    Column(
        Modifier
            .fillMaxWidth()
            .inset
            .heightIn(min = 44.dp)
            .clickable(role = Role.Button) { isMoreShown = !isMoreShown }
            .padding(vertical = 8.dp),
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        BasicText(
            if (isMoreShown) "Hide info" else "More info",
            style = small(brand.muted).copy(fontWeight = FontWeight.SemiBold),
        )
        if (isMoreShown) {
            BasicText(
                "One catch: a harmful program already on your computer could see it too.",
                style = body(brand.muted),
            )
        }
    }
}

@Composable
private fun UnlockTitle(words: String) {
    BasicText(
        words,
        Modifier.inset.padding(top = 8.dp, bottom = 4.dp).semantics { heading() },
        style = heading(Brand.current.ink),
    )
}

/**
 * Unlock button, live phase caption, red left-typed card, and trouble recovery block on `ComputerArea` (`ComputerPage.swift`).
 * Only an explicit owner tap starts an unlock or opens `UnlockPage`.
 */
@Composable
internal fun ComputerUnlockControls(app: App, computer: ComputerState) {
    val unlock = app.store.unlockStore
    val model = app.store.settingsModel
    val context = LocalContext.current
    val biometry = remember(context, unlock.phase) { PhoneBiometry.current(context) }
    val state = unlock.state(model.view)
    val isOutOfReach = app.isLifeReached == false
    val brand = Brand.current

    if (unlock.gate == UnlockStore.Gate.AllowTyping) {
        UnlockTroubleCard(
            title = "Let Life type on your computer",
            detail = "Allow Life in Accessibility on your computer.",
            button = "Set up",
            isUrgent = false,
        ) { app.pages.open(UnlockPage) }
        return
    }

    if (unlock.memory.isLeftTyped) {
        val trouble = UnlockTrouble.LeftTyped
        UnlockTroubleCard(
            title = trouble.title(biometry),
            detail = trouble.detail(biometry),
            button = trouble.button,
            isUrgent = true,
        ) {
            unlock.dismiss()
            app.launchUnlockHost()
        }
        return
    }

    unlock.trouble?.let { trouble ->
        UnlockTroubleCard(
            title = trouble.title(biometry),
            detail = trouble.detail(biometry),
            button = trouble.button,
            isUrgent = false,
        ) {
            unlock.dismiss()
            when (trouble.way) {
                UnlockTrouble.Way.TypeAgain -> app.pages.open(UnlockPage)
                UnlockTrouble.Way.TryAgain -> app.launchUnlockHost()
                UnlockTrouble.Way.Done -> {}
                UnlockTrouble.Way.SeeWhatToCheck -> app.openSettings(SettingsOpening(listOf(SettingsPath.Phone(PhonePage.Connection))))
            }
        }
        return
    }

    if (computer.power != ComputerState.Power.Awake || state == UnlockState.AtComputerOnly || state == UnlockState.Unknown) return

    unlock.phase.caption?.let { caption ->
        BasicText(
            caption,
            Modifier.inset.padding(vertical = 4.dp).semantics { liveRegion = LiveRegionMode.Polite },
            style = small(if (unlock.phase == UnlockStore.Phase.Unlocked) brand.ok else brand.muted),
        )
    }

    val isEnabled = !isOutOfReach && !unlock.phase.isBusy
    Pill(
        text = if (state.canUnlockNow) "Unlock" else state.keyTitle,
        primary = state.canUnlockNow,
        modifier = Modifier.inset.padding(vertical = 4.dp).alpha(if (isEnabled) 1f else 0.45f),
    ) {
        if (!isEnabled) return@Pill
        when (state) {
            is UnlockState.Ready -> if (!state.isOpen) app.launchUnlockHost() else app.pages.open(UnlockPage)
            UnlockState.NoBiometry -> unlock.show(UnlockTrouble.NoBiometry)
            else -> app.pages.open(UnlockPage)
        }
    }
    state.note(biometry)?.let { Said(it) }
}

@Composable
private fun UnlockTroubleCard(
    title: String,
    detail: String,
    button: String,
    isUrgent: Boolean,
    onAction: () -> Unit,
) {
    val brand = Brand.current
    Column(
        Modifier.fillMaxWidth().inset.padding(vertical = 6.dp)
            .clip(RoundedCornerShape(Brand.block))
            .background(if (isUrgent) brand.flag.copy(alpha = 0.12f) else brand.card)
            .padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        BasicText(
            title,
            Modifier.semantics {
                heading()
                liveRegion = LiveRegionMode.Polite
            },
            style = heading(if (isUrgent) brand.flag else brand.ink),
        )
        BasicText(detail, style = body(brand.muted))
        Pill(button, primary = true, onClick = onAction)
    }
}
