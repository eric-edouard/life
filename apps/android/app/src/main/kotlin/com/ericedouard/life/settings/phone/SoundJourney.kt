package com.ericedouard.life.settings.phone

import com.ericedouard.life.pendant.LatestTurns

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.ericedouard.life.R
import com.ericedouard.life.pendant.PendantStatus
import com.ericedouard.life.pendant.RecordingState
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Panel
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.small

/**
 * Pure sound journey state (Pendant -> Phone -> Computer), ported from `SoundJourney.swift` (row C33).
 * Invariant: a paused pendant is a choice, NEVER a warning (`Standing.Paused.needsOwner == false`).
 * Nothing unknown is ever reported as caught up.
 */
data class SoundJourney(
    val holdings: Map<Place, Holding>,
    val standing: Standing,
) {
    enum class Place(val label: String) {
        Pendant("Pendant"),
        Phone("Phone"),
        Computer("Computer"),
    }

    sealed interface Holding {
        data object Nothing : Holding
        data class Some(val millis: Long?) : Holding
        data object Unknown : Holding

        val caption: String
            get() = when (this) {
                is Some -> millis?.let(::heldWords) ?: "Queued"
                Nothing -> "Nothing waiting"
                Unknown -> "Unknown"
            }

        val isLit: Boolean get() = this is Some
    }

    sealed interface Standing {
        data object CaughtUp : Standing
        data object Paused : Standing
        data class GaveUp(val millis: Long) : Standing
        data object LeavingPendant : Standing
        data object Cooling : Standing
        data object LeavingPhone : Standing
        data object GettingWords : Standing
        data class WordsLate(val sinceLabel: String?) : Standing
        data object TranscriptionOff : Standing
        data object ComputerAway : Standing
        data object NotPaired : Standing
        data object PendantAway : Standing
        data object WaitingForSync : Standing
        data object BetweenSyncs : Standing
        data object UploadFailed : Standing
        data object Checking : Standing

        /** Owner action required; a paused pendant is a choice, never a warning. */
        val needsOwner: Boolean
            get() = this is TranscriptionOff || this is NotPaired || this is ComputerAway

        val words: String
            get() = when (this) {
                CaughtUp -> "All caught up"
                Paused -> "Pendant paused"
                is GaveUp -> "${heldWords(millis)} failed to transcribe"
                LeavingPendant -> "Syncing from pendant"
                Cooling -> "Waiting for your phone to cool down"
                LeavingPhone -> "Uploading to your computer"
                GettingWords -> "Transcribing"
                is WordsLate -> if (sinceLabel != null) "Transcription delayed, oldest from $sinceLabel" else "Transcription delayed"
                TranscriptionOff -> "Transcription is off. Audio is saved."
                ComputerAway -> "Computer offline. Uploads paused."
                NotPaired -> "No computer connected"
                BetweenSyncs -> "Syncs automatically while open"
                UploadFailed -> "Upload failed. Retrying."
                WaitingForSync -> "Waiting for next sync"
                PendantAway -> "Waiting for pendant"
                Checking -> "Checking…"
            }
    }

    /** How it goes; with the computer away, how much waits for it, so the number under Phone explains itself. */
    val line: String
        get() {
            val held = (holding(Place.Phone) as? Holding.Some)?.millis
            return if (standing == Standing.ComputerAway && held != null) "Computer offline. ${heldWords(held)} waiting to upload." else standing.words
        }

    fun holding(place: Place): Holding = holdings[place] ?: Holding.Unknown

    fun isMoving(from: Place): Boolean = when (from) {
        Place.Pendant -> standing == Standing.LeavingPendant
        Place.Phone -> standing == Standing.LeavingPhone
        Place.Computer -> standing == Standing.GettingWords
    }

    companion object {
        const val PASSING_MILLIS = 5_000L
        const val LATE_AFTER_MILLIS = 10L * 60L * 1_000L

        fun heldWords(millis: Long): String {
            val seconds = (millis / 1_000L).coerceAtLeast(0L)
            if (seconds < 60L) return "$seconds sec"
            val minutes = seconds / 60L
            val hours = minutes / 60L
            val remMinutes = minutes % 60L
            return when {
                hours == 0L -> "$minutes min"
                remMinutes == 0L -> if (hours == 1L) "1 hr" else "$hours hr"
                else -> "$hours hr $remMinutes min"
            }
        }

        fun compute(
            status: PendantStatus,
            hasPendant: Boolean,
            wordless: LatestTurns.Wordless?,
            isPaired: Boolean,
            isComputerAway: Boolean,
            nowMillis: Long,
            betweenSyncs: Boolean = false,
            isCooling: Boolean = false,
            formatTime: (Long) -> String = { "" },
        ): SoundJourney {
            val pendantLeftPages = status.catchUp?.left ?: if (status.link.isUp) 0L else null
            val pendantMillis = pendantLeftPages?.let { if (status.recordMillis > 0L) it * status.recordMillis else null }
            val pendant: Holding = when {
                !hasPendant -> Holding.Nothing
                pendantLeftPages == null -> Holding.Unknown
                pendantLeftPages == 0L || (pendantMillis != null && pendantMillis <= PASSING_MILLIS) -> Holding.Nothing
                else -> Holding.Some(pendantMillis)
            }

            val phoneMillis = if (status.queued > 0L && status.recordMillis > 0L) status.queued * status.recordMillis else 0L
            val phone: Holding = when {
                phoneMillis > PASSING_MILLIS -> Holding.Some(phoneMillis)
                status.queued > 0L && status.recordMillis <= 0L -> Holding.Some(null)
                else -> Holding.Nothing
            }

            val wordlessMillis = wordless?.let { (it.seconds * 1_000.0).toLong() }
            val computer: Holding = when {
                wordless == null || isComputerAway -> Holding.Unknown
                wordlessMillis != null && wordlessMillis > PASSING_MILLIS -> Holding.Some(wordlessMillis)
                else -> Holding.Nothing
            }

            val waitingSince = wordless?.waitingSinceMillis
            val isPaused = status.recording is RecordingState.Paused
            val uploadFailed = status.uploadError != null
            val gaveUpMillis = wordless?.let { (it.gaveUpSeconds * 1_000.0).toLong() } ?: 0L

            val standing = when {
                !isPaired -> Standing.NotPaired
                isComputerAway -> Standing.ComputerAway
                wordless?.blockedBy == LatestTurns.Wordless.Blocker.TranscriptionOff -> Standing.TranscriptionOff
                wordless?.blockedBy == LatestTurns.Wordless.Blocker.Unknown ->
                    Standing.WordsLate(waitingSince?.let(formatTime)?.takeIf { it.isNotBlank() })
                waitingSince != null && nowMillis - waitingSince > LATE_AFTER_MILLIS ->
                    Standing.WordsLate(formatTime(waitingSince).takeIf { it.isNotBlank() })
                uploadFailed -> Standing.UploadFailed
                isCooling && phoneMillis > 0L -> Standing.Cooling
                pendant is Holding.Some && !betweenSyncs ->
                    if (status.syncing) Standing.LeavingPendant else Standing.WaitingForSync
                phone is Holding.Some -> Standing.LeavingPhone
                computer is Holding.Some -> Standing.GettingWords
                isPaused -> Standing.Paused
                hasPendant && pendant == Holding.Unknown && !betweenSyncs -> Standing.PendantAway
                phone == Holding.Unknown || computer == Holding.Unknown -> Standing.Checking
                gaveUpMillis > PASSING_MILLIS -> Standing.GaveUp(gaveUpMillis)
                betweenSyncs -> Standing.BetweenSyncs
                else -> Standing.CaughtUp
            }
            return SoundJourney(
                holdings = mapOf(Place.Pendant to pendant, Place.Phone to phone, Place.Computer to computer),
                standing = standing,
            )
        }
    }
}

/** Visual 3-stop journey (`Pendant -> Phone -> Computer`) using Life's quiet fill tokens (no borders/shadows). */
@Composable
internal fun SoundJourneyView(journey: SoundJourney) {
    val brand = Brand.current
    Panel {
        Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                JourneyStop(SoundJourney.Place.Pendant, journey.holding(SoundJourney.Place.Pendant), R.drawable.ic_pendant)
                JourneyDots(Modifier.weight(1f), isActive = journey.isMoving(SoundJourney.Place.Pendant))
                JourneyStop(SoundJourney.Place.Phone, journey.holding(SoundJourney.Place.Phone), R.drawable.ic_phone)
                JourneyDots(Modifier.weight(1f), isActive = journey.isMoving(SoundJourney.Place.Phone))
                JourneyStop(SoundJourney.Place.Computer, journey.holding(SoundJourney.Place.Computer), R.drawable.ic_mark)
            }
            BasicText(
                journey.line,
                style = body(if (journey.standing.needsOwner) brand.flag else brand.muted).copy(textAlign = TextAlign.Center),
                modifier = Modifier.fillMaxWidth(),
            )
        }
    }
}

@Composable
private fun JourneyStop(place: SoundJourney.Place, holding: SoundJourney.Holding, iconRes: Int) {
    val brand = Brand.current
    Column(
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(4.dp),
        modifier = Modifier.semantics(mergeDescendants = true) {
            contentDescription = "${place.label}: ${holding.caption}"
        },
    ) {
        Box(
            Modifier
                .size(36.dp)
                .clip(CircleShape)
                .background(if (holding.isLit) brand.ink else brand.tint),
            contentAlignment = Alignment.Center,
        ) {
            Icon(
                painterResource(iconRes),
                contentDescription = null,
                modifier = Modifier.size(16.dp),
                tint = if (holding.isLit) brand.page else brand.ink,
            )
        }
        BasicText(place.label, style = small(brand.ink))
        // A tick where nothing waits, in the caption's own room, so a number arriving moves nothing.
        if (holding == SoundJourney.Holding.Nothing) {
            Box(contentAlignment = Alignment.Center) {
                BasicText("0", Modifier.alpha(0f), style = small(brand.muted))
                Icon(painterResource(R.drawable.ic_tick), contentDescription = null, Modifier.size(14.dp), tint = brand.muted)
            }
        } else {
            BasicText(holding.caption, style = small(if (holding.isLit) brand.ink else brand.muted))
        }
    }
}

@Composable
private fun JourneyDots(modifier: Modifier, isActive: Boolean) {
    val brand = Brand.current
    Row(modifier, horizontalArrangement = Arrangement.spacedBy(6.dp, Alignment.CenterHorizontally)) {
        repeat(4) {
            Box(
                Modifier
                    .size(4.dp)
                    .clip(CircleShape)
                    .background(if (isActive) brand.ink else brand.muted.copy(alpha = 0.35f)),
            )
        }
    }
}
