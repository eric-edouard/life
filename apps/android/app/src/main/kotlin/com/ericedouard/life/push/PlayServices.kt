package com.ericedouard.life.push

import android.content.Context
import com.google.android.gms.common.ConnectionResult
import com.google.android.gms.common.GoogleApiAvailability

/** Whether Google's push can reach this phone. Without Play services Google is never asked for a token: none could work, and
 * what asking leaves at Google could not be deleted from here. Play services being updated counts. */
fun hasPlayServices(context: Context) = isPlayServices(GoogleApiAvailability.getInstance().isGooglePlayServicesAvailable(context))

internal fun isPlayServices(result: Int) =
    result != ConnectionResult.SERVICE_MISSING && result != ConnectionResult.SERVICE_INVALID && result != ConnectionResult.SERVICE_DISABLED

/** What a phone without them is told (the pendant's service still reads his thread, `SyncService`). */
const val NO_PLAY_SERVICES = "This phone has no Google Play services, so Life can only notify you while your pendant’s sync is on, a few minutes late."
