package com.ericedouard.life.pendant

import android.animation.ValueAnimator
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameMillis
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.ericedouard.life.pendant.PendantLight.Colour
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.ericedouard.life.App
import com.ericedouard.life.shell.Page
import com.ericedouard.life.shell.PageFrame
import com.ericedouard.life.shell.ScrollingColumn
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Panel
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.SectionHeading
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.small

/** Every light the pendant shows and what it means, closed until he asks; both models' while `kind` isn't known. */
@Composable
fun LightGuide(kind: PendantKind?) {
    var isOpen by rememberSaveable { mutableStateOf(false) }
    Pill(if (isOpen) "Hide the lights" else LIGHT_GUIDE_TITLE, primary = false) { isOpen = !isOpen }
    if (isOpen) Lights(kind)
}

/** The same lights, on a page of their own. */
data object LightGuidePage : Page {
    @Composable override fun Content(app: App) {
        val chosen by app.store.pendant.chosen.collectAsStateWithLifecycle()
        PageFrame(app, LIGHT_GUIDE_TITLE) { padding ->
            // A pendant another phone holds: this one doesn't know its model.
            ScrollingColumn(padding) { Lights(if (chosen != null) app.store.pendant.kind else null) }
        }
    }
}

internal const val LIGHT_GUIDE_TITLE = "What its light means"

@Composable
private fun Lights(kind: PendantKind?) {
    // One clock for all, still when he turned animations off.
    val at by produceState<Long?>(null) {
        if (ValueAnimator.areAnimatorsEnabled()) while (true) withFrameMillis { value = it }
    }
    for (shown in kind?.let(::listOf) ?: PendantKind.entries) {
        val (problems, usual) = PendantLight.all(shown).partition { it.isProblem }
        if (kind == null) SectionHeading(shown.label)
        Panel { usual.forEach { Light(it) { at } } }
        SectionHeading("When something’s wrong")
        Panel { problems.forEach { Light(it) { at } } }
    }
}

@Composable
private fun Light(light: PendantLight, at: () -> Long?) {
    val brand = Brand.current
    Row(Modifier.fillMaxWidth().semantics(mergeDescendants = true) {}, Arrangement.spacedBy(14.dp)) {
        Lamp(light, at)
        Column(Modifier.weight(1f), Arrangement.spacedBy(2.dp)) {
            BasicText(light.looks, style = body(brand.ink))
            BasicText(light.means, style = small(brand.muted))
            light.todo?.let { BasicText(it, style = small(brand.ink)) }
        }
    }
}

/** Apart, so a frame draws the lamp again and not its words. */
@Composable
private fun Lamp(light: PendantLight, at: () -> Long?) {
    val lit by remember(light) { derivedStateOf { light.lit(at()) } }
    Box(Modifier.padding(top = 4.dp).size(16.dp).background(lit?.shown ?: Brand.current.tint, CircleShape))
}

/** The lamp's own colours, not the brand's. */
internal val Colour.shown: Color
    get() = when (this) {
        Colour.Red -> Color(0xFFFF453A)
        Colour.Green -> Color(0xFF30D158)
        Colour.Blue -> Color(0xFF0A84FF)
        Colour.Purple -> Color(0xFFBF5AF2)
        Colour.White -> Color(0xFFFFFFFF)
        Colour.Orange -> Color(0xFFFF9F0A)
    }
