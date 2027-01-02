package com.ericedouard.life.settings.privacy

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import com.ericedouard.life.settings.inset
import com.ericedouard.life.ui.Pill
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.ericedouard.life.App
import com.ericedouard.life.R
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.heading
import com.ericedouard.life.ui.small
import kotlinx.serialization.json.JsonElement
import com.ericedouard.life.settings.AiPage
import com.ericedouard.life.settings.ai.AiOverview
import com.ericedouard.life.cards.hisClock
import com.ericedouard.life.settings.IntegrationAppearance
import com.ericedouard.life.settings.pluginSymbolDrawable
import com.ericedouard.life.settings.phone.ComputerState
import com.ericedouard.life.settings.phone.LaptopPicture
import com.ericedouard.life.settings.PlainRow
import com.ericedouard.life.settings.PrivacyPage
import com.ericedouard.life.settings.Said
import com.ericedouard.life.settings.SettingLine
import com.ericedouard.life.settings.SettingsArea
import com.ericedouard.life.settings.SettingsAsk
import com.ericedouard.life.settings.SettingsFrame
import com.ericedouard.life.settings.SettingsHeading
import com.ericedouard.life.settings.SettingsMap
import com.ericedouard.life.settings.SettingsModel
import com.ericedouard.life.settings.SettingsOpening
import com.ericedouard.life.settings.SettingsPath
import com.ericedouard.life.settings.SettingsPlace
import com.ericedouard.life.settings.SettingsRow
import com.ericedouard.life.settings.SettingsView
import com.ericedouard.life.settings.WhileInFront
import com.ericedouard.life.settings.isOn
import com.ericedouard.life.settings.items
import com.ericedouard.life.settings.openSettings
import com.ericedouard.life.settings.with

private val ICON = 32.dp
private val ROW_GAP = 8.dp
private val INFLOW = 44.dp
private val OUTFLOW = 48.dp

/** A recipient's name needs this much, at the usual text size. */
private val RECIPIENT = 88.dp

/** "a", "a and b", "a, b and c". */
internal fun listed(words: List<String>): String =
    if (words.size < 2) words.joinToString() else "${words.dropLast(1).joinToString()} and ${words.last()}"

/** The places in the map's columns, 8 at most, in rows as even as they go: for each, its last icon, where its line starts. A shorter
 * last row leaves the last columns ending a row above. */
internal fun mapColumns(count: Int): List<Int> {
    if (count == 0) return emptyList()
    val rows = (count + 7) / 8
    val across = (count + rows - 1) / rows
    return List(across) { count - 1 - (count - 1 - it) % across }
}

/** What Life reads flowing into his computer, and who receives some of it: the thicker the line, the more it carries. */
@Composable
internal fun DataSharing(app: App, view: SettingsView) {
    val model = app.store.settingsModel
    val isPushed = rememberPushed(app)
    WhileInFront {
        model.refreshIntegrations()
        app.store.agents.refresh()
    }
    val sources = DataSource.all(view, model.integrations, model::shown)
    val on = sources?.filter { it.isOn }.orEmpty()
    val shared = DataRecipient.all(view, app.store.agents.view, isPushed, model::shown)
    SettingsHeading("Data sharing")
    Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally) {
        // With nothing on: some it could read, grey and without a line.
        val drawn = on.ifEmpty { sources.orEmpty().take(8) }
        if (drawn.isNotEmpty()) Inflow(drawn) { app.openSettings(SettingsOpening(listOf(SettingsPath.Privacy(PrivacyPage.Sources)))) }
        Box(Modifier.width(150.dp)) { LaptopPicture(ComputerState(ComputerState.Power.Awake)) }
        BasicText("Memory stored here", style = heading(Brand.current.ink))
        Outflow(shared.recipients) {
            if (it.kind == DataRecipient.Kind.Developer) app.openSettings(SettingsOpening(listOf(SettingsPath.Privacy(PrivacyPage.Diagnostics))))
            else app.pages.open(SharedWithPage(it.id))
        }
    }
    val unknown = listOfNotNull("data sources".takeIf { sources == null }) + shared.unknown
    if (unknown.isNotEmpty()) Said("Unknown right now: ${listed(unknown)}.")
}

@Composable
private fun Inflow(sources: List<DataSource>, open: () -> Unit) {
    val columns = mapColumns(sources.size)
    val colors = sources.map { if (it.isOn) colorOf(Product.of(it.id), it.appearance) else Brand.current.muted }
    val names = sources.filter { it.isOn }.map { if (it.isHidden) "${it.name} (hidden)" else it.name }
    Column(
        Modifier.fillMaxWidth().clickable(onClick = open)
            .clearAndSetSemantics {
                contentDescription = "Data sources: ${if (names.isEmpty()) "none on" else listed(names)}"
                role = Role.Button
                onClick { open(); true }
            }
            .drawBehind {
                for ((column, place) in columns.withIndex()) {
                    if (!sources[place].isOn) continue
                    val x = size.width / columns.size * (column + 0.5f)
                    val top = (ICON + ROW_GAP).toPx() * (place / columns.size) + ICON.toPx() + 4.dp.toPx()
                    val bend = size.height - INFLOW.toPx() + 4.dp.toPx()
                    // Straight past the last row before it bends, so none runs behind an icon.
                    drawLine(colors[place].copy(alpha = strength(sources[place])), Offset(x, top), Offset(x, bend), 2.dp.toPx())
                    flow(Offset(x, bend), Offset(size.width / 2, size.height), colors[place].copy(alpha = strength(sources[place])), 2.dp)
                }
            }
            .padding(bottom = INFLOW),
        Arrangement.spacedBy(ROW_GAP),
    ) {
        sources.indices.chunked(columns.size).forEach { row ->
            Row(Modifier.fillMaxWidth()) {
                for (column in columns.indices) {
                    Box(Modifier.weight(1f), Alignment.Center) {
                        row.getOrNull(column)?.let {
                            val source = sources[it]
                            val symbol = if (Product.of(source.id) == null) source.appearance?.symbol else null
                            Disc(source.name, colors[it], ICON, isFaint = !source.isOn || source.isHidden, symbol = symbol)
                        }
                    }
                }
            }
        }
    }
}

private fun strength(source: DataSource) = if (source.isHidden) 0.25f else 0.7f

/** Side by side under their lines, or as rows once their names no longer fit there. */
@Composable
private fun Outflow(recipients: List<DataRecipient>, open: (DataRecipient) -> Unit) {
    val colors = recipients.map { colorOf(it.product) }
    BoxWithConstraints(Modifier.fillMaxWidth()) {
        if (RECIPIENT * recipients.size * LocalDensity.current.fontScale > maxWidth) {
            Column(Modifier.padding(top = 16.dp)) {
                recipients.forEachIndexed { index, it ->
                    PlainRow(
                        it.name, it.gets, Modifier.clickable(role = Role.Button) { open(it) },
                        leading = { Disc(it.name, colors[index], 40.dp) },
                    )
                }
            }
            return@BoxWithConstraints
        }
        Column(Modifier.padding(top = 4.dp)) {
            Canvas(Modifier.fillMaxWidth().height(OUTFLOW)) {
                recipients.forEachIndexed { index, it ->
                    flow(Offset(size.width / 2, 0f), Offset(size.width / recipients.size * (index + 0.5f), size.height), colors[index], it.flow)
                }
            }
            Row(Modifier.fillMaxWidth()) {
                recipients.forEachIndexed { index, it ->
                    Column(
                        Modifier.weight(1f).clickable(role = Role.Button) { open(it) }.semantics(mergeDescendants = true) {}.padding(horizontal = 2.dp),
                        Arrangement.spacedBy(4.dp), Alignment.CenterHorizontally,
                    ) {
                        Disc(it.name, colors[index], 48.dp)
                        BasicText(it.name, style = body(Brand.current.ink).copy(textAlign = TextAlign.Center))
                        BasicText(it.gets, style = small(Brand.current.muted).copy(textAlign = TextAlign.Center))
                    }
                }
            }
        }
    }
}

/** How wide its line is drawn: what it gets, by eye, never a measure. */
private val DataRecipient.flow: Dp
    get() = when {
        kind == DataRecipient.Kind.Microsoft -> 3.dp
        kind != DataRecipient.Kind.Ai -> 2.dp
        buildsMemory -> if (runsAgents) 12.dp else 10.dp
        isForSome || !runsAgents -> 4.dp
        else -> 7.dp
    }

/** Straight down out of one end and into the other, so lines that meet run into each other. */
private fun DrawScope.flow(from: Offset, to: Offset, color: Color, width: Dp) {
    val drop = to.y - from.y
    val line = Path().apply {
        moveTo(from.x, from.y)
        cubicTo(from.x, from.y + drop * 0.6f, to.x, from.y + drop * 0.4f, to.x, to.y)
    }
    drawPath(line, color, style = Stroke(width.toPx(), cap = StrokeCap.Butt))
}

/** Its first letter (or a mapped plugin symbol), in its product's colour. The name beside it, or the map's, says it. */
@Composable
private fun Disc(name: String, color: Color, size: Dp, isFaint: Boolean = false, symbol: String? = null) {
    // Filled with the page first: the line that ends here doesn't show through.
    val tint = if (isFaint) color.copy(alpha = 0.6f) else color
    val iconRes = pluginSymbolDrawable(symbol)
    Box(Modifier.size(size).background(Brand.current.page, CircleShape).background(color.copy(alpha = if (isFaint) 0.08f else 0.18f), CircleShape), Alignment.Center) {
        if (iconRes != null) {
            Icon(painterResource(iconRes), contentDescription = null, modifier = Modifier.size(size * 0.55f), tint = tint)
        } else {
            val letter = with(LocalDensity.current) { (size * 0.45f).toPx().toSp() }
            BasicText(
                name.take(1).uppercase(), Modifier.clearAndSetSemantics {},
                style = heading(tint).copy(fontSize = letter, lineHeight = 1.sp * letter.value * 1.2f),
            )
        }
    }
}

@Composable
private fun colorOf(product: Product?, appearance: IntegrationAppearance? = null): Color {
    val isDark = isSystemInDarkTheme()
    if (product != null) {
        return (if (isDark) product.dark else product.light)?.let(::Color) ?: Brand.current.ink
    }
    val accent = appearance?.accent ?: return Brand.current.ink
    return accent.resolveArgb(isDark)?.let(::Color) ?: Brand.current.muted
}

/** What one company receives now, and what it never does. Every line is SECURITY.md's, "What leaves the Mac". */
data class SharedWithPage(val id: String) : SettingsPlace {
    @Composable override fun Content(app: App) {
        val model = app.store.settingsModel
        WhileInFront { app.store.agents.refresh() }
        val isPushed = rememberPushed(app)
        val recipient = model.view?.let { DataRecipient.all(it, app.store.agents.view, isPushed, model::shown) }?.recipients?.firstOrNull { it.id == id }
        SettingsFrame(app, recipient?.let { "Shared with ${it.name}" } ?: "Data sharing", ask = SettingsAsk.of(SettingsArea.Privacy)) { view ->
            val agents = app.store.agents
            // A link can open it before his agents are read: until then nothing says it gets nothing.
            if (recipient == null && agents.view == null) return@SettingsFrame Said(agents.problem ?: "One moment", isProblem = agents.problem != null)
            when (recipient?.kind) {
                DataRecipient.Kind.Ai -> SharedWithAi(app, view, recipient)
                DataRecipient.Kind.Microsoft -> SharedWithMicrosoft(app, view)
                DataRecipient.Kind.Google -> SharedWithGoogle(isPushed)
                DataRecipient.Kind.Developer, null -> Said("Nothing is shared with it now.", isLarge = true)
            }
        }
    }
}

@Composable
internal fun Received(items: List<String>, notShared: String?) {
    items.forEach { PlainRow(it) }
    if (notShared == null) return
    SettingsHeading("Not shared")
    PlainRow(notShared)
}

@Composable
private fun SharedWithAi(app: App, view: SettingsView, recipient: DataRecipient) {
    val memory = listOf(
        "New notes, mails and messages, with images and files in them", "Conversations near your pendant", "What you say after “Hey Life”",
        "Where you were each day",
    )
    val agents = listOf("Your questions and tasks", "What Life finds in your memory for them")
    val history = listOf("Your older messages, mails and notes, and the chats you import")
    val portraits = listOf("Names, stories and monthly summaries of people, with short quotes, for their portraits")
    val held = held(app.store.settingsModel, view)
    Received(
        (if (recipient.buildsMemory) memory + listOfNotNull(DataRecipient.fromPhone(held)) else emptyList()) +
            (if (recipient.isAskLife) listOf("Other people’s messages in languages you don’t read, to translate them") else emptyList()) +
            (if (recipient.runsAgents) agents else emptyList()) +
            (if (recipient.readsHistory) history else emptyList()) + if (recipient.drawsPortraits) portraits else emptyList(),
        DataRecipient.notShared(recipient, held),
    )
    if (recipient.buildsMemory) Said("Example: “Dinner with Nadia on Friday”, “Rent is due”")
    else if (recipient.runsAgents) Said("Example: “When is my train?”, “Find a dentist”")
    if (recipient.runsAgents) Said("An agent can read anything in your memory that its task needs.")
    PlainRow("Data kept", DataRecipient.dataKept(recipient, view, app.store.settingsModel::shown))
    if (recipient.buildsMemory) AiRow(app, view, AiPage.Memory, SettingsMap.MEMORY_AI)
    if (recipient.readsHistory) view.setting(DataRecipient.HISTORY)?.let { SettingLine(app, view, it) }
    if (recipient.drawsPortraits) view.setting(DataRecipient.PORTRAITS)?.let { SettingLine(app, view, it) }
    if (recipient.isForSome) view.setting(DataRecipient.SCOPES)?.let { SettingLine(app, view, it) }
    else if (recipient.runsAgents) AiRow(app, view, AiPage.Agents, SettingsMap.AGENT_AI)
}

@Composable
private fun AiRow(app: App, view: SettingsView, page: AiPage, key: String) {
    view.setting(key)?.let { SettingsRow(app, SettingsPath.Ai(page), it.label, it.now(app.store.settingsModel.shown(it))) }
}

/** What each setting is now; null where Life couldn't read it. */
private fun held(model: SettingsModel, view: SettingsView): (String) -> JsonElement? =
    { key -> view.setting(key)?.let { setting -> model.shown(setting)?.takeIf(setting::isKnown) } }

@Composable
private fun SharedWithMicrosoft(app: App, view: SettingsView) {
    val (gets, never) = DataRecipient.microsoft(held(app.store.settingsModel, view))
    Received(gets, never)
    Said("OpenRouter passes audio and up to 100 spelling hints to Microsoft. Hints can include your custom words, names and nicknames.")
    DataRecipient.speechKeys.mapNotNull(view::setting).forEach { SettingLine(app, view, it) }
}

/** Read again as he comes back: he may have turned notifications off in Android's settings. */
@Composable
private fun rememberPushed(app: App): Boolean {
    var isPushed by remember { mutableStateOf(app.store.pushToken.isKnownToGoogle()) }
    WhileInFront { isPushed = app.store.pushToken.isKnownToGoogle() }
    return isPushed
}

@Composable
private fun SharedWithGoogle(isPushed: Boolean) {
    val (gets, never) = DataRecipient.google(isPushed)
    Received(gets, never)
    Said(
        if (isPushed) "To send nothing, turn off Life’s notifications in Android’s settings, open or paste the pairing link instead of scanning it, and leave location off for Life."
        else "To send nothing, open or paste the pairing link instead of scanning it, and leave location off for Life.",
    )
}

/** What reaches services that only carry, fetch or publish something, said once. In the order he meets them; each is SECURITY.md's. */
data object OtherServicesPage : SettingsPlace {
    private val services = listOf(
        "Connection" to "Your phone reaches your computer through a relay. It is encrypted, so the relay can’t read it.",
        "Web address" to "The relay for your address on the web sees when it is used and from where, never what is said.",
        "Updates" to "GitHub sees that your computer looks for a new version, and your phone when you download one.",
        "Downloads" to "Hugging Face sees your computer’s internet address when it fetches a speech or search model.",
        "Messaging apps and mail" to "They get what you send, and read receipts and typing where you turned them on.",
        "Google Calendar and Tasks" to "They get the appointments Life adds, your past days with where you were and the apps you used, and your to-dos, where you chose Google for them.",
        "Notifications on this phone" to "Life’s relay and Google carry them: a kind, a level and ids, never words.",
        "Notifications on an iPhone" to "If you also use Life on an iPhone, Life’s relay and Apple carry its notifications. While Life works on something you asked there, " +
            "they can read your words, its steps, the first line of its answer and your agents’ tasks. Other notifications carry no words.",
        "Emails to you" to "Google delivers Life’s nightly report from your account to itself, if you turn that on.",
        "Pages you publish" to "Anyone with the link can open the page, until you ask Life to take it down.",
        "Websites you sign in to" to "They get the login you agreed to use there.",
        "1Password" to "If you connect it, your computer asks 1Password for the logins in the vault you chose.",
        "Backup" to "Your cloud folder holds an encrypted copy, if you set up backup. If you set it up from an iPhone, iCloud Keychain keeps its key, encrypted so Apple can’t read it.",
    )

    @Composable override fun Content(app: App) =
        SettingsFrame(app, "Other services", ask = SettingsAsk.of(SettingsArea.Privacy)) { services.forEach { (name, gets) -> PlainRow(name, gets) } }
}

@Composable
internal fun RecentAIActivity(activity: AiOverview.Activity?, retry: () -> Unit) {
    var expanded by remember { mutableStateOf(false) }
    PlainRow(
        "Recent AI activity", "Direct requests Life tried to send",
        Modifier.semantics { stateDescription = if (expanded) "Expanded" else "Collapsed" }
            .clickable(role = Role.Button) { expanded = !expanded },
        trailing = { BasicText(if (expanded) "⌃" else "⌄", Modifier.clearAndSetSemantics {}, style = small(Brand.current.muted)) },
    )
    if (!expanded) return
    if (activity == null) {
        PlainRow("Life can’t read this right now", "Check the connection to your computer.")
        Pill("Try again", primary = false, Modifier.inset.padding(vertical = 8.dp), onClick = retry)
        return
    }
    val since = activity.since
    if (activity.coverage != "partial" || activity.events.isEmpty() || since == null) {
        PlainRow("No attempts recorded", "Life can’t tell whether any were made. This list starts again whenever Life restarts on your computer.")
    } else {
        val clock = hisClock()
        var all by remember { mutableStateOf(false) }
        Said("Attempted means Life tried to send. It doesn’t prove anything arrived. Blocked means Life stopped before sending.")
        val shown = activity.events.take(if (all) 50 else 6)
        shown.forEachIndexed { index, event ->
            val day = clock.day(event.at)
            if (index == 0 || day != clock.day(shown[index - 1].at)) SettingsHeading(day)
            val known = event.recipient == "openrouter"
            val outcome = when (event.outcome) {
                "attempted" -> "Attempted"
                "blocked" -> "Blocked"
                else -> "Unknown"
            }
            PlainRow(
                if (known) "OpenRouter" else "Unknown recipient", event.materials,
                leading = { if (known) Disc("OpenRouter", colorOf(Product.OpenRouter), 40.dp) },
                trailing = {
                    val brand = Brand.current
                    Column(horizontalAlignment = Alignment.End) {
                        BasicText(outcome, style = small(if (event.outcome == "blocked") brand.flag else brand.ink))
                        BasicText(clock.time(event.at), style = small(brand.muted))
                    }
                },
            )
        }
        if (!all && activity.events.size > 6) Pill("Show earlier", primary = false, Modifier.inset.padding(vertical = 8.dp)) { all = true }
        Said("A partial list of up to 50 direct requests since ${clock.moment(since)}. Request contents aren’t shown. This list starts again whenever Life restarts on your computer.")
    }
    Said("Agents, speech and AI subscriptions aren’t included.")
}
