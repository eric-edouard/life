package com.ericedouard.life.cards

import com.ericedouard.life.answers.Draft
import com.ericedouard.life.answers.RequestForOwner
import com.ericedouard.life.connector.ThreadFile

/** One image or document shown in an owner request's cover, gallery, or review list (`RequestMediaItem` in Swift). */
data class RequestMediaItem(
    val id: String,
    val name: String,
    val source: Source,
    val label: String? = null,
    val isChanged: Boolean = false,
    val optionId: String? = null,
    val isAvailable: Boolean = true,
    val mime: String? = null,
    val size: Long? = null,
    val fileID: String? = null,
) {
    sealed interface Source {
        val stableID: String

        /** Linked pictures and review proofs always recheck availability/integrity rather than sharing a thumbnail cache. */
        val thumbnailCacheKey: String?

        data class DraftFile(val card: String, val index: Int) : Source {
            override val stableID: String get() = "card:$card/$index"
            override val thumbnailCacheKey: String? get() = "$card/$index"
        }

        data class RequestFile(val card: String, val id: String) : Source {
            override val stableID: String get() = "request-file:$card/$id"
            override val thumbnailCacheKey: String? get() = null
        }

        data class ReviewFile(val card: String, val index: Int, val sha256: String, val mime: String) : Source {
            override val stableID: String get() = "review:$card/$index/$sha256"
            override val thumbnailCacheKey: String? get() = null
        }
    }

    val isPhoto: Boolean get() = mime?.startsWith("image/") ?: true
    val isPDF: Boolean get() = mime == "application/pdf"
}

enum class RequestMediaLoadState { LOADING, LOADED, FAILED }

/**
 * Pure layout and pager-selection model for owner-request media (`RequestMediaGallery.swift`):
 * 0 -> empty, 1 -> single cover, 2+ -> three-column grid capped at 12 thumbnails with `+N` overflow badge,
 * keeping every item (including 13+) accessible in the full-screen pager.
 */
data class RequestMediaGallery(val items: List<RequestMediaItem>) {
    sealed interface Presentation {
        data object Empty : Presentation
        data class Cover(val item: RequestMediaItem) : Presentation
        data class Grid(val visible: List<RequestMediaItem>, val overflowCount: Int) : Presentation
    }

    val isEmpty: Boolean get() = items.isEmpty()

    val presentation: Presentation
        get() = when (items.size) {
            0 -> Presentation.Empty
            1 -> Presentation.Cover(items.first())
            else -> Presentation.Grid(
                visible = items.take(MAX_VISIBLE_THUMBNAILS),
                overflowCount = maxOf(0, items.size - MAX_VISIBLE_THUMBNAILS),
            )
        }

    /** Full item list (including overflow beyond 12) and clamped initial index for full-screen paging. */
    fun pagerSelection(tappingVisibleIndex: Int): Pair<List<RequestMediaItem>, Int>? {
        if (items.isEmpty()) return null
        val clamped = tappingVisibleIndex.coerceIn(0, items.lastIndex)
        return items to clamped
    }

    companion object {
        const val MAX_VISIBLE_THUMBNAILS = 12
        const val COLUMN_COUNT = 3

        /** Photo attachments from `draft.files`, preserving each photo's original index in `draft.files`. */
        fun draftPhotos(card: String, files: List<Draft.File>?): RequestMediaGallery {
            if (card.isEmpty() || files.isNullOrEmpty()) return RequestMediaGallery(emptyList())
            val items = files.mapIndexedNotNull { index, file ->
                if (!file.isPhoto) return@mapIndexedNotNull null
                val name = file.name.trim().ifEmpty { "Photo" }
                val src = RequestMediaItem.Source.DraftFile(card, index)
                RequestMediaItem(
                    id = src.stableID,
                    name = name,
                    source = src,
                    mime = file.mime,
                    size = file.size,
                )
            }
            return RequestMediaGallery(items)
        }

        /** Deduplicated kept-picture refs (`life:file:file_<64 hex>`) from `request.lifeLinks` in order. */
        fun contextPictures(card: String, lifeLinks: List<RequestForOwner.LifeLink>?): RequestMediaGallery {
            if (card.isEmpty() || lifeLinks.isNullOrEmpty()) return RequestMediaGallery(emptyList())
            val seen = mutableSetOf<String>()
            val items = mutableListOf<RequestMediaItem>()
            for (link in lifeLinks) {
                if (link.kind != RequestForOwner.LifeLink.Kind.FILE) continue
                val file = ThreadFile.madePicture(link.ref) ?: continue
                if (!seen.add(file.id)) continue
                val src = RequestMediaItem.Source.RequestFile(card, file.id)
                items += RequestMediaItem(id = src.stableID, name = "Photo", source = src)
            }
            return RequestMediaGallery(items)
        }

        /** All bound review files (images and PDFs) ordered changed-first while preserving each file's server index. */
        fun reviewFiles(card: String, files: List<RequestForOwner.ReviewFile>?): RequestMediaGallery {
            if (card.isEmpty() || files.isNullOrEmpty()) return RequestMediaGallery(emptyList())
            val ordered = files.filter { it.isChanged } + files.filterNot { it.isChanged }
            val items = ordered.map { file ->
                val name = file.name.trim().ifEmpty { if (file.isPDF) "Document.pdf" else "Photo" }
                val src = RequestMediaItem.Source.ReviewFile(card, file.index, file.sha256, file.mime)
                RequestMediaItem(
                    id = src.stableID,
                    name = name,
                    source = src,
                    label = file.label,
                    isChanged = file.isChanged,
                    optionId = file.optionId,
                    isAvailable = file.isAvailable,
                    mime = file.mime,
                    size = file.size,
                    fileID = file.id.ifEmpty { null },
                )
            }
            return RequestMediaGallery(items)
        }

        fun reviewPhotos(card: String, files: List<RequestForOwner.ReviewFile>?): RequestMediaGallery =
            RequestMediaGallery(reviewFiles(card, files).items.filter { it.isPhoto })

        fun reviewDocuments(card: String, files: List<RequestForOwner.ReviewFile>?): List<RequestMediaItem> =
            reviewFiles(card, files).items.filterNot { it.isPhoto }

        fun overflowBadge(overflowCount: Int): String? = if (overflowCount > 0) "+$overflowCount" else null

        fun tileAccessibilityLabel(
            item: RequestMediaItem,
            index: Int,
            total: Int,
            overflowCount: Int,
            isOverflowTile: Boolean,
            state: RequestMediaLoadState,
        ): String {
            val parts = mutableListOf<String>()
            parts += when (state) {
                RequestMediaLoadState.FAILED -> "Couldn’t load ${item.name}"
                RequestMediaLoadState.LOADING -> "${item.name}, loading"
                RequestMediaLoadState.LOADED -> item.name
            }
            if (item.isChanged) parts += "updated"
            item.label?.trim()?.takeIf { it.isNotEmpty() }?.let { parts += it }
            if (total > 1) parts += "photo ${index + 1} of $total"
            if (isOverflowTile && overflowCount > 0) parts += "plus $overflowCount more"
            return parts.joinToString(", ")
        }
    }
}
