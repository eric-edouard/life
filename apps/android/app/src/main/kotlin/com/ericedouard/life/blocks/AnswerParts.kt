package com.ericedouard.life.blocks

import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.Uri
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.TextAutoSize
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.intl.LocaleList
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.ericedouard.life.App
import com.ericedouard.life.R
import com.ericedouard.life.people.PicturesBlock
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.CopyButton
import com.ericedouard.life.ui.Face
import com.ericedouard.life.ui.MarkdownWords
import com.ericedouard.life.ui.Panel
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.QuietNote
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.heading
import com.ericedouard.life.ui.isLargeText
import com.ericedouard.life.ui.small
import com.ericedouard.life.ui.title

/** What Life says: its Markdown and, between, its own blocks. `say` sends what he taps as his words, true once it is an ask;
 * null anywhere but under the latest answer: its people still show, its question does not. */
@Composable
fun AnswerParts(app: App, parts: List<AnswerPart>, say: ((String) -> Boolean)?) = Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
    for (part in parts) when (part) {
        is AnswerPart.Words -> MarkdownWords(part.markdown, isAnswer = true)
        is AnswerPart.Block -> when (val block = part.block) {
            is LifeBlock.Phrase -> PhraseBlock(block, app.toasts::say)
            is LifeBlock.Place -> PlaceBlock(block, app.toasts::say)
            is LifeBlock.Question -> if (say != null) QuestionBlock(block, say)
            is LifeBlock.WhichPerson -> WhichPersonBlock(block, say)
            is LifeBlock.Visual -> MarkdownWords(block.fallback, isAnswer = true)
            is LifeBlock.Items -> QuietNote("Life lists cards here. They show in Inbox: lists in answers aren’t on Android yet.")
            is LifeBlock.Pictures -> PicturesBlock(app, block.refs)
            LifeBlock.Settings -> QuietNote("Life shows settings here. Find them in Settings: here isn’t on Android yet.")
        }
    }
}

/** A phrase he can hear in its language, or show to someone full screen. */
@Composable
private fun PhraseBlock(phrase: LifeBlock.Phrase, tell: (String) -> Unit) {
    val brand = Brand.current
    val context = LocalContext.current
    val language = remember(phrase.lang) { LocaleList(phrase.lang) }
    val voice = remember { PhraseVoice(context.applicationContext) }
    DisposableEffect(voice) { onDispose(voice::close) }
    var isShown by rememberSaveable { mutableStateOf(false) }
    Panel {
        Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
            BasicText(phrase.text, style = title(brand.ink).copy(localeList = language, lineHeight = 36.sp))
            BasicText(phrase.mine, style = small(brand.muted))
        }
        Row {
            IconButton({ voice.say(phrase.text, phrase.lang) { tell("This phone has no voice for that language. Show it instead.") } }) {
                Icon(painterResource(R.drawable.ic_speak), contentDescription = "Say it", tint = brand.ink)
            }
            IconButton({ isShown = true }) { Icon(painterResource(R.drawable.ic_full), contentDescription = "Show it", tint = brand.ink) }
            CopyButton(phrase.text, "Copy the phrase")
        }
    }
    if (isShown) Dialog({ isShown = false }, DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false)) {
        Box(
            Modifier.fillMaxSize().background(brand.page).clickable(onClickLabel = "Return to the phrase") { isShown = false }.safeDrawingPadding().padding(24.dp),
            Alignment.Center,
        ) {
            BasicText(
                phrase.text, style = title(brand.ink).copy(localeList = language, textAlign = TextAlign.Center),
                autoSize = TextAutoSize.StepBased(minFontSize = 16.sp, maxFontSize = 72.sp),
            )
        }
    }
}

/** A place, opened in the maps app he picks: Android asks which. */
@Composable
private fun PlaceBlock(place: LifeBlock.Place, tell: (String) -> Unit) {
    val context = LocalContext.current
    Panel {
        Column(Modifier.semantics(mergeDescendants = true) {}, Arrangement.spacedBy(4.dp)) {
            BasicText(place.name, style = heading(Brand.current.ink))
            BasicText(place.address, style = body(Brand.current.muted))
        }
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
            Pill("Open in Maps", primary = false) {
                try {
                    context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse("geo:0,0?q=" + Uri.encode("${place.name}, ${place.address}"))))
                } catch (_: ActivityNotFoundException) {
                    tell("No maps app on this phone.")
                }
            }
            CopyButton("${place.name}\n${place.address}", "Copy the address")
        }
    }
}

/** A question's answers, the likelier one filled and last. A tap sends its words, once. */
@Composable
private fun QuestionBlock(question: LifeBlock.Question, say: (String) -> Boolean) {
    var isSaid by remember(question) { mutableStateOf(false) }
    val (likelier, others) = question.answers.distinct().partition { it == question.recommended }
    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        for (answer in others + likelier) Pill(answer, primary = answer in likelier) { if (!isSaid) isSaid = say(answer) }
    }
}

/** People a name could be: a tap sends the one he means, once, and it stays lit. */
@Composable
private fun WhichPersonBlock(block: LifeBlock.WhichPerson, say: ((String) -> Boolean)?) {
    val brand = Brand.current
    var picked by rememberSaveable(block.toString()) { mutableStateOf<String?>(null) }
    val tile = @Composable { person: LifeBlock.WhichPerson.Person, modifier: Modifier ->
        val isPicked = picked == person.words
        val canPick = say != null && picked == null
        Column(
            modifier.clip(RoundedCornerShape(Brand.block)).background(brand.card).alpha(if (isPicked || canPick) 1f else 0.5f)
                .clickable(enabled = canPick, role = Role.Button) { if (picked == null && say?.invoke(person.words) == true) picked = person.words }
                .semantics { selected = isPicked }.heightIn(min = 48.dp).padding(12.dp),
            Arrangement.spacedBy(4.dp), Alignment.CenterHorizontally,
        ) {
            Face(person.name, isOrganization = false, picture = null, size = 48.dp)
            BasicText(person.name, style = heading(brand.ink).copy(textAlign = TextAlign.Center))
            BasicText(person.line, style = small(brand.muted).copy(textAlign = TextAlign.Center))
        }
    }
    // Side by side while names have room, else one under the other.
    if (isLargeText || block.people.size > 3) Column(verticalArrangement = Arrangement.spacedBy(8.dp)) { block.people.forEach { tile(it, Modifier.fillMaxWidth()) } }
    else Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) { block.people.forEach { tile(it, Modifier.weight(1f)) } }
}
