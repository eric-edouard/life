package com.ericedouard.life.cards

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.ericedouard.life.answers.Draft
import com.ericedouard.life.answers.NetworkName
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.dashedOutline
import com.ericedouard.life.ui.heading
import com.ericedouard.life.ui.small
import com.ericedouard.life.ui.title

/** The draft's fields `DraftBlock` draws, verbatim. A draft holding any other that goes out (files, mentions, several
 * messages, a field added later) offers no send here (`RequestForOwner.canSend`): add one only with its drawing. */
val DRAWN_DRAFT_FIELDS = setOf(
    "channel", "to", "from", "cc", "subject", "text", "reaction", "replacesMessage", "quoted", "quoted.sender", "quoted.subject", "quoted.text", "quoted.file",
)

/** A draft in its dashed outline, every field that goes out drawn as it goes: who from, to, cc, the subject, the
 * message it replies to, the words or the reaction. The translation is marked as never sent. */
@Composable
fun DraftBlock(draft: Draft) {
    val brand = Brand.current
    Column(
        Modifier.fillMaxWidth().dashedOutline(brand.muted).padding(12.dp),
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        listOfNotNull(draft.to, draft.channel?.let(NetworkName::of)).takeIf { it.isNotEmpty() }?.let {
            BasicText(it.joinToString(" · "), style = small(brand.muted))
        }
        draft.from?.let { BasicText("From $it", style = small(brand.muted)) }
        draft.cc?.let { BasicText("Cc $it", style = small(brand.muted)) }
        draft.subject?.let { BasicText(it, style = heading(brand.ink)) }
        draft.quoted?.let { quoted ->
            val subject = quoted.subject?.let { " ($it)" }.orEmpty()
            BasicText(
                "${if (draft.replacesMessage != null) "Original message from" else if (draft.reaction != null) "Reaction to" else "Reply to"} ${quoted.sender}$subject: \"${quoted.text.ifEmpty { quoted.file?.name.orEmpty() }}\"",
                style = small(brand.muted),
            )
        }
        draft.text?.let { BasicText(it, style = body(brand.ink)) }
        draft.reaction?.let { BasicText(it, style = title(brand.ink)) }
        draft.translation?.let { BasicText("Translation, not sent: $it", style = small(brand.muted)) }
        draft.sendBlocked?.let { BasicText(it, style = small(brand.flag)) }
    }
}
