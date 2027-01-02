package com.ericedouard.life.ui

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.wrapContentWidth
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.unit.dp

/** A question and its answer as the thread draws them, with nothing to tap: Settings' example of his text and spacing. */
@Composable
internal fun ExampleTurn(question: String, answer: String) {
    val design = LocalDesign.current
    val style = body(Brand.current.ink).sized(
        design[DesignBasic.OwnerSize],
        design[DesignBasic.OwnerLineSpacing],
        design[DesignBasic.OwnerWeight],
    )
    Column(verticalArrangement = Arrangement.spacedBy(design[DesignBasic.SpeakerGap].dp)) {
        BasicText(
            question,
            Modifier.fillMaxWidth().padding(start = design[DesignBasic.OwnerInset].dp).wrapContentWidth(Alignment.End)
                .clip(RoundedCornerShape(Brand.block)).background(Brand.current.tint)
                .padding(horizontal = design[DesignBasic.OwnerHorizontalPadding].dp, vertical = design[DesignBasic.OwnerVerticalPadding].dp),
            style = style,
        )
        MarkdownWords(answer, isAnswer = true, isLive = true)
    }
}

/** Shares an answer's plain words via Android's share sheet (row A259). */
internal fun shareAnswerText(context: Context, words: String): Boolean {
    if (words.isBlank()) return false
    val intent = Intent(Intent.ACTION_SEND).apply {
        type = "text/plain"
        putExtra(Intent.EXTRA_TEXT, words)
    }
    return try {
        context.startActivity(Intent.createChooser(intent, null))
        true
    } catch (_: ActivityNotFoundException) {
        false
    }
}
