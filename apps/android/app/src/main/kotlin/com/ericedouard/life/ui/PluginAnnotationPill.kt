package com.ericedouard.life.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.launch
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject

/** A quiet, read-only annotation attached to an entity by an owner-installed plugin. */
@Serializable
data class PluginAnnotation(
    val pluginId: String,
    val label: String,
    val tone: String = "neutral",
    val symbol: String? = null,
    val detail: String? = null,
    val action: Action? = null,
) {
    /** Optional 1-tap action that proposes an approval card via `POST /plugins/propose-action`. */
    @Serializable
    data class Action(
        val action: String,
        val label: String,
        val params: JsonObject? = null,
    )
}

/** One quiet capsule pill for a plugin annotation; tapping opens its detail sheet. */
@Composable
fun PluginAnnotationPill(
    annotation: PluginAnnotation,
    symbolDrawable: (String?) -> Int? = { null },
    onTap: (PluginAnnotation) -> Unit,
) {
    val brand = Brand.current
    val (fg, bg) = when (annotation.tone) {
        "info" -> brand.ai to brand.ai.copy(alpha = 0.14f)
        "caution" -> brand.flag to brand.flag.copy(alpha = 0.12f)
        "warning" -> brand.flag to brand.flag.copy(alpha = 0.18f)
        else -> brand.muted to brand.wash
    }
    val iconRes = symbolDrawable(annotation.symbol)
    Row(
        Modifier
            .clip(CircleShape)
            .background(bg)
            .clickable(role = Role.Button, onClickLabel = annotation.label) { onTap(annotation) }
            .padding(horizontal = 8.dp, vertical = 3.dp),
        horizontalArrangement = Arrangement.spacedBy(4.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (iconRes != null) {
            Icon(
                painter = painterResource(iconRes),
                contentDescription = null,
                modifier = Modifier.size(12.dp),
                tint = fg,
            )
        }
        BasicText(
            annotation.label,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            style = small(fg),
        )
    }
}

/** Horizontal scrolling row of plugin annotation pills shared across messages, chats, drafts, people, and matters. */
@Composable
fun PluginAnnotationPills(
    annotations: List<PluginAnnotation>,
    symbolDrawable: (String?) -> Int? = { null },
    modifier: Modifier = Modifier,
    onTap: (PluginAnnotation) -> Unit,
) {
    if (annotations.isEmpty()) return
    Row(
        modifier.horizontalScroll(rememberScrollState()),
        horizontalArrangement = Arrangement.spacedBy(6.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        annotations.forEach { annotation ->
            PluginAnnotationPill(annotation, symbolDrawable, onTap)
        }
    }
}

/** Detail sheet for a plugin annotation with Markdown rendering and optional 1-tap approval-card action. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun PluginAnnotationSheet(
    annotation: PluginAnnotation,
    isOutOfReach: Boolean = false,
    onProposeAction: (suspend (PluginAnnotation.Action) -> Result<String>)? = null,
    onDismiss: () -> Unit,
) {
    val brand = Brand.current
    val scope = rememberCoroutineScope()
    var isSubmitting by remember(annotation) { mutableStateOf(false) }
    var isProposed by remember(annotation) { mutableStateOf(false) }
    var failure by remember(annotation) { mutableStateOf<String?>(null) }

    ModalBottomSheet(onDismissRequest = onDismiss, containerColor = brand.page) {
        Column(
            Modifier.fillMaxWidth().padding(start = 20.dp, end = 20.dp, bottom = 28.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            BasicText(annotation.label, style = body(brand.ink).copy(fontWeight = FontWeight.SemiBold))
            BasicText(annotation.pluginId, style = small(brand.muted))
            val detail = annotation.detail
            if (!detail.isNullOrBlank()) {
                MarkdownWords(detail, isAnswer = true)
            }
            val action = annotation.action
            if (action != null && onProposeAction != null) {
                if (isProposed) {
                    BasicText("Card ready", style = body(brand.ok))
                } else {
                    val enabled = !isOutOfReach && !isSubmitting
                    Pill(
                        text = if (isSubmitting) "${action.label}…" else action.label,
                        primary = true,
                        modifier = if (enabled) Modifier else Modifier.alpha(0.5f),
                    ) {
                        if (!enabled) return@Pill
                        isSubmitting = true
                        failure = null
                        scope.launch {
                            val outcome = onProposeAction(action)
                            outcome.fold(
                                onSuccess = { isProposed = true },
                                onFailure = { failure = it.message ?: "Could not propose action" },
                            )
                            isSubmitting = false
                        }
                    }
                }
                failure?.let { msg ->
                    BasicText(msg, style = small(brand.flag))
                }
            }
        }
    }
}
