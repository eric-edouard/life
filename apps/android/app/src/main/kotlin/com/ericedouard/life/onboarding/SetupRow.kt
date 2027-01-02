package com.ericedouard.life.onboarding

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.unit.dp
import com.ericedouard.life.settings.SetupProgress
import com.ericedouard.life.thread.ThreadModel
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.heading
import com.ericedouard.life.ui.small

/** The screen his words come from while the interview's question shows: Life then takes them as its answer
 * (`SETUP_INTERVIEW`, `main-session-prompt.ts`). */
const val INTERVIEW_TAB = "setup interview"

/** What setup still has to ask, in Settings. Not while setup is open: it comes back by itself once the pairing link before it is answered. */
@Composable
fun SetupRow(setup: Setup, needsUnlockPassword: Boolean) {
    val left = setup.left.size + if (needsUnlockPassword) 1 else 0
    if (left == 0 || setup.isShowing) return
    val brand = Brand.current
    Column(
        Modifier.fillMaxWidth().clip(RoundedCornerShape(Brand.block)).background(brand.card)
            .clickable(onClickLabel = "Open", onClick = setup::reopen).padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        BasicText("Set up your phone", style = heading(brand.ink))
        BasicText(SetupProgress.phoneWords(left), style = small(brand.muted))
    }
}

/** On a thread Life says is empty, or under earlier words when he asked for it from Settings (B39). */
fun Setup.isInterviewing(thread: ThreadModel) =
    !record.isInterviewDone && thread.pagesRead > 0 && thread.page != null &&
        (thread.timeline.lines.isEmpty() || isInterviewAsked)

/** Life's first question, on a thread with nothing in it yet: he answers it in the field below. */
@Composable
fun Interview(later: () -> Unit) {
    val brand = Brand.current
    Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
        BasicText(
            "Tell me who matters most right now, what you’re working on, and one thing you’d love off your plate today.",
            style = body(brand.ink),
        )
        BasicText("Write it below. I’ll remember and help.", style = heading(brand.ink))
        Pill("Later", primary = false, onClick = later)
    }
}
