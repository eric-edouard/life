package com.ericedouard.life.onboarding

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch

/** Named beats of the onboarding stage choreography (`OnboardingBeat` in `OnboardingFlowMachine.swift`). */
enum class OnboardingBeat {
    InitialReveal,
    StageExit,
    StageHidden,
    StageSettle,
}

/** Default onboarding choreography durations matching iOS `Motion.onboardingTimings`. */
object OnboardingTimings {
    const val INITIAL_REVEAL_MS = 30L
    const val STAGE_EXIT_MS = 280L
    const val STAGE_HIDDEN_MS = 25L
    const val STAGE_SETTLE_MS = 360L

    val defaults: Map<OnboardingBeat, Long> = mapOf(
        OnboardingBeat.InitialReveal to INITIAL_REVEAL_MS,
        OnboardingBeat.StageExit to STAGE_EXIT_MS,
        OnboardingBeat.StageHidden to STAGE_HIDDEN_MS,
        OnboardingBeat.StageSettle to STAGE_SETTLE_MS,
    )
}

/**
 * Replayable transition ownership (`OnboardingFlowMachine.swift`): one coroutine job and a monotonic generation
 * fence every delayed stage effect, ensuring each step exits fully before the next enters.
 */
class OnboardingFlowMachine<S>(
    initialStage: S,
    private val scope: CoroutineScope,
    private val timings: Map<OnboardingBeat, Long> = OnboardingTimings.defaults,
    private val sleep: suspend (Long) -> Unit = { delay(it) },
) {
    var stage: S by mutableStateOf(initialStage)
        private set

    var isVisible: Boolean by mutableStateOf(false)

    /** `+1` advancing forward, `-1` stepping back. */
    var direction: Int by mutableIntStateOf(1)
        private set

    var isTransitioning: Boolean by mutableStateOf(false)
        private set

    private var job: Job? = null
    private var pendingTap: (() -> Unit)? = null
    private var generation: Long = 0L

    init {
        require(OnboardingBeat.entries.all { it in timings }) { "Missing onboarding timing beat" }
    }

    private suspend fun waitBeat(beat: OnboardingBeat) {
        val duration = timings.getValue(beat)
        if (duration > 0L) sleep(duration)
    }

    /** Waits one choreography beat, returning false if cancelled or superseded by a newer transition. */
    suspend fun pause(beat: OnboardingBeat): Boolean {
        val began = generation
        return try {
            waitBeat(beat)
            began == generation
        } catch (_: Throwable) {
            false
        }
    }

    /** Immediately jumps to [to] without exit/enter choreography, cancelling any in-flight transition. */
    fun reset(to: S) {
        cancel()
        stage = to
    }

    /** Cancels any in-flight transition and clears coalesced taps. */
    fun cancel() {
        generation += 1L
        job?.cancel()
        job = null
        pendingTap = null
        isTransitioning = false
    }

    /** First semantic tap wins; repeated taps coalesce until this stage settles and can act once. */
    fun whenSettled(action: () -> Unit) {
        if (isTransitioning) {
            if (pendingTap == null) pendingTap = action
        } else {
            action()
        }
    }

    /**
     * Sequences `StageExit` (280 ms) -> [beforeEnter] & stage swap -> `StageHidden` (25 ms) -> reveal ->
     * `StageSettle` (360 ms). Under [reduceMotion], swaps immediately without staggered wait beats.
     */
    fun transition(
        to: S,
        direction: Int,
        reduceMotion: Boolean = false,
        beforeEnter: (() -> Unit)? = null,
    ) {
        cancel()
        val began = generation
        this.direction = direction
        if (reduceMotion) {
            beforeEnter?.invoke()
            stage = to
            isVisible = true
            isTransitioning = false
            return
        }
        isTransitioning = true
        isVisible = false
        job = scope.launch {
            waitBeat(OnboardingBeat.StageExit)
            if (began != generation || !isActive) return@launch
            beforeEnter?.invoke()
            stage = to
            waitBeat(OnboardingBeat.StageHidden)
            if (began != generation || !isActive) return@launch
            isVisible = true
            waitBeat(OnboardingBeat.StageSettle)
            if (began != generation || !isActive) return@launch
            isTransitioning = false
            val tap = pendingTap
            pendingTap = null
            tap?.invoke()
        }
    }

    /** Suspends until the active transition finishes (used by tests). */
    suspend fun settled() {
        job?.join()
    }
}
