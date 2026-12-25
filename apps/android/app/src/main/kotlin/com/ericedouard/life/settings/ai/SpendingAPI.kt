package com.ericedouard.life.settings.ai

import java.time.YearMonth
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.failingAsLifeError

/** What Life used and was charged in `month`, this one when null (`read_model_spending`). */
suspend fun LifeAPI.readModelSpending(month: YearMonth? = null): ModelSpending {
    val text = call("read_model_spending", buildJsonObject { month?.let { put("month", it.toString()) } })
    return withContext(Dispatchers.Default) { failingAsLifeError { LifeAPI.json.decodeFromString<ModelSpending>(text) } }
}
