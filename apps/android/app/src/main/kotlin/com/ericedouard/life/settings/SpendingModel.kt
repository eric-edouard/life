package com.ericedouard.life.settings

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.connector.readModelSpending
import java.time.YearMonth

/** What Life itself used, this month and the four before, kept for every AI usage page of one pairing. */
class SpendingModel(private val api: () -> LifeAPI?) {
    /** This month's; null when it isn't known. */
    var now by mutableStateOf<ModelSpending?>(null)
        private set
    /** This month was asked for, and Life answered or not. */
    var hasRead by mutableStateOf(false)
        private set
    /** The month `now` is of. */
    private var month: YearMonth? = null
    /** A month that is over is read once. */
    private val over = mutableStateMapOf<YearMonth, AiMonth>()
    private var pairingId: String? = null

    /** This month last; an earlier one not read yet is left out, never shown as empty. */
    fun months(current: YearMonth): List<AiMonth> =
        over.values.filter { it.month < current && it.month >= current.minusMonths(EARLIER) } + AiMonth.of(current, now.takeIf { month == current })

    suspend fun refresh(current: YearMonth = YearMonth.now()) {
        val api = api()
        if (api?.pairingId != pairingId || month != current) {
            if (api?.pairingId != pairingId) over.clear()
            pairingId = api?.pairingId
            month = current
            now = null
            hasRead = false
        }
        if (api == null) return
        val read = read(api, null)
        if (api()?.pairingId != api.pairingId) return
        read?.let { now = it }
        hasRead = true
    }

    /** The months before `current`, the newest first; it stops at the first Life doesn't answer. */
    suspend fun refreshEarlier(current: YearMonth = YearMonth.now()) {
        val api = api()?.takeIf { it.pairingId == pairingId } ?: return
        for (back in 1..EARLIER) {
            val month = current.minusMonths(back)
            if (month in over) continue
            val read = read(api, month) ?: return
            if (api()?.pairingId != api.pairingId) return
            over[month] = AiMonth.of(month, read)
        }
    }

    private suspend fun read(api: LifeAPI, month: YearMonth?): ModelSpending? = try {
        api.readModelSpending(month)
    } catch (_: LifeError) {
        null
    }

    private companion object {
        const val EARLIER = 4L
    }
}
