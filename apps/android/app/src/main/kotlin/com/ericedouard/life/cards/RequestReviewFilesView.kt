package com.ericedouard.life.cards

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.ericedouard.life.R
import com.ericedouard.life.answers.RequestForOwner
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.small

/**
 * Displays bound review/proof files (images and PDFs) beside an owner request (`RequestReviewFilesView.swift`),
 * leading with changed items, labeling changed sides/pages/variants, verifying SHA-256 digests under the active
 * pairing, opening the full-screen pager at the exact tapped index, and offering retry when any proof fails to load.
 */
@Composable
fun RequestReviewFilesView(
    card: RequestForOwner,
    api: () -> LifeAPI?,
    isOutOfReach: Boolean,
    reloadAttempt: Int,
    failedFileIDs: Set<String>,
    onFileStateChanged: (fileID: String, state: RequestMediaLoadState) -> Unit,
    onRetry: () -> Unit,
    onOpen: ((List<RequestMediaItem>, Int) -> Unit)? = null,
    modifier: Modifier = Modifier,
) {
    val allReview = remember(card.ref, card.cardVersion, card.reviewFiles) {
        RequestMediaGallery.reviewFiles(card.ref, card.reviewFiles)
    }
    if (allReview.isEmpty) return

    val photos = remember(allReview) { RequestMediaGallery(allReview.items.filter { it.isPhoto }) }
    val documents = remember(allReview) { allReview.items.filterNot { it.isPhoto } }
    val optionLabels = remember(card.options) { card.options.associate { it.id to it.label } }
    val pairingId = api()?.pairingId
    val reloadToken = "${card.cardVersion}:${if (isOutOfReach) "offline" else "online"}:$reloadAttempt"

    val unavailable = allReview.items.filter { item ->
        !item.isAvailable || (item.fileID != null && item.fileID in failedFileIDs)
    }

    // Verify non-photo review files (e.g. PDFs) against the server and their bound SHA-256 digest.
    documents.forEach { doc ->
        val fileID = doc.fileID
        LaunchedEffect(doc.id, pairingId, reloadToken, doc.isAvailable) {
            if (fileID == null) return@LaunchedEffect
            if (!doc.isAvailable) {
                onFileStateChanged(fileID, RequestMediaLoadState.FAILED)
                return@LaunchedEffect
            }
            val active = api() ?: run {
                onFileStateChanged(fileID, RequestMediaLoadState.FAILED)
                return@LaunchedEffect
            }
            onFileStateChanged(fileID, RequestMediaLoadState.LOADING)
            val ok = try {
                readSourceBytes(active, doc.source, thumb = false)
                api()?.pairingId == active.pairingId
            } catch (_: LifeError) {
                false
            }
            onFileStateChanged(
                fileID,
                if (ok) RequestMediaLoadState.LOADED else RequestMediaLoadState.FAILED,
            )
        }
    }

    Column(modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        if (!photos.isEmpty) {
            RequestMediaGalleryView(
                gallery = photos,
                api = api,
                reloadToken = reloadToken,
                onOpen = onOpen?.let { open ->
                    { _, photoIndex ->
                        photos.items.getOrNull(photoIndex)?.let { tapped ->
                            val fullIndex = allReview.items.indexOfFirst { it.id == tapped.id }.coerceAtLeast(0)
                            open(allReview.items, fullIndex)
                        }
                    }
                },
                onLoadStateChange = { item, state ->
                    item.fileID?.let { onFileStateChanged(it, state) }
                },
            )
            val captioned = photos.items.filter { it.optionId != null || it.label != null || it.isChanged }
            if (captioned.isNotEmpty()) {
                Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    captioned.forEach { item -> ReviewMetaLine(item, optionLabels) }
                }
            }
        }
        if (documents.isNotEmpty()) {
            Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                documents.forEach { item ->
                    ReviewDocumentRow(
                        item = item,
                        optionLabels = optionLabels,
                        onClick = onOpen?.let { open ->
                            {
                                val fullIndex = allReview.items.indexOfFirst { it.id == item.id }.coerceAtLeast(0)
                                open(allReview.items, fullIndex)
                            }
                        },
                    )
                }
            }
        }
        if (unavailable.isNotEmpty()) {
            val brand = Brand.current
            Row(
                Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                BasicText(
                    "Couldn’t load ${unavailable.joinToString(", ") { it.name }}. Retry or ask for a revised file below.",
                    Modifier.weight(1f),
                    style = small(brand.flag),
                )
                Pill("Try again", primary = false, onClick = onRetry)
            }
        }
    }
}

@Composable
private fun ReviewDocumentRow(
    item: RequestMediaItem,
    optionLabels: Map<String, String>,
    onClick: (() -> Unit)?,
) {
    val brand = Brand.current
    val enabled = item.isAvailable && onClick != null
    Row(
        Modifier
            .fillMaxWidth()
            .heightIn(min = 48.dp)
            .clip(RoundedCornerShape(Brand.block))
            .background(brand.tint)
            .clickable(enabled = enabled, onClickLabel = "Open document", role = Role.Button) { onClick?.invoke() }
            .padding(horizontal = 12.dp, vertical = 10.dp)
            .semantics { contentDescription = item.name },
        horizontalArrangement = Arrangement.spacedBy(10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(
            painterResource(R.drawable.ic_doc),
            contentDescription = null,
            modifier = Modifier.size(22.dp),
            tint = if (item.isAvailable) brand.ai else brand.flag,
        )
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            BasicText(item.name, style = small(brand.ink).copy(fontWeight = FontWeight.SemiBold))
            ReviewMetaLine(item, optionLabels)
        }
    }
}

@Composable
private fun ReviewMetaLine(item: RequestMediaItem, optionLabels: Map<String, String>) {
    val brand = Brand.current
    val optionText = item.optionId?.let { id ->
        val label = (optionLabels[id] ?: id).trim()
        val itemLabel = item.label?.trim()
        if (label.isEmpty() || (itemLabel != null && itemLabel.equals(label, ignoreCase = true))) null
        else "“$label”"
    }
    val parts = listOfNotNull(
        "Updated".takeIf { item.isChanged },
        item.label?.trim()?.ifEmpty { null },
        optionText,
        "Unavailable".takeIf { !item.isAvailable },
    )
    if (parts.isNotEmpty()) {
        BasicText(
            parts.joinToString(" · "),
            style = small(if (item.isAvailable) brand.muted else brand.flag),
        )
    }
}
