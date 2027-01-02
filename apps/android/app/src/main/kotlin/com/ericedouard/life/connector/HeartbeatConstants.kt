package com.ericedouard.life.connector

/** Shared heartbeat thresholds so `pendant/` and `settings/` stay decoupled. */
object HeartbeatConstants {
    const val PERIOD_MILLIS: Long = 6L * 60L * 60L * 1000L
    const val PHONE_LOW_BYTES: Long = 500L * 1024L * 1024L
}
