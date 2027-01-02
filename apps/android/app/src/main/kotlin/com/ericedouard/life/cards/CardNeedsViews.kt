package com.ericedouard.life.cards

import com.ericedouard.life.answers.Appointment

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.provider.CalendarContract
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.ericedouard.life.App
import com.ericedouard.life.R
import com.ericedouard.life.answers.AdminCommand
import com.ericedouard.life.answers.BankApp
import com.ericedouard.life.answers.Call
import com.ericedouard.life.answers.Need
import com.ericedouard.life.answers.NeedRow
import com.ericedouard.life.answers.PayCode
import com.ericedouard.life.answers.RequestForOwner
import com.ericedouard.life.answers.RequestForOwner.ComputerHandoff
import com.ericedouard.life.answers.RequestForOwner.DesktopSurface
import com.ericedouard.life.answers.bankApp
import com.ericedouard.life.answers.httpsHost
import com.ericedouard.life.answers.payCode
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.shell.Page
import com.ericedouard.life.shell.PageFrame
import com.ericedouard.life.shell.ScrollingColumn
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.CopyButton
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.QrCode
import com.ericedouard.life.ui.QuietNote
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.heading
import com.ericedouard.life.ui.qrSquares
import com.ericedouard.life.ui.small
import java.time.ZoneId
import kotlinx.coroutines.launch

/** Display label for each supported bank app (row A131). */
val BankApp.label: String
    get() = when (this) {
        BankApp.KPLUS -> "K PLUS"
        BankApp.REVOLUT -> "Revolut"
    }

/** Strips raw ISO date/time suffixes (`2026-11-19 18:00`) from an event title (`CardBlocks.swift:56`). */
fun String.withoutRawDate(): String =
    replace(Regex(""",?\s*\d{4}-\d{2}-\d{2}(\s+\d{2}:\d{2})?"""), "")

/** Parsed event box content: deduplicated lines + reminder pills (`EventBox.swift`, row A134). */
data class EventContent(val lines: List<String>, val reminders: List<String>)

fun splitEventRows(rows: List<NeedRow>): EventContent {
    val reminders = rows.firstOrNull { it.text.startsWith("Reminders: ") }
        ?.text?.removePrefix("Reminders: ")?.split(", ")?.filter { it.isNotBlank() }.orEmpty()
    val nonReminders = rows.filterNot { it.text.startsWith("Reminders: ") }
    val deduped = nonReminders.mapIndexedNotNull { i, row ->
        // The first line's title alone says a place: its calendar may share the place's name.
        if (nonReminders.subList(0, i).withIndex().any { (j, said) -> (if (j == 0) said.text.substringBefore(" · ") else said.text).contains(row.text) }) null
        else if (i == 0) row.text.withoutRawDate() else row.text
    }
    return EventContent(deduped, reminders)
}

/** Splits an amount display string ("240 EUR") into figure and optional currency (`AmountBox.swift`). */
fun amountParts(text: String): Pair<String, String?> =
    if (' ' in text) text.substringBefore(' ') to text.substringAfter(' ') else text to null

/** Plain-text sentence for one plan step (`PlanSentence.swift`, row A136). Never parsed as Markdown. */
fun planSentence(step: RequestForOwner.PlanStep): String {
    val cleaned = step.text.trim().replace(Regex("""[.\s]+$"""), "")
    val body = cleaned.replaceFirstChar { it.lowercaseChar() }
    val whenClean = step.`when`?.trim()?.replace(Regex("""[.\s]+$"""), "")
    val suffix = whenClean?.takeIf { it.isNotEmpty() }?.let { ", ${it.replaceFirstChar(Char::lowercaseChar)}" }.orEmpty()
    return if (step.by == RequestForOwner.PlanStep.By.OWNER) "Your part: $body$suffix." else "I $body$suffix."
}

/** Status headline + surface-aware caption for a computer handoff (`ComputerHandoffStatusView.swift`, row A138). */
fun handoffStatusCopy(
    state: ComputerHandoff.State,
    desktopSurface: DesktopSurface?,
    detailLine: String?,
): Pair<String, String> = if (state == ComputerHandoff.State.SHOWN) {
    val caption = detailLine?.takeIf { it.isNotBlank() } ?: when (desktopSurface) {
        DesktopSurface.MENU_BAR -> "Look at Life in your menu bar."
        DesktopSurface.TRAY -> "Look at Life in your system tray."
        DesktopSurface.UNKNOWN, null -> "Look at Life on your computer."
    }
    "Shown on your computer" to caption
} else {
    val caption = when (desktopSurface) {
        DesktopSurface.MENU_BAR -> "Sending this to Life in your menu bar."
        DesktopSurface.TRAY -> "Sending this to Life in your system tray."
        DesktopSurface.UNKNOWN, null -> "Sending this to Life on your computer."
    }
    "Waiting for your computer…" to caption
}

/** Whether copying `need`'s fact must mark the Android clipboard sensitive (`ClipDescription.EXTRA_IS_SENSITIVE`). */
internal fun isSensitiveNeed(need: Need): Boolean =
    need.kind == Need.Kind.ACCOUNT || need.kind == Need.Kind.TEXT || need.kind == Need.Kind.QR

/** Describes a clipboard copy button on a need box, keeping codes and QR payloads strictly sensitive. */
internal data class NeedCopyAction(val text: String, val label: String, val isSecret: Boolean)

/** Returns the sensitive copy action for `CodeBox` when `canCopy` is true; null when copying is disallowed. */
internal fun codeCopyAction(code: String, label: String?, canCopy: Boolean): NeedCopyAction? =
    if (canCopy) NeedCopyAction(code, label = "Copy ${label ?: "code"}", isSecret = true) else null

/** Returns the sensitive copy action for a payment QR payload. */
internal fun qrCopyAction(payload: String): NeedCopyAction =
    NeedCopyAction(payload, label = "Copy payment code", isSecret = true)

/** Outcome of toggling an appointment's kept state with pairing isolation. */
internal sealed interface AppointmentChangeResult {
    data class Updated(val appointment: Appointment) : AppointmentChangeResult
    data class Failed(val reason: String) : AppointmentChangeResult
    data object PairingChanged : AppointmentChangeResult
}

/** Runs `setAppointmentKept` + re-read only while the active pairing matches the appointment's `originPairingId`. */
internal suspend fun changeAppointmentKept(
    api: () -> LifeAPI?,
    originPairingId: String?,
    appointmentId: String,
    restore: Boolean,
): AppointmentChangeResult {
    if (originPairingId == null) return AppointmentChangeResult.PairingChanged
    val active = api()?.takeIf { it.pairingId == originPairingId } ?: return AppointmentChangeResult.PairingChanged
    return try {
        active.setAppointmentKept(appointmentId, isOn = restore)
        if (api()?.pairingId != originPairingId) return AppointmentChangeResult.PairingChanged
        val updated = active.readAppointment(appointment = appointmentId)
        if (api()?.pairingId != originPairingId) AppointmentChangeResult.PairingChanged
        else AppointmentChangeResult.Updated(updated)
    } catch (e: LifeError) {
        if (api()?.pairingId != originPairingId) AppointmentChangeResult.PairingChanged
        else AppointmentChangeResult.Failed(e.reason)
    }
}

/** Safely launches a bank app by package name, falling back to its Play Store page without crashing. */
internal fun launchBankApp(context: Context, bankApp: BankApp, openLink: (String) -> Unit, onToast: (String) -> Unit) {
    val launched = runCatching {
        context.packageManager.getLaunchIntentForPackage(bankApp.packageName)?.let {
            context.startActivity(it)
            true
        } ?: false
    }.getOrDefault(false)
    if (!launched) {
        runCatching { openLink(bankApp.storePage) }
            .onFailure { onToast("Couldn’t open ${bankApp.label}.") }
    }
}

/** Safely opens a link (`https:`, `tel:`, etc.) without crashing when no handler app is installed. */
internal fun safeOpenLink(openLink: (String) -> Unit, url: String, onToast: (String) -> Unit) {
    runCatching { openLink(url) }
        .onFailure { onToast("No app can open that link on this phone.") }
}

/** Renders all typed `needs` of a card: QR pay code, bank app launcher, calls, events, codes, access steps, and rows. */
@Composable
internal fun CardNeedsSection(
    card: RequestForOwner,
    openLink: (String) -> Unit,
    onToast: (String) -> Unit,
) {
    val context = LocalContext.current
    val payCode = card.payCode
    val bankApp = card.bankApp
    val heroAccount = if (payCode != null) card.needs.firstOrNull { it.kind == Need.Kind.ACCOUNT } else null
    val heroAmount = if (payCode != null) card.needs.firstOrNull { it.kind == Need.Kind.AMOUNT && it.value != null } else null
    val heroQr = if (payCode != null) card.needs.firstOrNull { it.kind == Need.Kind.QR && it.payload != null && it.source != null } else null

    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        if (payCode != null) {
            PayCodeBox(payCode)
        }
        if (bankApp != null) {
            Pill("Open ${bankApp.label}", primary = false, Modifier.fillMaxWidth()) {
                launchBankApp(context, bankApp, openLink, onToast)
            }
        }
        for (need in card.needs) {
            // Its own step (`PageBrowserTurn`) or full-screen checkout (`BrowserTurnPage`).
            if (need.captchaSite != null || need.browserPageSite != null) continue
            if (payCode != null && (need === heroQr || need === heroAccount || need === heroAmount)) continue
            val amt = need.value
            val call = need.call
            val code = need.code
            val steps = need.steps
            val adminCommand = need.adminCommand
            when {
                adminCommand != null -> CommandBox(adminCommand)
                need.kind == Need.Kind.AMOUNT && amt != null -> {
                    val plain = if (amt % 1.0 == 0.0) amt.toLong().toString()
                    else String.format(java.util.Locale.ROOT, "%.2f", amt)
                    AmountBox(need.line, copy = plain)
                }
                call != null -> CallBox(call, openLink, onToast)
                need.kind == Need.Kind.EVENT -> EventBox(need.rows)
                need.kind == Need.Kind.ACCESS && !steps.isNullOrEmpty() -> AccessStepsBox(steps)
                code != null -> CodeBox(code.text, code.label, code.canCopy)
                else -> NeedRowsBox(need.rows, isSensitive = isSensitiveNeed(need), openLink = openLink, onToast = onToast)
            }
        }
        if (payCode != null) {
            heroAccount?.let { NeedRowsBox(it.rows, isSensitive = true, openLink = openLink, onToast = onToast) }
        }
    }
}

/** Payment QR drawn ALWAYS black on white, with figure, payee, source, and warning if amount differs (row A130). */
@Composable
private fun PayCodeBox(code: PayCode) {
    val brand = Brand.current
    val squares = remember(code.payload) { qrSquares(code.payload) }
    Column(
        Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(Brand.block))
            .background(brand.page)
            .padding(16.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        if (squares != null) {
            QrCode(squares, says = "Payment code")
        } else {
            BasicText("Couldn’t draw this QR code.", style = small(brand.flag))
        }
        code.figure?.let { (number, currency) ->
            Row(horizontalArrangement = Arrangement.spacedBy(4.dp), verticalAlignment = Alignment.Bottom) {
                BasicText(number, style = heading(brand.ink).copy(fontFeatureSettings = "tnum"))
                currency?.let { BasicText(it, style = small(brand.muted)) }
            }
        }
        code.payee?.let { BasicText(it, style = small(brand.muted)) }
        BasicText(code.source, style = small(brand.muted).copy(textAlign = TextAlign.Center))
        code.invoiceAmount?.let { invoice ->
            BasicText("Its invoice says $invoice", style = small(brand.flag).copy(fontWeight = FontWeight.SemiBold))
        }
        val copy = remember(code.payload) { qrCopyAction(code.payload) }
        CopyButton(copy.text, label = copy.label, isSecret = copy.isSecret)
    }
}

@Composable
private fun AmountBox(text: String, copy: String) {
    val brand = Brand.current
    val (number, currency) = amountParts(text)
    Row(
        Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(Brand.panel))
            .background(brand.page)
            .padding(start = 16.dp, end = 6.dp, top = 8.dp, bottom = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Row(Modifier.weight(1f), horizontalArrangement = Arrangement.spacedBy(4.dp), verticalAlignment = Alignment.Bottom) {
            BasicText(number, style = heading(brand.ink).copy(fontFeatureSettings = "tnum"))
            currency?.let { BasicText(it, style = small(brand.muted)) }
        }
        CopyButton(copy, label = "Copy the amount", isSecret = false)
    }
}

@Composable
private fun CallBox(call: Call, openLink: (String) -> Unit, onToast: (String) -> Unit) {
    val brand = Brand.current
    Row(
        Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(Brand.panel))
            .background(brand.page)
            .padding(14.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            BasicText(call.name, style = heading(brand.ink))
            SelectionContainer {
                BasicText(call.number, style = body(brand.ink).copy(fontFeatureSettings = "tnum"))
            }
            BasicText(listOfNotNull(call.role, call.source).joinToString(" · "), style = small(brand.muted))
        }
        Box(
            Modifier
                .size(48.dp)
                .clip(CircleShape)
                .background(brand.ink)
                .clickable(role = Role.Button) { safeOpenLink(openLink, call.url, onToast) }
                .semantics { contentDescription = "Call ${call.name}" },
            contentAlignment = Alignment.Center,
        ) {
            Icon(painterResource(R.drawable.ic_phone), contentDescription = null, Modifier.size(20.dp), tint = brand.page)
        }
    }
}

@Composable
private fun EventBox(rows: List<NeedRow>) {
    val brand = Brand.current
    val event = remember(rows) { splitEventRows(rows) }
    Column(
        Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(Brand.panel))
            .background(brand.page)
            .padding(14.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        event.lines.forEachIndexed { i, line ->
            BasicText(line, style = if (i == 0) body(brand.ink).copy(fontWeight = FontWeight.SemiBold) else small(brand.muted))
        }
        if (event.reminders.isNotEmpty()) {
            FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                event.reminders.forEach { lead ->
                    Row(
                        Modifier.clip(CircleShape).background(brand.tint).padding(horizontal = 10.dp, vertical = 4.dp),
                        horizontalArrangement = Arrangement.spacedBy(4.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Icon(painterResource(R.drawable.ic_clock), contentDescription = null, Modifier.size(12.dp), tint = brand.muted)
                        BasicText(lead, style = small(brand.muted))
                    }
                }
            }
        }
    }
}

@Composable
private fun CommandBox(command: AdminCommand) {
    val brand = Brand.current
    Column(
        Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(Brand.panel))
            .background(brand.page)
            .padding(14.dp),
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        SelectionContainer {
            BasicText(
                command.commandLine,
                Modifier.semantics { contentDescription = "Command: ${command.commandLine}" },
                style = body(brand.ink).copy(fontFamily = Brand.mono),
            )
        }
        BasicText("On ${command.computer}", style = small(brand.muted))
        command.uses.forEach { path ->
            BasicText("Also uses $path. Other programs can change it.", style = small(brand.muted))
        }
        command.affects?.let { affects ->
            BasicText("The agent says it affects: $affects", style = small(brand.muted))
        }
    }
}

@Composable
private fun CodeBox(code: String, label: String?, canCopy: Boolean) {
    val brand = Brand.current
    val copy = codeCopyAction(code, label, canCopy)
    Row(
        Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(Brand.panel))
            .background(brand.page)
            .padding(start = 14.dp, end = 6.dp, top = 8.dp, bottom = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            label?.let { BasicText(it, style = small(brand.muted)) }
            // No SelectionContainer: copying codes goes solely through CopyButton (EXTRA_IS_SENSITIVE) and respects canCopy.
            BasicText(code, style = body(brand.ink).copy(fontFamily = Brand.mono))
        }
        copy?.let { CopyButton(it.text, label = it.label, isSecret = it.isSecret) }
    }
}

@Composable
private fun AccessStepsBox(steps: List<Need.AccessStep>) {
    val brand = Brand.current
    Column(
        Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(Brand.panel))
            .background(brand.page)
            .padding(14.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        steps.forEach { step ->
            val isDone = step.status == "done" || step.status == "ok"
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                Icon(
                    painterResource(if (isDone) R.drawable.ic_tick else R.drawable.ic_doc),
                    contentDescription = null,
                    modifier = Modifier.size(16.dp),
                    tint = if (isDone) brand.ok else brand.muted,
                )
                BasicText(step.text, style = body(if (isDone) brand.muted else brand.ink))
            }
        }
    }
}

@Composable
private fun NeedRowsBox(
    rows: List<NeedRow>,
    isSensitive: Boolean,
    openLink: (String) -> Unit,
    onToast: (String) -> Unit,
) {
    if (rows.isEmpty()) return
    val brand = Brand.current
    Column(
        Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(Brand.panel))
            .background(brand.page)
            .padding(start = 14.dp, end = 6.dp, top = 8.dp, bottom = 8.dp),
        verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        for (row in rows) {
            Row(Modifier.fillMaxWidth().heightIn(min = 44.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Column(Modifier.weight(1f)) {
                    BasicText(
                        row.text,
                        style = if (row.isFigure) body(brand.ink).copy(fontFeatureSettings = "tnum") else body(brand.ink),
                    )
                    row.detail?.let { BasicText(it, style = small(brand.muted)) }
                }
                when (val action = row.action) {
                    is NeedRow.Action.Copy -> CopyButton(action.text, label = action.label, isSecret = isSensitive)
                    is NeedRow.Action.Open -> IconButton(onClick = { safeOpenLink(openLink, action.url, onToast) }) {
                        Icon(painterResource(R.drawable.ic_full), contentDescription = action.label, Modifier.size(18.dp), tint = brand.muted)
                    }
                    null -> {}
                }
            }
        }
    }
}

/** Plain-text plan sentences (row A136). Never parsed as Markdown. */
@Composable
internal fun PlanSentences(steps: List<RequestForOwner.PlanStep>) {
    val brand = Brand.current
    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        steps.forEach { step -> BasicText(planSentence(step), style = body(brand.ink)) }
    }
}

/** Computer handoff progress/confirmation status (row A138). */
@Composable
internal fun ComputerHandoffStatusView(handoff: ComputerHandoff, desktopSurface: DesktopSurface?) {
    val brand = Brand.current
    val (headline, caption) = handoffStatusCopy(handoff.state, desktopSurface, handoff.nextStep)
    val isShown = handoff.state == ComputerHandoff.State.SHOWN
    Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Row(
            Modifier
                .fillMaxWidth()
                .heightIn(min = 44.dp)
                .clip(CircleShape)
                .background(brand.tint)
                .padding(horizontal = 16.dp, vertical = 10.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.CenterHorizontally),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            if (isShown) {
                Icon(painterResource(R.drawable.ic_tick), contentDescription = null, Modifier.size(16.dp), tint = brand.ok)
            } else {
                CircularProgressIndicator(Modifier.size(16.dp), strokeWidth = 2.dp, color = brand.muted)
            }
            BasicText(headline, style = body(if (isShown) brand.ok else brand.muted))
        }
        BasicText(caption, style = small(brand.muted).copy(textAlign = TextAlign.Center))
    }
}

/** Sheet/page for an appointment Life added: open in Calendar, remove, or put back (row A146). */
data class AppointmentPage(val appointmentId: String? = null, val pushId: String? = null) : Page {
    @Composable override fun Content(app: App) {
        val context = LocalContext.current
        val scope = rememberCoroutineScope()
        var appointment by remember(appointmentId, pushId) { mutableStateOf<Appointment?>(null) }
        var loadedPairingId by remember(appointmentId, pushId) { mutableStateOf<String?>(null) }
        var problem by remember(appointmentId, pushId) { mutableStateOf<String?>(null) }
        var isBusy by remember { mutableStateOf(false) }

        LaunchedEffect(appointmentId, pushId) {
            val api = app.store.api() ?: run { problem = LifeError.NotPaired.reason; return@LaunchedEffect }
            val startPairingId = api.pairingId
            try {
                val read = api.readAppointment(appointmentId, pushId)
                if (app.store.api()?.pairingId != startPairingId) return@LaunchedEffect
                appointment = read
                loadedPairingId = startPairingId
                problem = null
            } catch (e: LifeError) {
                if (app.store.api()?.pairingId == startPairingId) problem = e.reason
            }
        }

        PageFrame(app, appointment?.title ?: "Appointment") { padding ->
            ScrollingColumn(padding) {
                val current = appointment
                if (current == null) {
                    if (problem != null) QuietNote(problem.orEmpty()) else QuietNote("Reading…")
                    return@ScrollingColumn
                }
                val zone = ZoneId.systemDefault()
                BasicText(current.whenText(zone), style = body(Brand.current.ink))
                current.where?.let { BasicText(it, style = small(Brand.current.muted)) }
                current.link?.takeIf { httpsHost(it) != null }?.let { link ->
                    Pill("Open meeting link", primary = false) {
                        safeOpenLink({ url -> context.startActivity(Intent(Intent.ACTION_VIEW, android.net.Uri.parse(url))) }, link, app.toasts::say)
                    }
                }
                current.from?.let { source ->
                    Column(
                        Modifier.fillMaxWidth().clip(RoundedCornerShape(Brand.panel)).background(Brand.current.card).padding(12.dp),
                        verticalArrangement = Arrangement.spacedBy(4.dp),
                    ) {
                        source.sender?.name?.let { BasicText(it, style = small(Brand.current.muted)) }
                        BasicText(source.text, style = body(Brand.current.ink))
                    }
                }
                if (problem != null) QuietNote(problem.orEmpty())
                if (!current.isRemoved) {
                    current.calendarStartMillis(zone)?.let { millis ->
                        Pill("Open in Calendar", primary = true, Modifier.fillMaxWidth()) {
                            val intent = Intent(Intent.ACTION_VIEW)
                                .setData(CalendarContract.CONTENT_URI.buildUpon().appendPath("time").appendPath(millis.toString()).build())
                            try {
                                context.startActivity(intent)
                            } catch (_: ActivityNotFoundException) {
                                app.toasts.say("No calendar app found on this phone.")
                            }
                        }
                    }
                }
                Pill(if (current.isRemoved) "Put back in calendar" else "Remove from calendar", primary = false) {
                    if (isBusy) return@Pill
                    val originPairingId = loadedPairingId ?: return@Pill
                    isBusy = true
                    problem = null
                    scope.launch {
                        try {
                            when (val res = changeAppointmentKept(app.store::api, originPairingId, current.appointment, restore = current.isRemoved)) {
                                is AppointmentChangeResult.Updated -> appointment = res.appointment
                                is AppointmentChangeResult.Failed -> problem = res.reason
                                AppointmentChangeResult.PairingChanged -> {}
                            }
                        } finally {
                            isBusy = false
                        }
                    }
                }
            }
        }
    }
}
