package com.ericedouard.life.connector

import com.ericedouard.life.voice.VoiceTurn
import kotlinx.serialization.Serializable

/** The last 30 days' times he said “Hey Life” and wasn't recognised (`read_hey_life_readiness`). */
suspend fun LifeAPI.readMissedWakes(): List<VoiceTurn> {
    val text = call("read_hey_life_readiness")
    return failingAsLifeError { LifeAPI.json.decodeFromString<Readiness>(text).missedWakeTurns }
}

@Serializable private data class Readiness(val missedWakeTurns: List<VoiceTurn>)
