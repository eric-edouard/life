package com.ericedouard.life.settings.ai

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.ericedouard.life.settings.OpenRouterCatalogModel
import com.ericedouard.life.settings.Said
import com.ericedouard.life.settings.SettingsHeading
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.small
import java.util.Locale
import kotlin.math.roundToInt

internal enum class OpenRouterPickerJob(val subtitle: String, val useLabel: String) {
    Agents("For Ask Life and agents", "Use for Ask Life and agents"),
    Memory("For memory and voice", "Use for memory");

    fun warning(tier: String): String? = when (this to tier) {
        Agents to "light" -> "It may stop early or get longer tasks wrong."
        Agents to "unrated" -> "Life hasn’t tested this one for longer tasks."
        Memory to "light" -> "It may miss details, and your memory keeps what it writes."
        Memory to "unrated" -> "Life hasn’t tested this one for memory."
        else -> null
    }
}

private enum class ModelSort(val label: String) {
    Strongest("Strongest"),
    LowestPrice("Lowest price"),
    Maker("Maker"),
}

@Composable
internal fun OpenRouterModelPickerDialog(
    models: List<OpenRouterCatalogModel>,
    currentId: String?,
    job: OpenRouterPickerJob,
    onPick: (OpenRouterCatalogModel) -> Unit,
    onDismiss: () -> Unit,
) {
    var query by remember { mutableStateOf("") }
    var sort by remember { mutableStateOf(ModelSort.Strongest) }
    var inspected by remember { mutableStateOf<OpenRouterCatalogModel?>(null) }
    val currentName = remember(models, currentId) {
        models.firstOrNull { it.id == currentId }?.name
            ?: models.firstOrNull { it.isRecommended }?.name
            ?: "DeepSeek V4.1 Flash"
    }

    val brand = Brand.current
    Dialog(
        onDismissRequest = { if (inspected != null) inspected = null else onDismiss() },
        properties = DialogProperties(usePlatformDefaultWidth = false),
    ) {
        Column(
            Modifier
                .fillMaxSize()
                .background(brand.page)
                .padding(horizontal = 20.dp, vertical = 16.dp),
        ) {
            val detail = inspected
            if (detail != null) {
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                    TextButton(onClick = { inspected = null }) { Text("Back", style = body(brand.ink)) }
                    TextButton(onClick = onDismiss) { Text("Close", style = body(brand.muted)) }
                }
                OpenRouterModelDetail(
                    model = detail,
                    currentName = currentName,
                    job = job,
                    onUse = {
                        onPick(detail)
                        onDismiss()
                    },
                    onKeepCurrent = onDismiss,
                )
            } else {
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                    BasicText("Model", style = body(brand.ink).copy(fontWeight = FontWeight.SemiBold))
                    TextButton(onClick = onDismiss) { Text("Close", style = body(brand.muted)) }
                }
                BasicText(job.subtitle, style = small(brand.muted))
                Spacer(Modifier.height(12.dp))
                Box(
                    Modifier
                        .fillMaxWidth()
                        .heightIn(min = 48.dp)
                        .clip(RoundedCornerShape(14.dp))
                        .background(brand.card)
                        .padding(horizontal = 14.dp, vertical = 12.dp),
                    contentAlignment = Alignment.CenterStart,
                ) {
                    if (query.isEmpty()) BasicText("Search models", style = body(brand.muted))
                    BasicTextField(
                        value = query,
                        onValueChange = { query = it },
                        singleLine = true,
                        textStyle = body(brand.ink),
                        cursorBrush = SolidColor(brand.ink),
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
                Spacer(Modifier.height(12.dp))
                Column(Modifier.weight(1f).verticalScroll(rememberScrollState())) {
                    val trimmed = query.trim()
                    if (trimmed.isNotEmpty()) {
                        val hits = models.filter {
                            it.name.contains(trimmed, ignoreCase = true) ||
                                it.maker.contains(trimmed, ignoreCase = true) ||
                                it.id.contains(trimmed, ignoreCase = true)
                        }
                        if (hits.isEmpty()) {
                            Said("No model has that name.")
                        } else {
                            hits.forEach { m ->
                                ModelRow(m, compactSubtitle(m, ModelSort.Maker), isSelected(m, currentId)) { inspected = m }
                            }
                        }
                    } else {
                        models.firstOrNull { it.isRecommended }?.let { rec ->
                            SettingsHeading("Recommended")
                            ModelRow(rec, "Tested with Life. Best value.", isSelected(rec, currentId)) { inspected = rec }
                        }
                        val stronger = models.filter { it.tier == "strong" && !it.isRecommended }.take(3)
                        if (stronger.isNotEmpty()) {
                            SettingsHeading("Stronger, costs more")
                            stronger.forEach { m ->
                                ModelRow(m, priceLine(m), isSelected(m, currentId)) { inspected = m }
                            }
                        }
                        Row(
                            Modifier.fillMaxWidth().padding(top = 12.dp, bottom = 4.dp),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            BasicText("All ${models.size} models", style = body(brand.ink).copy(fontWeight = FontWeight.SemiBold))
                            val nextSort = ModelSort.entries[(sort.ordinal + 1) % ModelSort.entries.size]
                            TextButton(onClick = { sort = nextSort }) {
                                Text("Sort: ${sort.label}", style = small(brand.ink))
                            }
                        }
                        if (sort == ModelSort.Strongest) {
                            listOf(
                                "tested" to "Tested with Life",
                                "strong" to "Strong",
                                "good" to "Good",
                                "light" to "Light",
                                "unrated" to "Not rated yet",
                            )
                                .forEach { (tierKey, title) ->
                                    val group = models.filter { it.tier == tierKey }
                                    if (group.isNotEmpty()) {
                                        BasicText(
                                            title,
                                            style = small(brand.muted).copy(fontWeight = FontWeight.SemiBold),
                                            modifier = Modifier.padding(top = 10.dp, bottom = 4.dp),
                                        )
                                        group.forEach { m ->
                                            ModelRow(m, priceLine(m) ?: m.maker, isSelected(m, currentId)) { inspected = m }
                                        }
                                    }
                                }
                        } else {
                            val sorted = when (sort) {
                                ModelSort.LowestPrice -> models.sortedBy { it.priceMultiple ?: Double.MAX_VALUE }
                                ModelSort.Maker -> models.sortedWith(
                                    compareBy(String.CASE_INSENSITIVE_ORDER) { m: OpenRouterCatalogModel -> m.maker }
                                        .thenBy(String.CASE_INSENSITIVE_ORDER) { it.name },
                                )
                                ModelSort.Strongest -> models
                            }
                            sorted.forEach { m ->
                                ModelRow(m, compactSubtitle(m, sort), isSelected(m, currentId)) { inspected = m }
                            }
                        }
                    }
                    Spacer(Modifier.height(24.dp))
                }
            }
        }
    }
}

@Composable
private fun OpenRouterModelDetail(
    model: OpenRouterCatalogModel,
    currentName: String,
    job: OpenRouterPickerJob,
    onUse: () -> Unit,
    onKeepCurrent: () -> Unit,
) {
    val brand = Brand.current
    var showHosts by remember { mutableStateOf(false) }
    var showMore by remember { mutableStateOf(false) }
    val tierLabel = when (model.tier) {
        "tested" -> "Tested with Life"
        "strong" -> "Strong"
        "good" -> "Good"
        "light" -> "Light"
        else -> "Not rated yet"
    }
    Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(14.dp)) {
        Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
            BasicText(model.name, style = body(brand.ink).copy(fontWeight = FontWeight.SemiBold))
            BasicText("by ${model.maker}", style = small(brand.muted))
        }
        Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
            BasicText(tierLabel, style = body(brand.ink).copy(fontWeight = FontWeight.Medium))
            detailPriceSentence(model)?.let { text ->
                BasicText(text, style = small(brand.muted))
            }
        }
        Column(
            Modifier.fillMaxWidth().clip(RoundedCornerShape(16.dp)).background(brand.card).padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            DetailFact("Data kept", "None")
            Column(Modifier.fillMaxWidth().heightIn(min = 44.dp).clickable { showHosts = !showHosts }, verticalArrangement = Arrangement.Center) {
                DetailFact("Runs on", "${model.hostCount} ${if (model.hostCount == 1) "company" else "companies"}")
                if (showHosts && model.hosts.isNotEmpty()) {
                    BasicText(model.hosts.joinToString(", "), style = small(brand.muted), modifier = Modifier.padding(top = 6.dp))
                }
            }
        }
        val warning = job.warning(model.tier)
        if (warning != null) Said(warning)
        Pill(job.useLabel, primary = true, Modifier.fillMaxWidth(), onClick = onUse)
        if (warning != null) {
            Pill("Keep $currentName", primary = false, Modifier.fillMaxWidth(), onClick = onKeepCurrent)
        }
        Column(Modifier.fillMaxWidth().heightIn(min = 44.dp).clickable { showMore = !showMore }.padding(vertical = 8.dp), verticalArrangement = Arrangement.Center) {
            BasicText(if (showMore) "Hide info" else "More info", style = small(brand.muted).copy(fontWeight = FontWeight.SemiBold))
            if (showMore) {
                Spacer(Modifier.height(8.dp))
                DetailFact("Model ID", model.id)
                DetailFact(
                    "List price",
                    String.format(Locale.US, "$%.2f in / $%.2f out per 1M", model.inputPerM, model.outputPerM),
                )
                DetailFact("Context", "${model.contextLength / 1000}k tokens")
            }
        }
    }
}

@Composable
private fun ModelRow(
    model: OpenRouterCatalogModel,
    subtitle: String?,
    selected: Boolean,
    onClick: () -> Unit,
) {
    val brand = Brand.current
    Row(
        Modifier
            .fillMaxWidth()
            .padding(vertical = 3.dp)
            .clip(RoundedCornerShape(14.dp))
            .background(brand.card)
            .clickable(onClick = onClick)
            .heightIn(min = 52.dp)
            .padding(horizontal = 14.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.SpaceBetween,
    ) {
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            BasicText(model.name, style = body(brand.ink).copy(fontWeight = FontWeight.Medium))
            if (subtitle != null) BasicText(subtitle, style = small(brand.muted))
        }
        BasicText(if (selected) "✓" else "›", style = body(if (selected) brand.ok else brand.muted))
    }
}

@Composable
private fun DetailFact(label: String, value: String) {
    val brand = Brand.current
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
        BasicText(label, style = small(brand.muted))
        BasicText(value, style = small(brand.ink).copy(fontWeight = FontWeight.Medium))
    }
}

private fun isSelected(model: OpenRouterCatalogModel, currentId: String?): Boolean =
    model.id == currentId || (currentId == null && model.isRecommended)

private fun priceLine(model: OpenRouterCatalogModel): String? {
    val mult = model.priceMultiple ?: return null
    if (model.isRecommended) return "Recommended value"
    if (mult < 0.95) return "cheaper than recommended"
    if (mult <= 1.05) return "same price as recommended"
    return if (mult >= 10) "about ${mult.roundToInt()}× the price"
    else String.format(Locale.US, "about %.1f× the price", mult)
}

private fun detailPriceSentence(model: OpenRouterCatalogModel): String? {
    if (model.isRecommended) return "Tested with Life. Best value."
    val mult = model.priceMultiple ?: return null
    if (mult < 0.95) return "Costs less than the recommended model."
    if (mult <= 1.05) return "About the same price as the recommended model."
    return if (mult >= 10) "About ${mult.roundToInt()}× the price of the recommended model."
    else String.format(Locale.US, "About %.1f× the price of the recommended model.", mult)
}

private fun compactSubtitle(model: OpenRouterCatalogModel, sort: ModelSort): String =
    listOfNotNull(
        if (sort == ModelSort.Maker) model.maker else null,
        priceLine(model),
        if (sort != ModelSort.Maker) model.maker else null,
    ).distinct().joinToString(" · ")
