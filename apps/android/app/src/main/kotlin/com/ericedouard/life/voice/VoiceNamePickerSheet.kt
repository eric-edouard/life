package com.ericedouard.life.voice

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.ericedouard.life.answers.MAX_EVERYONE_SHOWN
import com.ericedouard.life.answers.Party
import com.ericedouard.life.answers.RequestForOwner
import com.ericedouard.life.answers.TypedName
import com.ericedouard.life.answers.namingPeople
import com.ericedouard.life.answers.partyDisambiguationLine
import com.ericedouard.life.answers.typedName
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Face
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.heading
import com.ericedouard.life.ui.small
import kotlinx.coroutines.delay

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun VoiceNamePickerSheet(
    card: RequestForOwner,
    everyone: List<Party>,
    wantPictures: suspend (List<String>) -> Unit,
    pictureOf: (String) -> ImageBitmap?,
    onLoadPeople: suspend () -> Unit,
    onPick: (Party) -> Unit,
    onCreate: (String) -> Unit,
    onDismiss: () -> Unit,
) {
    val brand = Brand.current
    val focusRequester = remember { FocusRequester() }
    var query by remember(card.ref) { mutableStateOf("") }
    LaunchedEffect(card.ref) { onLoadPeople() }
    LaunchedEffect(Unit) {
        delay(100)
        runCatching { focusRequester.requestFocus() }
    }

    val choices = remember(card, everyone, query) { namingPeople(card, everyone, query) }
    val others = remember(choices) { choices.others.take(MAX_EVERYONE_SHOWN) }
    val visible = remember(choices, others) { choices.suggested + others }

    LaunchedEffect(visible) {
        val ids = visible.mapNotNull { it.picture?.id }
        if (ids.isNotEmpty()) wantPictures(ids)
    }

    fun submitQuery() {
        when (val resolved = typedName(card, everyone, query)) {
            is TypedName.Person -> onPick(resolved.party)
            is TypedName.New -> onCreate(resolved.name)
            null -> Unit
        }
    }

    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = false),
        containerColor = brand.page,
    ) {
        Column(
            Modifier
                .fillMaxWidth()
                .navigationBarsPadding()
                .imePadding()
                .padding(horizontal = 20.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            BasicText("Who is this?", style = heading(brand.ink))
            Row(
                Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(20.dp))
                    .background(brand.card)
                    .padding(start = 16.dp, end = 8.dp, top = 10.dp, bottom = 10.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Box(Modifier.weight(1f), contentAlignment = Alignment.CenterStart) {
                    if (query.isEmpty()) {
                        BasicText("Search people or type a new name", style = body(brand.muted))
                    }
                    BasicTextField(
                        value = query,
                        onValueChange = { query = it },
                        singleLine = true,
                        textStyle = body(brand.ink),
                        cursorBrush = SolidColor(brand.ink),
                        keyboardOptions = KeyboardOptions(
                            capitalization = KeyboardCapitalization.Words,
                            imeAction = ImeAction.Done,
                        ),
                        keyboardActions = KeyboardActions(onDone = { submitQuery() }),
                        modifier = Modifier.fillMaxWidth().focusRequester(focusRequester),
                    )
                }
                if (query.isNotEmpty()) {
                    Box(
                        Modifier
                            .size(28.dp)
                            .clip(CircleShape)
                            .background(brand.tint)
                            .clickable(role = Role.Button) { query = "" }
                            .semantics { contentDescription = "Clear" },
                        contentAlignment = Alignment.Center,
                    ) {
                        BasicText("×", style = body(brand.muted))
                    }
                }
            }

            LazyColumn(
                Modifier.fillMaxWidth().heightIn(max = 380.dp),
                contentPadding = PaddingValues(bottom = 20.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                choices.newName?.let { name ->
                    item(key = "new:$name") {
                        VoicePickerRow(
                            name = name,
                            note = "new person",
                            isOrganization = false,
                            picture = null,
                            onClick = { onCreate(name) },
                        )
                    }
                }
                if (choices.suggested.isNotEmpty()) {
                    item(key = "hdr:suggested") {
                        BasicText("Suggested", style = small(brand.muted), modifier = Modifier.padding(top = 4.dp))
                    }
                    items(choices.suggested, key = { "s:${it.ref}" }) { party ->
                        VoicePickerRow(
                            name = if (party.isOwner) "It’s me" else party.name,
                            avatarName = party.name,
                            note = partyDisambiguationLine(party, visible),
                            isOrganization = party.kind == Party.Kind.ORGANIZATION,
                            picture = party.picture?.id?.let(pictureOf),
                            onClick = { onPick(party) },
                        )
                    }
                }
                if (others.isNotEmpty()) {
                    if (choices.suggested.isNotEmpty()) {
                        item(key = "hdr:everyone") {
                            BasicText("Everyone", style = small(brand.muted), modifier = Modifier.padding(top = 4.dp))
                        }
                    }
                    items(others, key = { "e:${it.ref}" }) { party ->
                        VoicePickerRow(
                            name = party.name,
                            note = partyDisambiguationLine(party, visible),
                            isOrganization = party.kind == Party.Kind.ORGANIZATION,
                            picture = party.picture?.id?.let(pictureOf),
                            onClick = { onPick(party) },
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun VoicePickerRow(
    name: String,
    avatarName: String = name,
    note: String?,
    isOrganization: Boolean,
    picture: ImageBitmap?,
    onClick: () -> Unit,
) {
    val brand = Brand.current
    Row(
        Modifier
            .fillMaxWidth()
            .heightIn(min = 48.dp)
            .clip(RoundedCornerShape(24.dp))
            .background(brand.tint)
            .clickable(role = Role.Button, onClick = onClick)
            .padding(horizontal = 12.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Face(avatarName, isOrganization, picture, 32.dp)
        BasicText(
            name,
            style = body(brand.ink),
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f),
        )
        if (note != null) {
            BasicText(note, style = small(brand.muted), maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
    }
}
