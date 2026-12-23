package com.ericedouard.life.pendant

/** The first upgrade preserves a running recorder; after that Life owns the switch. Null means no change. */
internal data class SyncSetting(val syncOnForLife: Boolean? = null, val syncHere: Boolean? = null) {
    companion object {
        /** Server-followed success is not a new owner pick; a refused permission must still turn Life off. */
        fun shouldNotifyLife(notifyLife: Boolean, permissionRefused: Boolean = false): Boolean =
            notifyLife || permissionRefused


        fun of(isKept: Boolean, isOn: Boolean, lifeOn: Boolean?): SyncSetting =
            if (!isKept && isOn && lifeOn != true) SyncSetting(syncOnForLife = true)
            else SyncSetting(syncHere = lifeOn?.takeIf { it != isOn })
    }
}
