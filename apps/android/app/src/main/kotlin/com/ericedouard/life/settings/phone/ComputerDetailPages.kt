package com.ericedouard.life.settings.phone

import com.ericedouard.life.settings.ComputerSleep
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.ericedouard.life.settings.SettingSave
import com.ericedouard.life.settings.SettingsMap
import com.ericedouard.life.settings.SettingsModel
import com.ericedouard.life.settings.inset
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.heading
import com.ericedouard.life.ui.small
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonPrimitive

/** His choice of when the computer sleeps, on its way: it stands for two switches, so one goes at a time and a tap on
 * another meanwhile does nothing. In the app's scope: leaving the page never leaves it half done. */
class SleepChoices(private val model: SettingsModel, private val scope: CoroutineScope) {
    var pending by mutableStateOf<ComputerSleep.Choice?>(null)
        private set

    fun choose(choice: ComputerSleep.Choice) {
        val view = model.view ?: return
        val never = view.setting(SettingsMap.NEVER_SLEEP) ?: return
        if (pending != null || choice == ComputerSleep.of(view, model::shown).choice) return
        val isNever = JsonPrimitive(choice == ComputerSleep.Choice.Never)
        fun send(confirmed: Boolean) {
            pending = choice
            val picks = model.picksOf(SettingsMap.KEEP_AWAKE)
            scope.launch {
                try {
                    if (model.shown(never) != isNever && model.sent(never, isNever, confirmed) != SettingSave.Saved) return@launch
                    if (choice == ComputerSleep.Choice.Never) return@launch
                    // From the read after the first change, of the same Life. His own tap on this switch meanwhile stands.
                    val keep = model.view?.setting(SettingsMap.KEEP_AWAKE)?.takeIf { it.readFrom == never.readFrom } ?: return@launch
                    val isKept = JsonPrimitive(choice == ComputerSleep.Choice.WhenIdle)
                    if (model.picksOf(keep.key) == picks && model.shown(keep) != isKept) model.sent(keep, isKept, confirmed = false)
                } finally {
                    pending = null
                }
            }
        }
        if (model.shown(never) == isNever) send(confirmed = false) else model.asking(never, isNever, ::send)
    }
}

/** A made-up day in 24 bars, the hours asleep low and grey. */
@Composable
internal fun DayExample(choice: ComputerSleep.Choice) {
    val brand = Brand.current
    Column(Modifier.inset.padding(vertical = 16.dp), Arrangement.spacedBy(8.dp)) {
        BasicText("Example", style = small(brand.muted))
        BasicText("Available ${24 - choice.asleep.size} of 24 hours", style = heading(brand.ink))
        Row(Modifier.fillMaxWidth().height(56.dp), Arrangement.spacedBy(3.dp), Alignment.Bottom) {
            repeat(24) { hour ->
                val isAsleep = hour in choice.asleep
                Box(
                    Modifier.weight(1f).height(if (isAsleep) 8.dp else 56.dp)
                        .background(if (isAsleep) brand.tint else brand.ink, RoundedCornerShape(3.dp)),
                )
            }
        }
        Row(Modifier.fillMaxWidth(), Arrangement.SpaceBetween) {
            listOf("Midnight", "Noon", "Midnight").forEach { BasicText(it, style = small(brand.muted)) }
        }
        if (choice != ComputerSleep.Choice.Never) {
            BasicText("While asleep, Life can’t listen, answer or remind you.", style = small(brand.muted))
        }
    }
}
