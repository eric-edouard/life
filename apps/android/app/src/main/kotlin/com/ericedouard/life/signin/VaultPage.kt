package com.ericedouard.life.signin

import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.withTransform
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.ericedouard.life.App
import com.ericedouard.life.R
import com.ericedouard.life.settings.AskForChange
import com.ericedouard.life.settings.PhonePage
import com.ericedouard.life.settings.PlainRow
import com.ericedouard.life.settings.Said
import com.ericedouard.life.settings.SettingsArea
import com.ericedouard.life.settings.SettingsAsk
import com.ericedouard.life.settings.SettingsColumn
import com.ericedouard.life.settings.SettingsHeading
import com.ericedouard.life.settings.SettingsOpening
import com.ericedouard.life.settings.SettingsPath
import com.ericedouard.life.settings.VaultSection
import com.ericedouard.life.settings.WhileInFront
import com.ericedouard.life.settings.hisClock
import com.ericedouard.life.settings.inset
import com.ericedouard.life.shell.PageFrame
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.MIN_TOUCH_TARGET_DP
import com.ericedouard.life.ui.Motion
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.isLargeText
import com.ericedouard.life.ui.isReducedMotion
import com.ericedouard.life.ui.small
import java.time.Instant
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch

/** Dispatches each pushed Vault subpage (`VaultPart` on Apple), owning `App`/`PageFrame` wiring so leaf pages stay decoupled. */
@Composable
internal fun VaultPartContent(
    app: App,
    part: VaultSection,
    isAtComputerOnly: Boolean,
    openUnlock: () -> Unit,
    forgetComputerPassword: (expectedLink: String) -> Boolean,
) = when (part) {
    VaultSection.Logins -> {
        val pairingStatus by app.store.pairing.status.collectAsStateWithLifecycle()
        val pairingId = remember(pairingStatus) { app.store.pairing.load()?.pairingId }
        PageFrame(app, "Logins", field = { AskForChange(app, SettingsAsk.of(SettingsArea.Security)) }) { padding ->
            key(pairingId) {
                VaultLoginsBody(
                    saved = app.store.savedLogins,
                    summary = app.store.vaultSummary,
                    checkOwner = { reason -> app.store.ownerPrompt.check(reason) },
                    padding = padding,
                )
            }
        }
    }
    VaultSection.Cards -> PageFrame(app, "Payment cards", field = { AskForChange(app, SettingsAsk.of(SettingsArea.Security)) }) { padding ->
        VaultCardsBody(
            saved = app.store.savedLogins,
            summary = app.store.vaultSummary,
            padding = padding,
        )
    }
    VaultSection.ComputerPassword -> PageFrame(app, "Computer password", field = { AskForChange(app, SettingsAsk.of(SettingsArea.Security)) }) { padding ->
        VaultComputerPasswordBody(
            summary = app.store.vaultSummary,
            pairedLink = app.store.pairedMacLink(),
            isAtComputerOnly = isAtComputerOnly,
            refreshSettings = { app.store.settingsModel.refresh() },
            openConnection = { app.openSettings(SettingsOpening(listOf(SettingsPath.Phone(PhonePage.Connection)))) },
            openUnlock = openUnlock,
            forgetPassword = forgetComputerPassword,
            padding = padding,
        )
    }
    VaultSection.Sites -> PageFrame(app, "Signed-in sites", field = { AskForChange(app, SettingsAsk.of(SettingsArea.Security)) }) { padding ->
        VaultSignedInSitesBody(
            summary = app.store.vaultSummary,
            api = app.store::api,
            padding = padding,
        )
    }
    VaultSection.OnePassword -> {
        val isOutOfReach by app.store.answers.isOutOfReach.collectAsStateWithLifecycle()
        PageFrame(app, "1Password", field = { AskForChange(app, SettingsAsk.of(SettingsArea.Security)) }) { padding ->
            VaultOnePasswordBody(
                summary = app.store.vaultSummary,
                api = app.store::api,
                isOutOfReach = isOutOfReach,
                openSites = { app.openSettings(SettingsOpening(listOf(SettingsPath.VaultPart(VaultSection.Sites)))) },
                padding = padding,
            )
        }
    }
    VaultSection.Sync -> VaultSyncPage(app)
}

/** Your Vault hub (§5.1): calm place-based index fed entirely by [VaultSummary]. */
@Composable
internal fun VaultPage(app: App) {
    val summary = app.store.vaultSummary
    val state by summary.state.collectAsStateWithLifecycle()
    val clock = hisClock()

    WhileInFront {
        coroutineScope {
            launch { summary.refreshLocal() }
            launch { summary.refreshComputer() }
        }
    }

    val openPart = { part: VaultSection ->
        app.openSettings(SettingsOpening(listOf(SettingsPath.VaultPart(part))))
    }

    val loginsDetail = vaultLoginsHubLine(state)
    val cardsDetail = vaultCardsHubLine(state)
    val passwordDetail = vaultPasswordHubLine(state)
    val computerState = vaultComputerHubLines(state, clock::time)
    val syncDetail = vaultSyncHubLine(state.compared, clock::time)

    PageFrame(app, "Your Vault", field = { AskForChange(app, SettingsAsk.of(SettingsArea.Security)) }) { padding ->
        SettingsColumn(padding) {
            Said("What Life can use to sign in and pay.", isLarge = true)
            if (!isLargeText) {
                VaultDevicePicture(progress = 0f, isSame = false)
            }

            SettingsHeading("On this phone")
            VaultHubRow(
                title = "Logins",
                detail = loginsDetail.text,
                isFlagged = loginsDetail.isFlagged,
                leading = { VaultIconTile(R.drawable.ic_key) },
                tag = "vault.part.logins",
            ) { openPart(VaultSection.Logins) }
            VaultHubRow(
                title = "Payment cards",
                detail = cardsDetail.text,
                isFlagged = cardsDetail.isFlagged,
                leading = { VaultIconTile(R.drawable.ic_card) },
                tag = "vault.part.cards",
            ) { openPart(VaultSection.Cards) }
            VaultHubRow(
                title = "Computer password",
                detail = passwordDetail.text,
                isFlagged = passwordDetail.isFlagged,
                leading = { VaultIconTile(R.drawable.ic_computer) },
                tag = "vault.part.computerPassword",
            ) { openPart(VaultSection.ComputerPassword) }

            SettingsHeading("On your computer")
            VaultHubRow(
                title = "Signed-in sites",
                detail = computerState.sites.text,
                isFlagged = computerState.sites.isFlagged,
                isMuted = computerState.isMuted,
                leading = { VaultIconTile(R.drawable.ic_globe) },
                tag = "vault.part.sites",
            ) { openPart(VaultSection.Sites) }
            VaultHubRow(
                title = "1Password",
                detail = computerState.onePassword.text,
                isFlagged = computerState.onePassword.isFlagged,
                isMuted = computerState.isMuted,
                leading = { VaultOnePasswordTile() },
                tag = "vault.part.onePassword",
            ) { openPart(VaultSection.OnePassword) }
            computerState.lastKnownLine?.let { Said(it) }

            SettingsHeading("Copies")
            VaultHubRow(
                title = "Sync",
                detail = syncDetail.text,
                isFlagged = syncDetail.isFlagged,
                leading = { VaultIconTile(R.drawable.ic_sync) },
                tag = "vault.part.sync",
            ) { openPart(VaultSection.Sync) }

            SettingsHeading("From your messages")
            VaultHubRow(
                title = "Codes and passwords",
                detail = "Kept apart, with its own key",
                isFlagged = false,
                leading = { VaultIconTile(R.drawable.ic_chat) },
                tag = "vault.part.codes",
            ) { app.openSettings(SettingsOpening(listOf(SettingsPath.Codes))) }
        }
    }
}

internal data class VaultRowLine(val text: String, val isFlagged: Boolean = false)

internal data class VaultComputerHubLines(
    val sites: VaultRowLine,
    val onePassword: VaultRowLine,
    val isMuted: Boolean,
    val lastKnownLine: String?,
)

internal fun vaultLoginsHubLine(state: VaultSummary.State): VaultRowLine = when {
    !state.hasScreenLock -> VaultRowLine("Needs a screen lock on this phone", isFlagged = true)
    state.loginsWereLost -> VaultRowLine("Gone with the screen lock. Add them again", isFlagged = true)
    state.logins is VaultSummary.Read.Unread -> VaultRowLine("")
    state.logins is VaultSummary.Read.Failed && state.logins.last == null ->
        VaultRowLine("Couldn’t read them. Tap to try again", isFlagged = true)
    else -> {
        val count = state.logins.lastValue ?: 0
        VaultRowLine(if (count == 0) "None yet. Bring or add them" else "$count saved")
    }
}

internal fun vaultCardsHubLine(state: VaultSummary.State): VaultRowLine = when {
    !state.hasScreenLock -> VaultRowLine("Needs a screen lock on this phone", isFlagged = true)
    state.cards is VaultSummary.Read.Unread -> VaultRowLine("")
    state.cards is VaultSummary.Read.Failed && state.cards.last == null ->
        VaultRowLine("Couldn’t read them. Tap to try again", isFlagged = true)
    else -> {
        val cards = state.cards.lastValue ?: VaultSummary.Cards(0, 0)
        val text = when {
            cards.count == 0 -> "None yet"
            cards.expired > 0 -> "${cards.count} saved, ${cards.expired} expired"
            else -> "${cards.count} saved"
        }
        VaultRowLine(text, isFlagged = false)
    }
}

internal fun vaultPasswordHubLine(state: VaultSummary.State): VaultRowLine = when (val pw = state.isComputerPasswordSaved) {
    VaultSummary.Read.Unread -> VaultRowLine("")
    is VaultSummary.Read.Failed -> if (pw.last == null) {
        VaultRowLine("Couldn’t check. Tap to try again", isFlagged = true)
    } else {
        VaultRowLine(if (pw.last) "Saved, for Unlock and Run once" else "Not saved")
    }
    is VaultSummary.Read.Known -> VaultRowLine(if (pw.value) "Saved, for Unlock and Run once" else "Not saved")
}

internal fun vaultComputerHubLines(
    state: VaultSummary.State,
    formatTime: (Instant) -> String,
): VaultComputerHubLines {
    val sessions = state.retainedSessions
    val onePassword = state.onePassword
    val bothFailed = sessions is VaultSummary.Read.Failed && onePassword is VaultSummary.Read.Failed
    val anyKnownBefore = sessions.lastValue != null || onePassword.lastValue != null
    val lastAt = listOfNotNull(sessions.lastAt, onePassword.lastAt).maxOrNull()

    fun sessionsText(list: List<RetainedSession>): VaultRowLine = when (list.size) {
        0 -> VaultRowLine("None")
        1 -> VaultRowLine("1 site")
        else -> VaultRowLine("${list.size} sites")
    }

    fun onePasswordText(op: OnePassword): VaultRowLine = when {
        !op.connected -> VaultRowLine("Not connected")
        !op.opFound || !op.opSupported -> VaultRowLine("Connected, but needs attention", isFlagged = true)
        !op.vaultName.isNullOrBlank() -> VaultRowLine("Connected to ${op.vaultName}")
        else -> VaultRowLine("Connected")
    }

    if (bothFailed) {
        val sitesLine = sessions.lastValue?.let(::sessionsText) ?: VaultRowLine("Your computer isn’t answering")
        val opLine = onePassword.lastValue?.let { op ->
            onePasswordText(op).copy(isFlagged = false)
        } ?: VaultRowLine("Your computer isn’t answering")
        val notice = if (anyKnownBefore && lastAt != null) {
            "Your computer isn’t answering. This is from ${formatTime(lastAt)}."
        } else null
        return VaultComputerHubLines(sitesLine, opLine, isMuted = anyKnownBefore, lastKnownLine = notice)
    }

    val sitesLine = when (sessions) {
        VaultSummary.Read.Unread -> VaultRowLine("")
        is VaultSummary.Read.Known -> sessionsText(sessions.value)
        is VaultSummary.Read.Failed -> sessions.last?.let(::sessionsText)
            ?: VaultRowLine("Couldn’t check. Tap to try again", isFlagged = true)
    }
    val opLine = when (onePassword) {
        VaultSummary.Read.Unread -> VaultRowLine("")
        is VaultSummary.Read.Known -> onePasswordText(onePassword.value)
        is VaultSummary.Read.Failed -> onePassword.last?.let(::onePasswordText)
            ?: VaultRowLine("Couldn’t check. Tap to try again", isFlagged = true)
    }
    return VaultComputerHubLines(sitesLine, opLine, isMuted = false, lastKnownLine = null)
}

internal fun vaultSyncHubLine(
    compared: VaultSummary.Compared?,
    formatTime: (Instant) -> String,
): VaultRowLine {
    if (compared == null) return VaultRowLine("Copy to your other devices")
    if (compared.toDecide > 0) {
        val words = if (compared.toDecide == 1) "1 needs your decision" else "${compared.toDecide} need your decision"
        return VaultRowLine(words, isFlagged = true)
    }
    val at = formatTime(compared.at)
    return if (compared.toCopy > 0) {
        VaultRowLine("${compared.toCopy} to copy, checked at $at")
    } else {
        VaultRowLine("All the same, checked at $at")
    }
}

/** 32 dp rounded-9 dp icon tile matching `Metrics.Settings.rowTile`. */
@Composable
internal fun VaultIconTile(iconRes: Int, tint: Color = Brand.current.ink) {
    Box(
        Modifier.size(32.dp).clip(RoundedCornerShape(9.dp)).background(Brand.current.tint),
        contentAlignment = Alignment.Center,
    ) {
        Icon(painterResource(iconRes), contentDescription = null, modifier = Modifier.size(18.dp), tint = tint)
    }
}

/** 32 dp rounded-9 dp site initial tile (no favicon fetches). */
@Composable
internal fun VaultLetterTile(site: String) {
    val brand = Brand.current
    val initial = site.firstOrNull()?.uppercaseChar()?.toString() ?: "?"
    Box(
        Modifier.size(32.dp).clip(RoundedCornerShape(9.dp)).background(brand.tint).clearAndSetSemantics {},
        contentAlignment = Alignment.Center,
    ) {
        BasicText(
            initial,
            style = body(brand.ink).copy(fontWeight = FontWeight.SemiBold, fontSize = 15.sp, lineHeight = 18.sp),
        )
    }
}

/** 32 dp 1Password brand tile. */
@Composable
internal fun VaultOnePasswordTile() {
    val tint = Color(if (isSystemInDarkTheme()) 0xFF5B91FF else 0xFF145FE4)
    Box(
        Modifier.size(32.dp).clip(RoundedCornerShape(9.dp)).background(Brand.current.tint),
        contentAlignment = Alignment.Center,
    ) {
        Icon(painterResource(R.drawable.ic_1password), contentDescription = null, modifier = Modifier.size(20.dp), tint = tint)
    }
}

/** Hub row with reserved detail height and smooth fade-in on arrival (zero layout shift). */
@Composable
internal fun VaultHubRow(
    title: String,
    detail: String,
    isFlagged: Boolean = false,
    isMuted: Boolean = false,
    leading: @Composable () -> Unit,
    tag: String? = null,
    onClick: () -> Unit,
) {
    val brand = Brand.current
    val detailAlpha by animateFloatAsState(
        targetValue = if (detail.isEmpty()) 0f else 1f,
        animationSpec = Motion.finiteSpec(Motion.Standard, isReducedMotion),
        label = "vaultRowDetailAlpha",
    )
    val baseColor = when {
        isFlagged -> brand.flag
        else -> brand.muted
    }
    PlainRow(
        title = title,
        detail = detail.ifEmpty { " " },
        modifier = Modifier
            .then(if (tag != null) Modifier.testTag(tag) else Modifier)
            .alpha(if (isMuted) 0.72f else 1f)
            .clickable(role = Role.Button, onClick = onClick),
        isFlagged = isFlagged,
        leading = leading,
        detailColor = baseColor.copy(alpha = detailAlpha),
        trailing = {
            Icon(
                painterResource(R.drawable.ic_chevron_right),
                contentDescription = null,
                modifier = Modifier.size(16.dp),
                tint = brand.muted.copy(alpha = 0.55f),
            )
        },
    )
}

/** Side-by-side equal-width pills that stack full-width at large text (§4 Large text). */
@Composable
internal fun VaultActionPair(
    firstLabel: String,
    firstPrimary: Boolean,
    firstEnabled: Boolean = true,
    firstTag: String? = null,
    onFirst: () -> Unit,
    secondLabel: String,
    secondPrimary: Boolean,
    secondEnabled: Boolean = true,
    secondTag: String? = null,
    onSecond: () -> Unit,
    modifier: Modifier = Modifier,
) {
    if (isLargeText) {
        Column(modifier.fillMaxWidth().inset.padding(vertical = 4.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Pill(
                firstLabel,
                primary = firstPrimary,
                modifier = Modifier.fillMaxWidth().then(if (firstTag != null) Modifier.testTag(firstTag) else Modifier),
                enabled = firstEnabled,
                onClick = onFirst,
            )
            Pill(
                secondLabel,
                primary = secondPrimary,
                modifier = Modifier.fillMaxWidth().then(if (secondTag != null) Modifier.testTag(secondTag) else Modifier),
                enabled = secondEnabled,
                onClick = onSecond,
            )
        }
    } else {
        Row(modifier.fillMaxWidth().inset.padding(vertical = 4.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Pill(
                firstLabel,
                primary = firstPrimary,
                modifier = Modifier.weight(1f).then(if (firstTag != null) Modifier.testTag(firstTag) else Modifier),
                enabled = firstEnabled,
                onClick = onFirst,
            )
            Pill(
                secondLabel,
                primary = secondPrimary,
                modifier = Modifier.weight(1f).then(if (secondTag != null) Modifier.testTag(secondTag) else Modifier),
                enabled = secondEnabled,
                onClick = onSecond,
            )
        }
    }
}

/** Reserved two-line status slot under primary buttons so errors never shift buttons (§4 Errors). */
@Composable
internal fun VaultStatusLine(
    text: String?,
    isProblem: Boolean = false,
    isOk: Boolean = false,
    modifier: Modifier = Modifier,
) {
    val brand = Brand.current
    val alpha by animateFloatAsState(
        targetValue = if (text.isNullOrEmpty()) 0f else 1f,
        animationSpec = Motion.finiteSpec(Motion.Standard, isReducedMotion),
        label = "vaultStatusAlpha",
    )
    val color = when {
        isProblem -> brand.flag
        isOk -> brand.ok
        else -> brand.muted
    }
    Box(
        modifier
            .fillMaxWidth()
            .inset
            .heightIn(min = 44.dp)
            .padding(top = 6.dp, bottom = 4.dp)
            .semantics { liveRegion = LiveRegionMode.Polite },
        contentAlignment = Alignment.TopStart,
    ) {
        BasicText(
            text = text.orEmpty(),
            modifier = Modifier.alpha(alpha),
            style = small(color),
        )
    }
}

/** Calm phone-to-computer graphic shared by Your Vault hub (still) and Sync (animated line, §5.1 & §5.7). */
@Composable
internal fun VaultDevicePicture(
    progress: Float,
    isSame: Boolean,
    modifier: Modifier = Modifier,
) {
    val brand = Brand.current
    val isDark = isSystemInDarkTheme()
    val animatedProgress by animateFloatAsState(
        targetValue = progress.coerceIn(0f, 1f),
        animationSpec = Motion.finiteSpec(Motion.Standard, isReducedMotion),
        label = "vaultDeviceLineProgress",
    )
    val frame = brand.muted.copy(alpha = 0.55f)
    val bodyFill = Color(if (isDark) 0xFF17191D else 0xFFDCDEE1)
    val plateFill = brand.tint
    val lineColor = if (isSame) brand.ok else brand.ink

    Canvas(
        modifier
            .fillMaxWidth()
            .padding(vertical = 8.dp)
            .height(112.dp)
            .clearAndSetSemantics {},
    ) {
        val scale = minOf(size.height / 112f, size.width / 300f)
        val dx = (size.width - 300f * scale) / 2f
        val dy = (size.height - 112f * scale) / 2f
        withTransform({
            translate(dx, dy)
            scale(scale, scale, Offset.Zero)
        }) {
            // Left phone body + 3 plates
            drawRoundRect(bodyFill, Offset(22f, 2f), Size(68f, 108f), CornerRadius(15f))
            drawRoundRect(frame, Offset(22f, 2f), Size(68f, 108f), CornerRadius(15f), style = Stroke(width = 4f))
            for (py in listOf(24f, 52f, 80f)) {
                drawRoundRect(plateFill, Offset(32f, py), Size(48f, 20f), CornerRadius(6f))
                drawRoundRect(brand.ink.copy(alpha = 0.65f), Offset(40f, py + 8f), Size(26f, 4f), CornerRadius(2f))
            }

            // Connector track & animated fill
            drawLine(frame, Offset(116f, 56f), Offset(164f, 56f), strokeWidth = 5f, cap = StrokeCap.Round)
            if (animatedProgress > 0.01f) {
                val endX = 116f + (164f - 116f) * animatedProgress
                drawLine(lineColor, Offset(116f, 56f), Offset(endX, 56f), strokeWidth = 5f, cap = StrokeCap.Round)
            }

            // Right computer body + 2 plates + base
            drawRoundRect(bodyFill, Offset(184f, 22f), Size(106f, 68f), CornerRadius(8f))
            drawRoundRect(frame, Offset(184f, 22f), Size(106f, 68f), CornerRadius(8f), style = Stroke(width = 4f))
            drawRoundRect(plateFill, Offset(198f, 32f), Size(78f, 22f), CornerRadius(7f))
            drawRoundRect(brand.ink.copy(alpha = 0.65f), Offset(208f, 41f), Size(48f, 4f), CornerRadius(2f))
            drawRoundRect(plateFill, Offset(198f, 60f), Size(62f, 22f), CornerRadius(7f))
            drawRoundRect(brand.ink.copy(alpha = 0.65f), Offset(208f, 69f), Size(36f, 4f), CornerRadius(2f))
            drawRoundRect(frame, Offset(174f, 94f), Size(126f, 7f), CornerRadius(3.5f))
        }
    }
}

/** Trailing quiet pill button sized for minimum 48 dp touch target (never stretches across the whole row). */
@Composable
internal fun VaultRowPill(
    label: String,
    contentDescription: String,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    isBusy: Boolean = false,
    onClick: () -> Unit,
) {
    val brand = Brand.current
    Box(
        modifier
            .heightIn(min = MIN_TOUCH_TARGET_DP.dp)
            .clip(RoundedCornerShape(50))
            .background(brand.tint)
            .alpha(if (enabled || isBusy) 1f else 0.45f)
            .clickable(enabled = enabled && !isBusy, role = Role.Button, onClickLabel = contentDescription, onClick = onClick)
            .padding(horizontal = 15.dp, vertical = 10.dp),
        contentAlignment = Alignment.Center,
    ) {
        BasicText(
            if (isBusy) "$label…" else label,
            style = small(brand.ink).copy(fontWeight = FontWeight.SemiBold),
        )
    }
}
