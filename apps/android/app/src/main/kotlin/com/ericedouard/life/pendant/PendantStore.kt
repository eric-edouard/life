package com.ericedouard.life.pendant

import com.ericedouard.life.press.Presses

import android.content.Context
import android.content.SharedPreferences
import android.content.pm.PackageManager
import androidx.core.content.edit
import com.ericedouard.life.pendant.BatteryLife.seeing
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.updateAndGet
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

/**
 * The recorder's side of what the phone keeps: the paired Omi, the flash life, the last record stored and whether sync
 * is on. `status` is what the screens show, kept current by the service.
 */
class PendantStore(private val prefs: SharedPreferences) {
    /** Whether the owner turned sync on: a reboot starts it again only then (`BootReceiver`). Life keeps it too
     * (`phone.androidSyncOn`); this is its copy for a reboot, with no network yet. */
    val isSyncOn: Boolean get() = prefs.getBoolean("syncOn", false)

    /** `isSyncOn`, as it changes. */
    val syncOn = MutableStateFlow(isSyncOn)

    /** His switch as he last set it here, until Life has it; null when nothing is owed. */
    val syncOwed: Boolean? get() = if (prefs.contains("syncOwed")) prefs.getBoolean("syncOwed", false) else null

    /** Whether Life ever had this phone's sync switch: until then the phone's own goes up, then Life's wins. */
    val isSyncOnKept: Boolean get() = prefs.getBoolean("syncOnKept", false)

    /** The switch and what Life is owed of it, in one write; `owed` null leaves what is owed as it is. */
    fun setSync(isOn: Boolean, owed: Boolean?) {
        prefs.edit(commit = true) {
            putBoolean("syncOn", isOn)
            owed?.let { putBoolean("syncOwed", it) }
        }
        syncOn.value = isOn
    }

    /** Life has the switch at `isOn`: that is no longer owed, unless he set it otherwise since. */
    fun syncKept(isOn: Boolean) = prefs.edit(commit = true) {
        if (syncOwed == isOn) remove("syncOwed")
        putBoolean("syncOnKept", true)
    }

    /** Whether sync was on when the owner forgot their pendant: recordings waiting in the outbox keep uploading without
     * a pendant only then. False when no such record exists so a held backlog never uploads unexpectedly. */
    var uploadAfterForget: Boolean
        get() = prefs.getBoolean("uploadAfterForget", false)
        set(value) = prefs.edit(commit = true) { putBoolean("uploadAfterForget", value) }

    /** Sync is on only because he looks for his Omi in setup: leaving before he picks one undoes it. */
    var isOnToLook: Boolean
        get() = prefs.getBoolean("syncOnToLook", false)
        set(value) = prefs.edit(commit = true) { putBoolean("syncOnToLook", value) }

    /** The Omi's Bluetooth address, confirmed in Recorder: the service connects to it only. */
    var recorder: String?
        get() = prefs.getString("confirmedRecorder", null)
        set(value) {
            val isAnother = !value.equals(recorder, ignoreCase = true)
            prefs.edit(commit = true) {
                putString("confirmedRecorder", value)
                // What was learned is that Omi's own.
                if (isAnother) {
                    remove("omiFacts"); remove("batterySteps"); remove("lastRecordAt"); remove("updatesNotInstalled")
                    remove("lastLightBrightnessSent"); remove("recordingBefore")
                }
            }
            if (isAnother) {
                recording = newRecordingControl(null)
                change {
                    it.copy(
                        link = PendantLink.Away, omi = OmiFacts(), recordMillis = OmiRecord.MILLIS, recording = RecordingState.Unknown,
                        failure = null, catchUp = null, apartSince = null, emptyDrains = 0,
                    )
                }
            }
            chosen.value = value
        }

    /** `recorder`, as it changes. */
    val chosen = MutableStateFlow(recorder)

    /** What `recorder` is. Set before it: the service connects as soon as that changes. */
    var kind: PendantKind
        get() = PendantKind.entries.firstOrNull { it.name == prefs.getString("recorderKind", null) } ?: PendantKind.Omi
        set(value) = prefs.edit(commit = true) { putString("recorderKind", value.name) }

    /** When a copy last brought something new: connected alone doesn't mean the Omi records. 0 before the first. */
    var lastRecordAt: Long
        get() = prefs.getLong("lastRecordAt", 0)
        set(value) = prefs.edit(commit = true) { putLong("lastRecordAt", value) }

    /** How many firmware updates ended with this Omi still on its old one: a second is the last. */
    var updatesNotInstalled: Int
        get() = prefs.getInt("updatesNotInstalled", 0)
        set(value) = prefs.edit(commit = true) { putInt("updatesNotInstalled", value) }

    /** The ring number of the newest record stored in this flash life; -1 before the first. */
    var lastSeq: Long
        get() = prefs.getLong("lastSeq", -1)
        set(value) = prefs.edit(commit = true) { putLong("lastSeq", value) }

    val lifeBase: Long get() = Band.base(bands.life)

    private var bands: Bands
        get() = prefs.getLong("life", 0).let { Bands(it, maxOf(it, prefs.getLong("bands", 0))) }
        set(value) = prefs.edit(commit = true) {
            putLong("life", value.life)
            putLong("bands", value.highest)
        }

    /** The address of the Omi whose ring the flash life holds; null before the first copy. */
    var lifeOmi: String?
        get() = prefs.getString("lifeOmi", null)
        set(value) = prefs.edit(commit = true) { putString("lifeOmi", value) }

    /** The newest record of the flash life that went to the one source every Omi shared: that source keeps it, also when it is
     * copied again, and what follows goes to the Omi's own. -1 in a life begun since; null until the first copy of this app. */
    var sharedThrough: Long?
        get() = if (prefs.contains("sharedThrough")) prefs.getLong("sharedThrough", -1) else null
        set(value) = prefs.edit(commit = true) { if (value != null) putLong("sharedThrough", value) else remove("sharedThrough") }

    /** The ring id the flash life holds records of, on custody firmware (3.0.24); null before. */
    val ringId: Long? get() = if (prefs.contains("ringId")) prefs.getLong("ringId", 0) else null

    /** Ring-number boundaries saved whenever a pre-custody Omi live session opens (`end` = `INFO.write`, `base` = the
     * earlier offline band's base), so interrupted pre-live ring records stay in their original band while post-live
     * offline records land above the live band (`SourceStore.startOmiLive` / `unnamedOmiRing` counterpart). */
    @Serializable data class RingBoundary(val end: Long, val base: Long)

    var ringBoundaries: List<RingBoundary>
        get() = kept<List<RingBoundary>>("ringBoundaries").orEmpty()
        private set(value) = prefs.edit(commit = true) {
            if (value.isEmpty()) remove("ringBoundaries") else putString("ringBoundaries", Json.encodeToString(value))
        }

    /** The band base for offline ring sequence `seq` in the active unnamed Omi life. */
    fun ringBaseFor(seq: Long): Long {
        for (boundary in ringBoundaries) {
            if (seq < boundary.end) return boundary.base
        }
        return lifeBase
    }

    /** Highest `INFO.write` boundary recorded across intervening pre-custody live sessions, or null. */
    val highestRingBoundary: Long? get() = ringBoundaries.lastOrNull()?.end

    /** Allocates a disjoint band for phone-persisted Omi live records. On unnamed pre-custody rings (`ringId == null`),
     * also reserves the band immediately above it for post-live offline ring records (`ringWrite` boundary) so
     * chronological page order stays `earlierOffline < live < laterOffline` without touching `lastSeq`. */
    fun startLiveBand(omi: String, ringWrite: Long?): Long {
        val liveBand = bands.highest + 1
        val liveBase = Band.base(liveBand)
        if (ringId == null && ringWrite != null) {
            val previousBase = lifeBase
            val postLiveBand = liveBand + 1
            val updatedBoundaries = (ringBoundaries + RingBoundary(end = ringWrite, base = previousBase)).takeLast(64)
            prefs.edit(commit = true) {
                putLong("life", postLiveBand)
                putLong("bands", postLiveBand)
                if (lifeOmi == null) putString("lifeOmi", omi)
                putString("ringBoundaries", Json.encodeToString(updatedBoundaries))
            }
        } else {
            bands = bands.copy(highest = liveBand)
        }
        return liveBase
    }

    /** A cleared ring restarts its numbers at 0 (and, on custody firmware, takes a new `ringId`): its records go into
     * the next band, so no index is reused. Another Omi's do too: `omi` is the ring's. */
    fun newLife(omi: String, ringId: Long?, flashLife: String? = null) {
        val next = bands.newLife()
        prefs.edit(commit = true) {
            putLong("life", next.life)
            putLong("bands", next.highest)
            putLong("lastSeq", -1)
            putString("lifeOmi", omi)
            putLong("sharedThrough", -1)
            putString("flashLife", flashLife)
            remove("ringBoundaries")
            if (ringId != null) putLong("ringId", ringId) else remove("ringId")
        }
    }

    /** A fresh band for the pages from a 409 at `conflict` on, and its base (`Bands.rebanded`). What times them follows. */
    fun rebandFrom(conflict: Long): Long = bands.rebanded(conflict).let { (next, base) ->
        bands = next
        clockAnchors += clockAnchors.filter { Band.of(it.page) == Band.of(conflict) }.map { it.copy(page = base + Band.seq(it.page)) }
        base
    }

    /** What a Limitless Pendant says of itself in this flash life (`LimitlessInfo.flashLife`); null until it does. */
    var flashLife: String?
        get() = prefs.getString("flashLife", null)
        set(value) = prefs.edit(commit = true) { putString("flashLife", value) }

    /** The newest start a Limitless Pendant's pages came from; null before the first. */
    var pendantBoot: Long?
        get() = if (prefs.contains("pendantBoot")) prefs.getLong("pendantBoot", 0) else null
        set(value) = prefs.edit(commit = true) { if (value != null) putLong("pendantBoot", value) else remove("pendantBoot") }

    /** One for each time this phone set a Limitless Pendant's clock, oldest first; the last few hundred. */
    var clockAnchors: List<ClockAnchor> = kept("clockAnchors") ?: emptyList()
        @Synchronized get
        @Synchronized set(value) {
            field = value.takeLast(MAX_ANCHORS)
            prefs.edit(commit = true) { putString("clockAnchors", Json.encodeToString(field)) }
        }

    private inline fun <reified T> kept(key: String): T? =
        prefs.getString(key, null)?.let { runCatching { Json.decodeFromString<T>(it) }.getOrNull() }

    var lastUpload: Long
        get() = prefs.getLong("lastUpload", 0)
        set(value) = prefs.edit(commit = true) { putLong("lastUpload", value) }

    /** What the pendant last said of itself, for the screens and after a restart. */
    private val omiFacts: OmiFacts
        get() = kept("omiFacts") ?: OmiFacts()

    /** How its battery went, for how long it lasts (`BatteryLife`). */
    var batterySteps: List<BatteryStep>
        get() = kept<List<BatteryStep>>("batterySteps").orEmpty()
        private set(value) = prefs.edit(commit = true) { putString("batterySteps", Json.encodeToString(value)) }

    fun batteryRead(battery: OmiBattery, now: Long) {
        val steps = batterySteps
        val seen = steps.seeing(battery.percent, battery.isCharging, status.value.omi.batteryAt, now)
        if (seen != steps) batterySteps = seen
        change { it.copy(omi = it.omi.copy(battery = battery.percent, isCharging = battery.isCharging, batteryAt = now)) }
    }

    val status by lazy { MutableStateFlow(PendantStatus(omi = omiFacts, lastUpload = lastUpload.takeIf { it > 0 })) }

    val nextCopy = NextCopy()

    val presses = Presses(prefs) { android.util.Log.w("Pendant", "Could not save button state on disk") }

    /** Over its links: a Limitless Pendant says its last press again on each. */
    val pressGate = PressGate()

    /** Fallback mode from the previous link/launch; never sets state until a drain says nothing. */
    var recordingBefore: RecordingSign?
        get() = kept("recordingBefore")
        set(value) = prefs.edit(commit = true) {
            if (value != null) putString("recordingBefore", Json.encodeToString(value)) else remove("recordingBefore")
        }

    fun newRecordingControl(initialBefore: RecordingSign? = recordingBefore): RecordingControl =
        RecordingControl(initialBefore) { recordingBefore = it }

    /** What is known of a Limitless Pendant's recording, over its links; another one's begins anew (`LimitlessCopies.beginLife`). */
    @Volatile var recording = newRecordingControl()

    /** His Recording switch, true to record: taken by the link that is up, never kept for a later one. */
    val recordingAsked = Channel<Boolean>(Channel.CONFLATED)

    /** Numbered DeviceStatus probe asked at a button press while live, never overlapping another query or copy. */
    class PressStatusProbe(val result: CompletableDeferred<LimitlessStatus?> = CompletableDeferred())

    val pressStatusAsked = Channel<PressStatusProbe>(Channel.CONFLATED)

    /** Last LED brightness (0..100) successfully sent to the current pendant; null until sent or after switching pendants. */
    var lastLightBrightnessSent: Int?
        get() = if (prefs.contains("lastLightBrightnessSent")) prefs.getInt("lastLightBrightnessSent", 0) else null
        set(value) = prefs.edit(commit = true) {
            if (value != null) putInt("lastLightBrightnessSent", value) else remove("lastLightBrightnessSent")
        }

    /** Live LED brightness updates (0..100) from Settings while a pendant link is up. */
    val lightAsked = Channel<Int>(Channel.CONFLATED)

    /** Changes what is known, keeping what the pendant said of itself. */
    fun change(next: (PendantStatus) -> PendantStatus) {
        val before = status.value.omi
        val after = status.updateAndGet(next).omi
        if (after != before) prefs.edit { putString("omiFacts", Json.encodeToString(after)) }
    }

    private companion object {
        const val MAX_ANCHORS = 300
    }
}

/** The three pendant states across onboarding, chrome, settings, and accessories. */
enum class PendantState {
    /** A known pendant is paired on this phone. */
    Paired,
    /** "Later", never answered, or forgot a pendant: pairing invitations stay, zero status/alerts. */
    Undecided,
    /** Explicit "No pendant" or device lacks Bluetooth LE hardware. */
    None;

    companion object {
        fun of(hasKnownPendant: Boolean, hasNoPendant: Boolean, hasBle: Boolean = true): PendantState = when {
            hasKnownPendant -> Paired
            !hasBle || hasNoPendant -> None
            else -> Undecided
        }
    }
}

/** Whether this Android device has Bluetooth LE hardware. */
fun Context.hasBluetoothLe(): Boolean =
    packageManager.hasSystemFeature(PackageManager.FEATURE_BLUETOOTH_LE)

/** The pendants this phone can hold. */
enum class PendantKind(
    val label: String,
    /** How it is started again without losing anything on it. */
    val restart: String,
) {
    Omi("Omi", "turn it off and on."),

    /** A press, then a hold through purple is its factory reset (`docs/voice/pendant.md`, "Button and lights"). */
    Limitless(
        "Limitless Pendant",
        "hold its button until red, release, hold until it goes off, then press. Never hold it until purple: that erases it.",
    ),
}
