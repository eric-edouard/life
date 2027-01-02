package com.ericedouard.life.health

import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.health.connect.client.PermissionController
import kotlinx.coroutines.launch

/** Health Connect's question, as setup and Settings ask it. */
class HealthRequest(val isAsking: Boolean, val ask: () -> Unit)

@Composable
fun rememberHealthRequest(health: HealthAccess, onAnswer: suspend (Set<String>) -> Unit): HealthRequest {
    val scope = rememberCoroutineScope()
    var isAsking by remember { mutableStateOf(false) }
    val launcher = rememberLauncherForActivityResult(PermissionController.createRequestPermissionResultContract()) { granted ->
        scope.launch {
            try {
                onAnswer(granted)
            } finally {
                isAsking = false
            }
        }
    }
    return HealthRequest(isAsking) {
        if (!isAsking) {
            isAsking = true
            if (runCatching { launcher.launch(HealthConnectReader.readPermissions) }.isFailure) {
                isAsking = false
                health.couldNotReach()
            }
        }
    }
}
