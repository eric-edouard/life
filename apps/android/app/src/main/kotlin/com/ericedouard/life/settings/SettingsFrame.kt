package com.ericedouard.life.settings

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.isImeVisible
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import com.ericedouard.life.App
import com.ericedouard.life.settings.hub.SettingsPathPage
import com.ericedouard.life.shell.Page
import com.ericedouard.life.shell.PageFrame
import com.ericedouard.life.shell.READING_WIDTH
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.small

/** A page of Settings: "Are you sure?" shows over these alone. */
interface SettingsPlace : Page {
    val isDetail: Boolean get() = false
}

/** One page of Settings: its title and question, then `content` once Life's settings were read, read again each time the
 * page comes to the front. `lead` needs no read, so it stands over all that one changes. `lost` is why
 * the computer is out of reach, on a page that says so itself. `ask` is what "Ask for any change" at its foot speaks about. */
@Composable
fun SettingsFrame(
    app: App, title: String, question: String? = null, ask: SettingsAsk = SettingsAsk.home,
    retry: (() -> Unit)? = null,
    lost: String? = null,
    lead: @Composable () -> Unit = {},
    content: @Composable ColumnScope.(SettingsView) -> Unit,
) {
    val model = app.store.settingsModel
    if (retry == null) WhileInFront { model.refresh() }
    PageFrame(app, title, field = { AskForChange(app, ask) }) { padding ->
        SettingsColumn(padding) {
            question?.let { Said(it, isLarge = true) }
            lead()
            val view = model.view
            if (view == null) NotRead(app, lost, retry ?: app::refreshSettings) else content(view)
        }
    }
}

/** Runs `read` as the page opens and each time the app comes back to it. */
@Composable
fun WhileInFront(read: suspend () -> Unit) {
    val owner = LocalLifecycleOwner.current
    val latest = rememberUpdatedState(read)
    LaunchedEffect(owner) { owner.repeatOnLifecycle(Lifecycle.State.STARTED) { latest.value() } }
}

/** Rows bring their own 16 points at each side and their own room above and below; everything else takes `inset`. */
@Composable
fun SettingsColumn(padding: PaddingValues, content: @Composable ColumnScope.() -> Unit) {
    Box(Modifier.fillMaxSize().imePadding().verticalScroll(rememberScrollState()).padding(padding), contentAlignment = Alignment.TopCenter) {
        Column(
            Modifier.widthIn(max = READING_WIDTH).fillMaxWidth().padding(horizontal = 4.dp).padding(bottom = 24.dp),
            content = content,
        )
    }
}

val Modifier.inset: Modifier get() = padding(horizontal = 16.dp)

/** Life's settings were never read: why, or that they are being. */
@Composable
private fun NotRead(app: App, lost: String?, retry: () -> Unit) {
    val problem = lost ?: app.store.settingsModel.problem
    Said(problem ?: "One moment", isProblem = problem != null)
    if (problem != null) TryAgain(app, "Try again", retry)
}

/** Privacy retries in the page scope. Other pages use the app’s settings refresh. */
@Composable
fun TryAgain(app: App, words: String, retry: () -> Unit = app::refreshSettings) =
    Pill(words, primary = false, Modifier.inset.padding(vertical = 4.dp), onClick = retry)

/** Why it can't be done until one side is updated, and the way to it. */
@Composable
internal fun UpdateNeeded(app: App, words: String, primary: Boolean = false) {
    Said(words, isProblem = true)
    OpenUpdates(app, primary, Modifier.inset.padding(vertical = 4.dp))
}

@Composable
internal fun OpenUpdates(app: App, primary: Boolean, modifier: Modifier) =
    Pill("Open Updates", primary, modifier) { app.pages.open(SettingsPathPage(SettingsPath.Updates)) }

/** A line of a page: quiet, or in `flag` when something needs him. */
@Composable
fun Said(words: String, isProblem: Boolean = false, isLarge: Boolean = false, isEmphasized: Boolean = false) {
    val brand = Brand.current
    val color = if (isProblem) brand.flag else if (isEmphasized) brand.ink else brand.muted
    BasicText(words, Modifier.inset.padding(vertical = 6.dp), style = if (isLarge) body(color) else small(color))
}

/** The way to change anything in words, at the foot of a page of Settings. It makes room while he types in a field of the page. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun AskForChange(app: App, ask: SettingsAsk) {
    if (WindowInsets.isImeVisible) return
    val brand = Brand.current
    Box(
        Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 10.dp)
            .clip(RoundedCornerShape(Brand.panel)).background(brand.tint)
            .clickable(role = Role.Button) { app.openSettingsAsk(ask) }
            .heightIn(min = 52.dp).padding(horizontal = 18.dp, vertical = 14.dp),
        contentAlignment = Alignment.CenterStart,
    ) { BasicText(SettingsAsk.PROMPT, style = body(brand.muted)) }
}

/** "Are you sure?" before a change that needs it. Leaving Settings is a no. */
@Composable
fun SettingsQuestion(app: App) {
    val model = app.store.settingsModel
    val question = model.question ?: return
    val isHere = app.pages.top.page is SettingsPlace
    LaunchedEffect(isHere) { if (!isHere) model.answer(isYes = false) }
    if (isHere) AreYouSure(question.title, question.message, question.action, question.isDestructive, answer = model::answer)
}

@Composable
fun AreYouSure(title: String, message: String, action: String, isDestructive: Boolean, no: String = "Cancel", answer: (isYes: Boolean) -> Unit) {
    val brand = Brand.current
    AlertDialog(
        onDismissRequest = { answer(false) },
        title = { Text(title) },
        text = { Text(message) },
        confirmButton = { TextButton({ answer(true) }) { Text(action, color = if (isDestructive) brand.flag else brand.ink) } },
        dismissButton = { TextButton({ answer(false) }) { Text(no) } },
    )
}
