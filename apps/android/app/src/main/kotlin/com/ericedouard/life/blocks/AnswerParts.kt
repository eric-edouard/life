package com.ericedouard.life.blocks

import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.Uri
import androidx.compose.foundation.background
import androidx.compose.foundation.border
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
import androidx.compose.foundation.layout.size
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
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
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
import com.ericedouard.life.ui.Panel
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.QuietNote
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.heading
import com.ericedouard.life.ui.isLargeText
import com.ericedouard.life.ui.small
import com.ericedouard.life.ui.title

/** What Life says: its Markdown and, between, its own blocks. `say` sends what he taps as his words, true once it is an ask;
 * null anywhere but under the latest answer: its people still show. `answer` answers its question; null once it waits no more. */
@Composable
fun AnswerParts(app: App, parts: List<AnswerPart>, say: ((String) -> Boolean)?, answer: ((String) -> Unit)? = null) = Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
    for (part in parts) when (part) {
        is AnswerPart.Words -> AnswerWords(app, part.markdown)
        is AnswerPart.Block -> when (val block = part.block) {
            is LifeBlock.Contact -> ContactBlock(block, app.toasts::say)
            is LifeBlock.Phrase -> PhraseBlock(block, app.toasts::say)
            is LifeBlock.Place -> PlaceBlock(block, app.toasts::say)
            is LifeBlock.Question -> QuestionBlock(block, answer)
            is LifeBlock.WhichPerson -> WhichPersonBlock(block, say)
            is LifeBlock.Visual -> SealedVisualBlock(app, block)
            is LifeBlock.Items -> ItemsBlock(app, block.refs)
            is LifeBlock.Pictures -> PicturesBlock(app, block.refs)
            is LifeBlock.Settings -> SettingsAnswerBlock(app, block, say)
        }
    }
}

/** One or several phone contacts he can call or copy. */
@Composable
private fun ContactBlock(block: LifeBlock.Contact, tell: (String) -> Unit) {
    val context = LocalContext.current
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        for (contact in block.contacts) Panel {
            Column(Modifier.semantics(mergeDescendants = true) {}, Arrangement.spacedBy(4.dp)) {
                BasicText(contact.name, style = heading(Brand.current.ink))
                BasicText(contact.number, style = body(Brand.current.muted))
            }
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                Pill("Call", primary = false) {
                    try {
                        context.startActivity(Intent(Intent.ACTION_DIAL, Uri.parse("tel:" + Uri.encode(contact.number))))
                    } catch (_: ActivityNotFoundException) {
                        tell("No phone app on this phone.")
                    }
                }
                CopyButton(contact.number, "Copy the number")
            }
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

/** A question's answers: plain single-choice uses equal pills; explained single-choice uses full-width one-tap cards
 * with a trailing chevron (no checkboxes); multi-choice (`several: true`) uses square checkboxes and an explicit sage
 * green Confirm button. Multi-question sets or answered questions stand as words. */
@Composable
private fun QuestionBlock(block: LifeBlock.Question, say: ((String) -> Unit)?) {
    val one = block.asked.singleOrNull()
    if (say == null || one == null) {
        block.words?.let { BasicText(it, style = body(Brand.current.ink)) }
        return
    }
    val brand = Brand.current
    val (likelier, others) = one.answers.partition { it.answer == one.recommended }
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        one.question?.let { BasicText(it, style = heading(brand.ink)) }
        when {
            one.isSeveral -> MultiChoiceQuestion(one, likelier + others, say)
            one.answers.any { it.why != null } -> {
                for (answer in likelier + others) {
                    SingleChoiceCard(answer, isRecommended = answer in likelier) { say(answer.answer) }
                }
            }
            else -> FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                for (answer in others + likelier) Pill(answer.answer, primary = answer in likelier) { say(answer.answer) }
            }
        }
    }
}

/** One-tap single-choice card with optional explanation and trailing chevron (zero checkboxes). */
@Composable
private fun SingleChoiceCard(answer: LifeBlock.Question.Answer, isRecommended: Boolean, onClick: () -> Unit) {
    val brand = Brand.current
    Row(
        Modifier.fillMaxWidth().clip(RoundedCornerShape(Brand.block)).background(brand.tint)
            .clickable(role = Role.Button, onClick = onClick).heightIn(min = 48.dp)
            .padding(horizontal = 14.dp, vertical = 12.dp),
        horizontalArrangement = Arrangement.spacedBy(12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                BasicText(answer.answer, Modifier.weight(1f, fill = false), style = heading(brand.ink))
                if (isRecommended) BasicText("Suggested", style = small(brand.ai))
            }
            answer.why?.let { BasicText(it, style = small(brand.muted)) }
        }
        Icon(
            painterResource(R.drawable.ic_back), contentDescription = null, tint = brand.muted,
            modifier = Modifier.size(14.dp).rotate(180f),
        )
    }
}

/** Multi-choice question with square checkboxes and an explicit sage green Confirm button. */
@Composable
private fun MultiChoiceQuestion(
    asked: LifeBlock.Question.Asked,
    ordered: List<LifeBlock.Question.Answer>,
    say: (String) -> Unit,
) {
    val brand = Brand.current
    var picked by rememberSaveable(asked.toString()) { mutableStateOf(emptyList<String>()) }
    val ticked = picked.toSet()
    BasicText("Pick one or more", style = small(brand.muted))
    for (answer in ordered) {
        val isOn = answer.answer in ticked
        val boxShape = RoundedCornerShape(6.dp)
        Row(
            Modifier.fillMaxWidth().clip(RoundedCornerShape(Brand.block))
                .background(if (isOn) brand.tint else brand.card)
                .clickable(role = Role.Checkbox) {
                    picked = if (isOn) picked - answer.answer else picked + answer.answer
                }
                .semantics { selected = isOn }.heightIn(min = 48.dp)
                .padding(horizontal = 14.dp, vertical = 12.dp),
            horizontalArrangement = Arrangement.spacedBy(12.dp),
            verticalAlignment = Alignment.Top,
        ) {
            Box(
                Modifier.padding(top = 1.dp).size(22.dp).clip(boxShape)
                    .then(if (isOn) Modifier.background(brand.ink) else Modifier.border(2.dp, brand.muted, boxShape)),
                contentAlignment = Alignment.Center,
            ) {
                if (isOn) Icon(painterResource(R.drawable.ic_tick), contentDescription = null, tint = brand.page, modifier = Modifier.size(14.dp))
            }
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                    BasicText(answer.answer, Modifier.weight(1f, fill = false), style = heading(brand.ink))
                    if (answer.answer == asked.recommended) BasicText("Suggested", style = small(brand.ai))
                }
                answer.why?.let { BasicText(it, style = small(brand.muted)) }
            }
        }
    }
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
        if (ticked.isEmpty()) {
            Pill("None of these", primary = false) { say("None of these") }
        } else {
            val label = if (ticked.size == 1) "Confirm" else "Confirm (${ticked.size})"
            Row(
                Modifier.clip(RoundedCornerShape(50)).background(brand.ok)
                    .clickable(role = Role.Button) { say(asked.words(ticked)) }
                    .heightIn(min = 48.dp).padding(horizontal = 18.dp, vertical = 12.dp),
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Icon(painterResource(R.drawable.ic_tick), contentDescription = null, tint = brand.page, modifier = Modifier.size(16.dp))
                BasicText(
                    label,
                    style = TextStyle(fontWeight = FontWeight.SemiBold, fontSize = 16.sp, color = brand.page),
                )
            }
        }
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
