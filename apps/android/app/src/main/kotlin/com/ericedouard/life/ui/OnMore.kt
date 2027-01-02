package com.ericedouard.life.ui

import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue

/** Runs `then` each time `count` grows: not for the count a screen made again finds, nor for one that starts over. */
@Composable
internal fun OnMore(count: Int, then: () -> Unit) {
    var last by remember { mutableIntStateOf(count) }
    LaunchedEffect(count) {
        val isMore = count > last
        last = count
        if (isMore) then()
    }
}
