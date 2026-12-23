package com.ericedouard.life.connector

/** The newest version of this app his computer knows of; null: none, or it does not check (`host-update-routes.ts`). */
suspend fun LifeAPI.readNewestVersion(): String? = header("/host-update?phone=android", "Life-Android-Version")
