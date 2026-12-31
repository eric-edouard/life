package com.ericedouard.life.settings.ai

import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.tween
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
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.blur
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.ericedouard.life.R
import com.ericedouard.life.settings.OpenRouterCatalogModel
import com.ericedouard.life.settings.OpenRouterPause
import com.ericedouard.life.settings.OpenRouterRetention
import com.ericedouard.life.settings.Said
import com.ericedouard.life.settings.Setting
import com.ericedouard.life.settings.inset
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.MIN_TOUCH_TARGET_DP
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.heading
import com.ericedouard.life.ui.headline
import com.ericedouard.life.ui.isLargeText
import com.ericedouard.life.ui.isReducedMotion
import com.ericedouard.life.ui.small
import java.util.Locale
import kotlin.math.abs
import kotlin.math.roundToInt
import kotlinx.coroutines.delay

internal enum class OpenRouterPickerJob(val title: String) {
    Agents("Agent model"),
    Memory("Memory model");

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

/** One agent model choice backed by OpenRouter, keeping T3's own `modelId` to save verbatim. */
internal data class AgentOpenRouterOption(
    val modelId: String,
    val catalog: OpenRouterCatalogModel,
)

/** Joins T3's `pi` agent choices with OpenRouter catalog metadata; never invents slugs. */
internal fun agentOpenRouterOptions(
    menuModels: List<Setting.AgentOption>,
    catalog: List<OpenRouterCatalogModel>,
): List<AgentOpenRouterOption> = menuModels.map { option ->
    val match = option.openRouterModel?.let { id -> catalog.firstOrNull { it.id == id } }
        ?: catalog.firstOrNull { it.id == option.modelId.removePrefix("openrouter/") }
    val retention = if (option.retention != OpenRouterRetention.Unknown) option.retention
    else match?.retention ?: OpenRouterRetention.Unknown
    val catalogId = option.openRouterModel ?: match?.id ?: option.modelId.removePrefix("openrouter/")
    val model = match?.copy(
        id = catalogId,
        retention = retention,
        isAccepted = option.isAccepted || match.isAccepted,
    ) ?: OpenRouterCatalogModel(
        contextLength = 0,
        hostCount = 0,
        hosts = emptyList(),
        id = catalogId,
        inputPerM = 0.0,
        isRecommended = false,
        maker = catalogId.substringBefore('/', ""),
        name = option.modelName,
        outputPerM = 0.0,
        priceMultiple = null,
        tier = "unrated",
        retention = retention,
        isAccepted = option.isAccepted,
    )
    AgentOpenRouterOption(modelId = option.modelId, catalog = model)
}

/** Models that report no routine storage come first in each group, preserving order within each half. */
internal fun orderNoRetentionFirst(models: List<OpenRouterCatalogModel>): List<OpenRouterCatalogModel> =
    models.filter { it.retention == OpenRouterRetention.Nothing } +
        models.filter { it.retention != OpenRouterRetention.Nothing }

/** One gentle alternative for a marked model: same tier, reports no routine storage, same maker first, then nearest price. */
internal fun suggestedAlternative(
    model: OpenRouterCatalogModel,
    models: List<OpenRouterCatalogModel>,
): OpenRouterCatalogModel? {
    if (!model.retention.mayKeepCopy) return null
    val candidates = models.filter {
        it.id != model.id && it.retention == OpenRouterRetention.Nothing && it.tier == model.tier
    }
    if (candidates.isEmpty()) return null
    val basePrice = model.priceMultiple ?: model.outputPerM
    return candidates.minWith(
        compareBy<OpenRouterCatalogModel> { !it.maker.equals(model.maker, ignoreCase = true) }
            .thenBy { abs((it.priceMultiple ?: it.outputPerM) - basePrice) }
            .thenBy { !it.isRecommended }
            .thenBy(String.CASE_INSENSITIVE_ORDER) { it.name },
    )
}

/** Retention statement on a model's detail page. */
internal fun retentionCopy(retention: OpenRouterRetention): Pair<String, String> = when (retention) {
    OpenRouterRetention.Nothing -> "Not normally stored" to "Prompts and replies aren’t normally stored after processing. Content flagged as possible child sexual abuse material may be kept for review, reporting or legal obligations."
    OpenRouterRetention.Flagged -> "May keep a copy" to "The company running it may keep any message to check for abuse."
    OpenRouterRetention.NoPromise -> "May keep a copy" to "The company running it can hold on to what Life sends."
    OpenRouterRetention.Unknown -> "Couldn’t check" to "Life couldn’t check whether this model keeps a copy."
}

/** One plain TalkBack sentence for the retention picture; null when retention is unknown (no picture shown). */
internal fun retentionPictureSpoken(retention: OpenRouterRetention): String? = when (retention) {
    OpenRouterRetention.Nothing -> "While it works, your words are there. After it answers, they aren’t normally stored."
    OpenRouterRetention.Flagged, OpenRouterRetention.NoPromise ->
        "While it works, your words are there. After it answers, a copy may stay."
    OpenRouterRetention.Unknown -> null
}

/** Row mark under a model's price; null for models that report no routine storage. */
internal fun rowMark(retention: OpenRouterRetention): String? = when (retention) {
    OpenRouterRetention.Nothing -> null
    OpenRouterRetention.Flagged, OpenRouterRetention.NoPromise -> "May keep a copy"
    OpenRouterRetention.Unknown -> "Couldn’t check"
}

/** `acceptsRetention` id sent with `change_setting` only for `flagged` or `noPromise` models. */
internal fun acceptsRetentionFor(model: OpenRouterCatalogModel): String? =
    model.id.takeIf { model.retention.needsAcceptance }

/** Summary on the `"Model"` row; a saved model missing from the list keeps its own name with "Couldn’t check", never Flash. */
internal fun currentModelSummary(
    savedId: String?,
    models: List<OpenRouterCatalogModel>,
    fallbackWhenNull: String,
): String {
    if (savedId == null) return fallbackWhenNull
    val match = models.firstOrNull { it.id == savedId }
    if (match != null) {
        return if (match.retention == OpenRouterRetention.Unknown) "${match.name} · Couldn’t check" else match.name
    }
    return "$savedId · Couldn’t check"
}

@Composable
internal fun OpenRouterPauseCard(
    pause: OpenRouterPause,
    onKeepUsing: () -> Unit,
    onChooseAnother: (() -> Unit)?,
) {
    val brand = Brand.current
    val message = if (pause.isUnchecked) {
        "Life couldn’t check whether ${pause.name} keeps a copy. Life stopped using it and is trying again."
    } else {
        "${pause.name} may now keep a copy. Life stopped using it."
    }
    Column(
        Modifier
            .fillMaxWidth()
            .inset
            .padding(vertical = 8.dp)
            .clip(RoundedCornerShape(Brand.block))
            .background(brand.card)
            .padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        BasicText(message, style = body(brand.ink))
        if (pause.isUnchecked) {
            if (onChooseAnother != null) {
                Pill("Choose another", primary = false, Modifier.fillMaxWidth(), onClick = onChooseAnother)
            }
        } else if (onChooseAnother == null) {
            Pill("Keep using it", primary = true, Modifier.fillMaxWidth(), onClick = onKeepUsing)
        } else if (isLargeText) {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Pill("Keep using it", primary = true, Modifier.fillMaxWidth(), onClick = onKeepUsing)
                Pill("Choose another", primary = false, Modifier.fillMaxWidth(), onClick = onChooseAnother)
            }
        } else {
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                Pill("Keep using it", primary = true, Modifier.weight(1f), onClick = onKeepUsing)
                Pill("Choose another", primary = false, Modifier.weight(1f), onClick = onChooseAnother)
            }
        }
    }
}

@Composable
internal fun OpenRouterModelPickerDialog(
    models: List<OpenRouterCatalogModel>,
    currentId: String?,
    job: OpenRouterPickerJob,
    isDefaultSelected: Boolean = currentId == null,
    isCurrentPaused: Boolean = false,
    onPick: (OpenRouterCatalogModel, acceptsRetention: String?) -> Unit,
    onDismiss: () -> Unit,
) {
    var query by remember { mutableStateOf("") }
    var sort by remember { mutableStateOf(ModelSort.Strongest) }
    var inspected by remember { mutableStateOf<OpenRouterCatalogModel?>(null) }

    val brand = Brand.current
    Dialog(
        onDismissRequest = { if (inspected != null) inspected = null else onDismiss() },
        properties = DialogProperties(usePlatformDefaultWidth = false),
    ) {
        Column(
            Modifier
                .fillMaxSize()
                .background(brand.page)
                .padding(horizontal = 16.dp, vertical = 16.dp),
        ) {
            val detail = inspected
            if (detail != null) {
                Row(
                    Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    RoundIconButton(R.drawable.ic_back, "Back") { inspected = null }
                    RoundIconButton(R.drawable.ic_close, "Close", onDismiss)
                }
                val baselineName = remember(models) { models.firstOrNull { it.isRecommended }?.name ?: "DeepSeek V4.1 Flash" }
                OpenRouterModelDetail(
                    model = detail,
                    baselineName = baselineName,
                    alternative = remember(detail, models) { suggestedAlternative(detail, models) },
                    isCurrent = isSelected(detail, currentId, isDefaultSelected),
                    isPaused = isCurrentPaused && isSelected(detail, currentId, isDefaultSelected),
                    job = job,
                    onInspect = { inspected = it },
                    onUse = {
                        onPick(detail, acceptsRetentionFor(detail))
                        onDismiss()
                    },
                    onDismiss = onDismiss,
                    modifier = Modifier.weight(1f),
                )
            } else {
                Row(
                    Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    BasicText(
                        job.title,
                        Modifier.padding(start = 4.dp).semantics { heading() },
                        style = heading(brand.ink).copy(fontSize = 19.sp),
                    )
                    RoundIconButton(R.drawable.ic_close, "Close", onDismiss)
                }
                BasicText(
                    "What you send isn’t normally stored. Some models are marked “May keep a copy”.",
                    Modifier.padding(start = 4.dp, top = 4.dp, bottom = 14.dp),
                    style = small(brand.muted).copy(fontSize = 15.sp),
                )
                Row(
                    Modifier
                        .fillMaxWidth()
                        .heightIn(min = MIN_TOUCH_TARGET_DP.dp)
                        .clip(RoundedCornerShape(Brand.panel))
                        .background(brand.card)
                        .padding(horizontal = 14.dp, vertical = 10.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Icon(
                        painterResource(R.drawable.ic_search),
                        contentDescription = null,
                        modifier = Modifier.size(17.dp),
                        tint = brand.muted,
                    )
                    Box(Modifier.weight(1f), contentAlignment = Alignment.CenterStart) {
                        if (query.isEmpty()) BasicText("Search models", style = body(brand.muted).copy(fontSize = 16.sp))
                        BasicTextField(
                            value = query,
                            onValueChange = { query = it },
                            singleLine = true,
                            textStyle = body(brand.ink).copy(fontSize = 16.sp),
                            cursorBrush = SolidColor(brand.ink),
                            modifier = Modifier.fillMaxWidth(),
                        )
                    }
                }
                Spacer(Modifier.height(10.dp))
                Column(Modifier.weight(1f).verticalScroll(rememberScrollState())) {
                    val trimmed = query.trim()
                    if (trimmed.isNotEmpty()) {
                        val hits = orderNoRetentionFirst(
                            models.filter {
                                it.name.contains(trimmed, ignoreCase = true) ||
                                    it.maker.contains(trimmed, ignoreCase = true) ||
                                    it.id.contains(trimmed, ignoreCase = true)
                            },
                        )
                        if (hits.isEmpty()) {
                            Said("No model has that name.")
                        } else {
                            hits.forEach { m ->
                                ModelRow(m, compactSubtitle(m, ModelSort.Maker), isSelected(m, currentId, isDefaultSelected)) { inspected = m }
                            }
                        }
                    } else {
                        models.firstOrNull { it.isRecommended }?.let { rec ->
                            PickerGroupHeading(defaultHeading(rec.retention))
                            ModelRow(rec, "Best value", isSelected(rec, currentId, isDefaultSelected)) { inspected = rec }
                        }
                        val stronger = orderNoRetentionFirst(
                            models.filter { it.tier == "strong" && !it.isRecommended },
                        ).take(3)
                        if (stronger.isNotEmpty()) {
                            PickerGroupHeading("Stronger, costs more")
                            stronger.forEach { m ->
                                ModelRow(m, priceLine(m), isSelected(m, currentId, isDefaultSelected)) { inspected = m }
                            }
                        }
                        Row(
                            Modifier.fillMaxWidth().padding(start = 4.dp, top = 16.dp, bottom = 4.dp),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            BasicText(
                                "All ${models.size} models",
                                Modifier.semantics { heading() },
                                style = heading(brand.ink).copy(fontSize = 16.sp),
                            )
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
                            ).forEach { (tierKey, title) ->
                                val group = orderNoRetentionFirst(models.filter { it.tier == tierKey })
                                if (group.isNotEmpty()) {
                                    PickerGroupHeading(title)
                                    group.forEach { m ->
                                        ModelRow(m, priceLine(m) ?: m.maker.ifBlank { null }, isSelected(m, currentId, isDefaultSelected)) { inspected = m }
                                    }
                                }
                            }
                        } else {
                            val sorted = when (sort) {
                                ModelSort.LowestPrice -> models.sortedBy { it.priceMultiple ?: Double.MAX_VALUE }
                                ModelSort.Maker -> models.sortedWith(
                                    compareBy<OpenRouterCatalogModel, String>(String.CASE_INSENSITIVE_ORDER) { it.maker }
                                        .thenBy { it.retention != OpenRouterRetention.Nothing }
                                        .thenBy(String.CASE_INSENSITIVE_ORDER) { it.name },
                                )
                                ModelSort.Strongest -> models
                            }
                            sorted.forEach { m ->
                                ModelRow(m, compactSubtitle(m, sort), isSelected(m, currentId, isDefaultSelected)) { inspected = m }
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
    baselineName: String,
    alternative: OpenRouterCatalogModel?,
    isCurrent: Boolean,
    isPaused: Boolean,
    job: OpenRouterPickerJob,
    onInspect: (OpenRouterCatalogModel) -> Unit,
    onUse: () -> Unit,
    onDismiss: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val brand = Brand.current
    var showHosts by remember(model.id) { mutableStateOf(false) }
    var showMore by remember(model.id) { mutableStateOf(false) }
    val (sayTitle, sayBody) = retentionCopy(model.retention)

    Column(modifier.fillMaxWidth()) {
        Column(
            Modifier.weight(1f).verticalScroll(rememberScrollState()),
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            Column(Modifier.padding(start = 4.dp, top = 12.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                BasicText(model.name, Modifier.semantics { heading() }, style = headline(brand.ink))
                if (model.maker.isNotBlank()) {
                    BasicText("by ${model.maker}", style = small(brand.muted).copy(fontSize = 15.sp))
                }
            }

            if (model.retention != OpenRouterRetention.Unknown) {
                RetentionPicture(modelId = model.id, retention = model.retention)
            }

            Column(Modifier.padding(horizontal = 4.dp), verticalArrangement = Arrangement.spacedBy(5.dp)) {
                BasicText(sayTitle, style = heading(brand.ink).copy(fontSize = 19.sp))
                BasicText(sayBody, style = small(brand.muted).copy(fontSize = 15.sp))
            }

            Column(Modifier.padding(horizontal = 4.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                detailPriceLine(model, baselineName)?.let { price ->
                    DetailFact("Price", price)
                }
                DetailFact("Used for", "Memory and agents")
            }

            job.warning(model.tier)?.let { warning ->
                BasicText(warning, Modifier.padding(horizontal = 4.dp), style = small(brand.muted))
            }

            if (model.contextLength > 0 || model.hostCount > 0 || model.inputPerM > 0.0) {
                Column(
                    Modifier
                        .fillMaxWidth()
                        .heightIn(min = MIN_TOUCH_TARGET_DP.dp)
                        .clickable { showMore = !showMore }
                        .padding(horizontal = 4.dp, vertical = 6.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp, Alignment.CenterVertically),
                ) {
                    BasicText(
                        if (showMore) "Hide info" else "More info",
                        style = small(brand.muted).copy(fontWeight = FontWeight.SemiBold),
                    )
                    if (showMore) {
                        DetailFact("Model ID", model.id)
                        if (model.inputPerM > 0.0 || model.outputPerM > 0.0) {
                            DetailFact(
                                "List price",
                                String.format(Locale.US, "$%.2f in / $%.2f out per 1M", model.inputPerM, model.outputPerM),
                            )
                        }
                        if (model.contextLength > 0) {
                            DetailFact("Context", "${model.contextLength / 1000}k tokens")
                        }
                        if (model.hostCount > 0) {
                            Column(
                                Modifier
                                    .fillMaxWidth()
                                    .heightIn(min = MIN_TOUCH_TARGET_DP.dp)
                                    .clickable { showHosts = !showHosts },
                                verticalArrangement = Arrangement.Center,
                            ) {
                                DetailFact("Runs on", "${model.hostCount} ${if (model.hostCount == 1) "company" else "companies"}")
                                if (showHosts && model.hosts.isNotEmpty()) {
                                    BasicText(
                                        model.hosts.joinToString(", "),
                                        style = small(brand.muted),
                                        modifier = Modifier.padding(top = 6.dp),
                                    )
                                }
                            }
                        }
                    }
                }
            }
            if (alternative != null) {
                Column(Modifier.padding(top = 4.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    BasicText(
                        "Also strong, not normally stored",
                        Modifier.padding(start = 4.dp).semantics { heading() },
                        style = small(brand.muted).copy(fontWeight = FontWeight.SemiBold),
                    )
                    ModelRow(alternative, priceLine(alternative), selected = false) { onInspect(alternative) }
                }
            }
            Spacer(Modifier.height(8.dp))
        }

        Column(Modifier.fillMaxWidth().padding(top = 8.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            if (isCurrent && !isPaused) {
                Box(
                    Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(50))
                        .background(brand.tint)
                        .clickable(role = Role.Button, onClick = onDismiss)
                        .heightIn(min = 50.dp)
                        .padding(horizontal = 20.dp, vertical = 12.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    BasicText("In use", style = body(brand.ok).copy(fontSize = 16.sp, fontWeight = FontWeight.SemiBold))
                }
            } else {
                Pill("Use ${model.name}", primary = true, Modifier.fillMaxWidth(), onClick = onUse)
            }
        }
    }
}

@Composable
private fun RetentionPicture(modelId: String, retention: OpenRouterRetention) {
    val reducedMotion = isReducedMotion
    val keepsNothing = retention == OpenRouterRetention.Nothing
    var faded by remember(modelId, keepsNothing, reducedMotion) { mutableStateOf(keepsNothing && reducedMotion) }
    LaunchedEffect(modelId, keepsNothing, reducedMotion) {
        if (keepsNothing && !reducedMotion) {
            delay(80)
            faded = true
        }
    }
    val spoken = retentionPictureSpoken(retention) ?: return
    val semanticsModifier = Modifier.fillMaxWidth().clearAndSetSemantics { contentDescription = spoken }

    val spec1 = if (reducedMotion) snap<Float>() else tween(durationMillis = 500)
    val spec2 = if (reducedMotion) snap<Float>() else tween(durationMillis = 500, delayMillis = 120)
    val blurSpec1 = if (reducedMotion) snap<androidx.compose.ui.unit.Dp>() else tween(durationMillis = 500)
    val blurSpec2 = if (reducedMotion) snap<androidx.compose.ui.unit.Dp>() else tween(durationMillis = 500, delayMillis = 120)

    val alpha1 by animateFloatAsState(if (faded) 0.13f else 1f, spec1, label = "afterAlpha1")
    val alpha2 by animateFloatAsState(if (faded) 0.13f else 1f, spec2, label = "afterAlpha2")
    val blur1 by animateDpAsState(if (faded) 3.dp else 0.dp, blurSpec1, label = "afterBlur1")
    val blur2 by animateDpAsState(if (faded) 3.dp else 0.dp, blurSpec2, label = "afterBlur2")

    if (isLargeText) {
        Column(semanticsModifier, verticalArrangement = Arrangement.spacedBy(10.dp)) {
            PicturePanel("While it works", alpha1 = 1f, alpha2 = 1f, blur1 = 0.dp, blur2 = 0.dp, Modifier.fillMaxWidth())
            PicturePanel("After it answers", alpha1 = alpha1, alpha2 = alpha2, blur1 = blur1, blur2 = blur2, Modifier.fillMaxWidth())
        }
    } else {
        Row(semanticsModifier, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            PicturePanel("While it works", alpha1 = 1f, alpha2 = 1f, blur1 = 0.dp, blur2 = 0.dp, Modifier.weight(1f))
            PicturePanel("After it answers", alpha1 = alpha1, alpha2 = alpha2, blur1 = blur1, blur2 = blur2, Modifier.weight(1f))
        }
    }
}

@Composable
private fun PicturePanel(
    whenLabel: String,
    alpha1: Float,
    alpha2: Float,
    blur1: androidx.compose.ui.unit.Dp,
    blur2: androidx.compose.ui.unit.Dp,
    modifier: Modifier = Modifier,
) {
    val brand = Brand.current
    Column(modifier, verticalArrangement = Arrangement.spacedBy(8.dp)) {
        BasicText(whenLabel, Modifier.padding(start = 4.dp), style = small(brand.muted))
        Column(
            Modifier
                .fillMaxWidth()
                .heightIn(min = 124.dp)
                .clip(RoundedCornerShape(Brand.panel))
                .background(brand.card)
                .padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp, Alignment.CenterVertically),
        ) {
            PictureLine("Dinner with Nadia on Friday", alpha1, blur1)
            PictureLine("Rent is due", alpha2, blur2)
        }
    }
}

@Composable
private fun PictureLine(text: String, alpha: Float, blur: androidx.compose.ui.unit.Dp) {
    val brand = Brand.current
    Box(
        Modifier
            .fillMaxWidth()
            .graphicsLayer { this.alpha = alpha }
            .then(if (blur > 0.dp) Modifier.blur(blur) else Modifier)
            .clip(RoundedCornerShape(14.dp))
            .background(brand.tint)
            .padding(horizontal = 10.dp, vertical = 7.dp),
    ) {
        BasicText(text, style = small(brand.ink))
    }
}

@Composable
private fun RoundIconButton(iconRes: Int, label: String, onClick: () -> Unit) {
    val brand = Brand.current
    Box(
        Modifier
            .size(MIN_TOUCH_TARGET_DP.dp)
            .clip(CircleShape)
            .background(brand.tint)
            .clickable(role = Role.Button, onClick = onClick)
            .semantics { contentDescription = label },
        contentAlignment = Alignment.Center,
    ) {
        Icon(painterResource(iconRes), contentDescription = null, modifier = Modifier.size(18.dp), tint = brand.ink)
    }
}

@Composable
private fun PickerGroupHeading(title: String) {
    BasicText(
        title,
        Modifier.padding(start = 4.dp, top = 16.dp, bottom = 8.dp).semantics { heading() },
        style = small(Brand.current.muted).copy(fontWeight = FontWeight.SemiBold),
    )
}

@Composable
private fun ModelRow(
    model: OpenRouterCatalogModel,
    subtitle: String?,
    selected: Boolean,
    onClick: () -> Unit,
) {
    val brand = Brand.current
    val mark = rowMark(model.retention)

    Row(
        Modifier
            .fillMaxWidth()
            .padding(vertical = 3.dp)
            .clip(RoundedCornerShape(Brand.panel))
            .background(brand.card)
            .clickable(role = Role.Button, onClick = onClick)
            .semantics(mergeDescendants = true) {
                if (selected) stateDescription = "In use"
            }
            .heightIn(min = 60.dp)
            .padding(horizontal = 14.dp, vertical = 11.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            BasicText(model.name, style = body(brand.ink).copy(fontSize = 16.sp, fontWeight = FontWeight.SemiBold))
            if (subtitle != null) BasicText(subtitle, style = small(brand.muted))
            if (mark != null) {
                Row(
                    Modifier.padding(top = 2.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    if (model.retention.mayKeepCopy) {
                        Icon(
                            painterResource(R.drawable.ic_copy),
                            contentDescription = null,
                            modifier = Modifier.size(15.dp),
                            tint = brand.ink,
                        )
                    }
                    BasicText(
                        mark,
                        style = small(if (model.retention.mayKeepCopy) brand.ink else brand.muted),
                    )
                }
            }
        }
        Icon(
            painterResource(if (selected) R.drawable.ic_tick else R.drawable.ic_chevron_right),
            contentDescription = null,
            modifier = Modifier.size(if (selected) 18.dp else 16.dp),
            tint = if (selected) brand.ok else brand.muted,
        )
    }
}

@Composable
private fun DetailFact(label: String, value: String) {
    val brand = Brand.current
    if (isLargeText) {
        Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            BasicText(label, style = small(brand.muted).copy(fontSize = 15.sp))
            BasicText(value, style = small(brand.ink).copy(fontSize = 15.sp, fontWeight = FontWeight.Medium))
        }
    } else {
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
            BasicText(label, style = small(brand.muted).copy(fontSize = 15.sp))
            BasicText(value, style = small(brand.ink).copy(fontSize = 15.sp, fontWeight = FontWeight.Medium))
        }
    }
}

private fun isSelected(model: OpenRouterCatalogModel, currentId: String?, isDefaultSelected: Boolean): Boolean =
    (currentId != null && model.id == currentId) || (isDefaultSelected && model.isRecommended)

internal fun defaultHeading(retention: OpenRouterRetention): String =
    if (retention == OpenRouterRetention.Nothing) "Recommended" else "Default"

internal fun priceLine(model: OpenRouterCatalogModel): String? {
    if (model.isRecommended) return "Best value"
    val mult = model.priceMultiple ?: return null
    if (mult < 0.95) return "Cheaper than default"
    if (mult <= 1.05) return "Same price as default"
    return if (mult >= 10) "About ${mult.roundToInt()}× the price"
    else String.format(Locale.US, "About %.1f× the price", mult)
}

/** The model page has no list around it: the price names what it is compared with. */
internal fun detailPriceLine(model: OpenRouterCatalogModel, baselineName: String = "DeepSeek V4.1 Flash"): String? =
    priceLine(model)?.replace("the price", baselineName)

private fun compactSubtitle(model: OpenRouterCatalogModel, sort: ModelSort): String =
    listOfNotNull(
        if (sort == ModelSort.Maker) model.maker.ifBlank { null } else null,
        priceLine(model),
        if (sort != ModelSort.Maker) model.maker.ifBlank { null } else null,
    ).distinct().joinToString(" · ")
