package com.ericedouard.life.thread

import androidx.compose.animation.animateContentSize
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.ericedouard.life.R
import com.ericedouard.life.settings.SettingsPath
import com.ericedouard.life.settings.lives.DirectAnswer
import com.ericedouard.life.settings.lives.LifeFace
import com.ericedouard.life.settings.lives.LivesScene
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.MIN_TOUCH_TARGET_DP
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.small
import java.time.Instant

/** An answer Life gave someone's Life by itself, as one quiet line of the thread: it opens in place to what was asked and
 * what Life said (the iPhone's `DirectAnswerRow`). */
@Composable
internal fun DirectAnswerRow(scene: LivesScene, answer: DirectAnswer, at: Instant) {
    val brand = Brand.current
    var isOpen by rememberSaveable { mutableStateOf(false) }
    val turn by animateFloatAsState(if (isOpen) 180f else 0f, label = "fold")
    LaunchedEffect(Unit) { if (scene.model.lives == null) scene.model.refresh() }
    val life = answer.peerId?.let { scene.model.lives?.get(it) }
        ?: if (answer.peerId == null) scene.model.lives?.peers?.firstOrNull { it.name == answer.name } else null
    val shownName = life?.name ?: answer.name
    Column(Modifier.fillMaxWidth().animateContentSize()) {
        Row(
            Modifier.fillMaxWidth().clickable(role = Role.Button) { isOpen = !isOpen }
                .semantics { stateDescription = if (isOpen) "Expanded" else "Collapsed" }
                .heightIn(min = MIN_TOUCH_TARGET_DP.dp),
            Arrangement.spacedBy(12.dp), Alignment.CenterVertically,
        ) {
            LifeFace(scene, shownName, scene.person(life), 28.dp)
            BasicText("Answered ${shownName}’s Life", Modifier.weight(1f, fill = false), style = small(brand.muted).copy(fontWeight = FontWeight.Medium))
            Icon(painterResource(R.drawable.ic_chevron_down), contentDescription = null, Modifier.size(14.dp).rotate(turn), tint = brand.muted)
        }
        if (isOpen) {
            Column(Modifier.padding(start = 40.dp, bottom = 8.dp), Arrangement.spacedBy(12.dp)) {
                SelectionContainer {
                    Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                        answer.asked?.let {
                            Column {
                                BasicText("“$it”", style = body(brand.muted))
                                BasicText("${shownName}’s Life, ${scene.clock(at)}", style = small(brand.muted))
                            }
                        }
                        BasicText(answer.replied, style = body(brand.ink))
                    }
                }
                if (life != null) Pill("Shared too much?", primary = false) { scene.open(SettingsPath.ConnectedLife(life.endpointId)) }
            }
        }
    }
}
