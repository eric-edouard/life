package com.ericedouard.life.messaging

import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Text
import androidx.compose.material3.minimumInteractiveComponentSize
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.ericedouard.life.R
import com.ericedouard.life.answers.DraftEdit
import com.ericedouard.life.answers.DraftEditStore
import com.ericedouard.life.answers.NetworkName
import com.ericedouard.life.answers.RequestThreadItem
import com.ericedouard.life.answers.canRevise
import com.ericedouard.life.dictation.DictationHost
import com.ericedouard.life.files.ThreadFile
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.QuietChip
import com.ericedouard.life.ui.chatColours
import com.ericedouard.life.ui.isLargeText
import com.ericedouard.life.ui.small

/** The trailing sparkle (draft reply) or send button + network picker menu of [ChatComposer]. */
@OptIn(ExperimentalFoundationApi::class)
@Composable
internal fun ChatComposerActionButton(
    showSparkle: Boolean,
    canDraft: Boolean,
    onDraftReply: () -> Unit,
    choices: List<ChatRef>,
    into: ChatRef?,
    isWritingHere: Boolean,
    isDictatingHere: Boolean,
    isSendReady: Boolean,
    menuOpen: Boolean,
    onMenuOpenChange: (Boolean) -> Unit,
    onSendDictation: () -> Unit,
    onSendTyped: () -> Unit,
    onPickNetwork: (ChatRef) -> Unit,
) {
    val brand = Brand.current
    if (showSparkle) {
        Box(
            Modifier
                .clip(CircleShape)
                .background(if (canDraft) brand.ink else brand.tint)
                .combinedClickable(enabled = canDraft, onClick = onDraftReply)
                .padding(10.dp)
                .alpha(if (canDraft) 1f else 0.45f)
                .semantics { contentDescription = DraftReplyAsk.WORDS },
            contentAlignment = Alignment.Center,
        ) {
            Icon(
                painterResource(R.drawable.ic_sparkle),
                contentDescription = null,
                modifier = Modifier.size(18.dp),
                tint = if (canDraft) brand.page else brand.muted,
            )
        }
    } else {
        Box {
            val badge = if (choices.size > 1 && into != null) NetworkName.of(into.source) else null
            val sendDescription = if (badge != null) "Send on $badge" else "Send"
            // The network his words go on: a message of his, never a change to a draft.
            val colours = chatColours(into?.source.orEmpty())
            val canTapSend = !isWritingHere && (isDictatingHere || isSendReady)
            Row(
                Modifier
                    .clip(CircleShape)
                    .then(if (canTapSend) Modifier.background(colours.sent) else Modifier.background(brand.tint))
                    .combinedClickable(
                        onClick = {
                            if (isDictatingHere) onSendDictation()
                            else if (isSendReady && !isWritingHere) onSendTyped()
                        },
                        onLongClick = { if (choices.size > 1) onMenuOpenChange(true) },
                        onLongClickLabel = if (choices.size > 1) "Choose network" else null,
                    )
                    .padding(horizontal = if (badge != null) 12.dp else 10.dp, vertical = 10.dp)
                    .alpha(if (canTapSend) 1f else 0.55f)
                    .semantics { contentDescription = sendDescription },
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                if (badge != null) {
                    BasicText(
                        badge,
                        style = small(if (canTapSend) colours.text else brand.muted),
                        maxLines = 1,
                    )
                }
                Icon(
                    painterResource(R.drawable.ic_send),
                    contentDescription = null,
                    modifier = Modifier.size(18.dp),
                    tint = if (canTapSend) colours.text else brand.muted,
                )
            }

            DropdownMenu(expanded = menuOpen, onDismissRequest = { onMenuOpenChange(false) }) {
                choices.forEach { option ->
                    val isSelected = option == into
                    DropdownMenuItem(
                        text = { Text(NetworkName.of(option.source) + if (isSelected) " ✓" else "") },
                        onClick = {
                            onMenuOpenChange(false)
                            onPickNetwork(option)
                        },
                    )
                }
            }
        }
    }
}

/** The draft he changes in this chat's composer, over whatever version its page or card shows now. */
@Composable
internal fun DraftEditor(
    edits: DraftEditStore,
    dictationHost: DictationHost,
    ask: RequestThreadItem?,
    model: ChatPageModel,
    handEdit: DraftEdit?,
    changingRef: String?,
    isOutOfReach: Boolean,
    onCommitDraftEdit: (() -> Unit) -> Unit,
    onChange: (ref: String, cardVersion: String, words: String, isQuick: Boolean) -> Unit,
    onSaved: () -> Unit,
) {
    if (handEdit != null) {
        DraftEditorField(
            DraftEditKind.ByHand,
            label = if (handEdit.bubbleCount > 1) "Editing message ${handEdit.bubble + 1} of ${handEdit.bubbleCount}" else "Editing draft",
            words = edits.activeWords(),
            onWordsChange = edits::setWords,
            canGo = !isOutOfReach && edits.captureSubmission()?.isComplete == true,
            onGo = { if (edits.isEditing(handEdit.ref)) onCommitDraftEdit(onSaved) },
            onClose = edits::undoBubble,
            dictationHost = dictationHost,
            dictationTarget = "draft-edit:${handEdit.ref}:${handEdit.bubble}",
            note = "Saving needs your computer.".takeIf { isOutOfReach },
        )
        return
    }
    val ref = changingRef ?: return
    val shown = model.drafts.firstOrNull { it.requestForOwner == ref }
    val card = ask?.card
    val version = if (ask == null) shown?.cardVersion else card?.cardVersion
    val canChange = !isOutOfReach && version != null && (if (ask == null) shown?.canRevise else card?.canRevise) == true
    val words = edits.changeWords(ref)
    DraftEditorField(
        DraftEditKind.ByWords,
        label = "Life changes the draft",
        words = words,
        onWordsChange = { edits.setChangeWords(ref, it) },
        canGo = canChange && words.isNotBlank(),
        onGo = { if (edits.changingRef == ref && version != null) onChange(ref, version, words, false) },
        onClose = { edits.closeChange() },
        dictationHost = dictationHost,
        dictationTarget = "draft-revise:$ref",
        edits = (if (ask == null) shown?.edits else card?.edits).orEmpty(),
        onQuickEdit = { if (canChange && edits.changingRef == ref && version != null) onChange(ref, version, it, true) },
        note = "Changing it needs your computer.".takeIf { isOutOfReach },
    )
}

/** What the composer says about itself, in Messaging and the side chat. */
@Composable
internal fun ComposerNoticeBanner(
    title: String,
    subtitle: String?,
    isWarning: Boolean,
    onDismiss: (() -> Unit)?,
    action: Pair<String, () -> Unit>? = null,
) {
    val brand = Brand.current
    Row(
        Modifier.fillMaxWidth().background(brand.card, RoundedCornerShape(14.dp))
            .padding(start = 12.dp, end = if (onDismiss != null) 4.dp else 12.dp, top = 8.dp, bottom = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Column(
            Modifier.weight(1f).let { if (isWarning) it.semantics { liveRegion = LiveRegionMode.Polite } else it },
            verticalArrangement = Arrangement.spacedBy(2.dp),
        ) {
            BasicText(title, style = small(if (isWarning) brand.flag else brand.ink))
            subtitle?.let { BasicText(it, style = small(brand.muted)) }
        }
        action?.let { (label, act) -> Pill(label, primary = false, onClick = act) }
        onDismiss?.let { dismiss ->
            IconButton(onClick = dismiss, modifier = Modifier.size(48.dp)) {
                Icon(painterResource(R.drawable.ic_close), contentDescription = "Dismiss", modifier = Modifier.size(16.dp), tint = brand.muted)
            }
        }
    }
}

/**
 * What his next words answer or change, with the way out of it: the one card for a reply, his sent message and a draft
 * (`FieldBar` on iPhone). [fill] tells it from the field it stands in; [edits] are a draft's quick changes, one tap each.
 */
@Composable
internal fun TargetBar(
    label: String,
    preview: String = "",
    cancelLabel: String = "Cancel",
    fill: Color = Brand.current.card,
    edits: List<String> = emptyList(),
    areEditsOn: Boolean = true,
    onQuickEdit: (String) -> Unit = {},
    onCancel: () -> Unit,
) {
    val brand = Brand.current
    val areEditsBeside = edits.isNotEmpty() && !isLargeText
    val chips: @Composable (Modifier) -> Unit = { modifier ->
        Row(modifier.horizontalScroll(rememberScrollState()), Arrangement.spacedBy(6.dp, Alignment.End)) {
            edits.forEach { edit ->
                QuietChip(edit, Modifier.minimumInteractiveComponentSize(), areEditsOn, fill = brand.tint) { onQuickEdit(edit) }
            }
        }
    }
    Column(Modifier.fillMaxWidth().background(fill, RoundedCornerShape(14.dp)).padding(start = 12.dp, end = 4.dp, top = 6.dp, bottom = 6.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Column((if (areEditsBeside) Modifier else Modifier.weight(1f)).padding(end = 8.dp).semantics { liveRegion = LiveRegionMode.Polite }) {
                BasicText(label, style = small(brand.ink), maxLines = if (isLargeText) 2 else 1, overflow = TextOverflow.Ellipsis)
                if (preview.isNotBlank()) {
                    BasicText(preview, style = small(brand.muted), maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
            }
            if (areEditsBeside) chips(Modifier.weight(1f))
            IconButton(onClick = onCancel, modifier = Modifier.size(48.dp)) {
                Icon(painterResource(R.drawable.ic_close), cancelLabel, Modifier.size(16.dp), tint = brand.muted)
            }
        }
        if (edits.isNotEmpty() && !areEditsBeside) chips(Modifier)
    }
}

@Composable
internal fun ReturnedFilesRow(files: List<ThreadFile>, onRemove: (ThreadFile) -> Unit) {
    val brand = Brand.current
    Row(
        Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        for (file in files) {
            Row(
                Modifier.background(brand.card, RoundedCornerShape(14.dp))
                    .padding(start = 10.dp, end = 2.dp, top = 4.dp, bottom = 4.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                BasicText(file.name, style = small(brand.ink), maxLines = 1, overflow = TextOverflow.Ellipsis)
                IconButton(onClick = { onRemove(file) }, modifier = Modifier.size(48.dp)) {
                    Icon(
                        painterResource(R.drawable.ic_close),
                        contentDescription = "Remove ${file.name}",
                        modifier = Modifier.size(14.dp),
                        tint = brand.muted,
                    )
                }
            }
        }
    }
}
