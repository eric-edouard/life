package com.ericedouard.life.thread

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.unit.dp
import com.ericedouard.life.cards.RequestCard
import com.ericedouard.life.connector.ThreadItem
import com.ericedouard.life.pairing.Half
import com.ericedouard.life.pairing.PairingStatus
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.small
import com.ericedouard.life.ui.title

/** The thread, newest at the bottom, with the ask field under it. Not paired with Life, or its pairing unread: one line and the way to pair. */
@Composable
fun ThreadScreen(model: ThreadModel, pairing: PairingStatus, openPairing: () -> Unit, modifier: Modifier = Modifier) {
    val brand = Brand.current
    Column(modifier) {
        if (pairing.life == null) {
            val isUnread = Half.Life in pairing.unread
            Column(
                Modifier.weight(1f).fillMaxWidth().padding(24.dp),
                verticalArrangement = Arrangement.spacedBy(16.dp, Alignment.CenterVertically),
            ) {
                BasicText(if (isUnread) PairingStatus.UNREAD else "Pair this phone with Life to see your thread.", style = body(brand.ink))
                Pill(if (isUnread) "Pair again" else "Pair with Life", primary = !isUnread, Modifier.fillMaxWidth(), onClick = openPairing)
            }
            return
        }
        val items = model.page?.items.orEmpty().sortedBy { it.at }
        LazyColumn(
            Modifier.weight(1f).fillMaxWidth(),
            reverseLayout = true,
            contentPadding = PaddingValues(horizontal = 20.dp, vertical = 12.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            model.asking?.let { asking -> item(key = "asking") { Asking(asking) } }
            items(items.reversed(), key = { it.key }) { item ->
                when (item) {
                    is ThreadItem.Entry -> Entry(item)
                    is ThreadItem.OwnerRequest -> RequestCard(item.item, model.answers)
                }
            }
            model.page?.opening?.let { opening ->
                val greeting = opening.greeting.takeIf { it.isNotEmpty() }
                val subtitle = opening.subtitle?.takeIf { it.isNotEmpty() }
                if (greeting != null || subtitle != null) {
                    item(key = "greeting") {
                        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            greeting?.let { BasicText(it, style = title(brand.ink)) }
                            subtitle?.let { BasicText(it, style = body(brand.muted)) }
                        }
                    }
                }
            }
        }
        model.problem?.let { BasicText(it, Modifier.padding(horizontal = 20.dp), style = small(brand.flag)) }
        AskField(enabled = model.asking.let { it == null || it.failure != null }, onSend = model::ask)
    }
}

private val ThreadItem.key: String
    get() = when (this) {
        is ThreadItem.Entry -> "entry-$id"
        is ThreadItem.OwnerRequest -> "ask-${item.ref}"
    }

/** His words in a quiet bubble on the right; Life's answer plain on the left. */
@Composable
private fun Entry(entry: ThreadItem.Entry) {
    val brand = Brand.current
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        entry.words?.let { Bubble(it) }
        when {
            entry.answer != null -> BasicText(entry.answer, style = body(brand.ink))
            entry.error != null -> BasicText(entry.error, style = body(brand.flag))
            else -> BasicText("Life is on it…", style = body(brand.muted))
        }
    }
}

@Composable
private fun Asking(asking: ThreadModel.Asking) {
    val brand = Brand.current
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Bubble(asking.words)
        BasicText(asking.failure ?: asking.line, style = body(if (asking.failure != null) brand.flag else brand.muted))
    }
}

@Composable
private fun Bubble(words: String) {
    val brand = Brand.current
    Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.CenterEnd) {
        BasicText(
            words,
            Modifier.widthIn(max = 300.dp).background(brand.tint, RoundedCornerShape(Brand.block)).padding(12.dp),
            style = body(brand.ink),
        )
    }
}

/** The ask field: his words to Life, sent with the button or not at all. */
@Composable
private fun AskField(enabled: Boolean, onSend: (String) -> Unit) {
    val brand = Brand.current
    var words by remember { mutableStateOf("") }
    Row(
        Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 10.dp)
            .background(brand.tint, RoundedCornerShape(50)).padding(start = 18.dp, end = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(Modifier.weight(1f).padding(vertical = 14.dp)) {
            if (words.isEmpty()) BasicText("Ask Life", style = body(brand.muted))
            BasicTextField(words, { words = it }, Modifier.fillMaxWidth(), textStyle = body(brand.ink), cursorBrush = SolidColor(brand.ink))
        }
        if (words.isNotBlank() && enabled) {
            Pill("Send", primary = true) {
                onSend(words.trim())
                words = ""
            }
        }
    }
}
