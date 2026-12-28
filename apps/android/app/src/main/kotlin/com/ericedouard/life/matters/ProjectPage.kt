package com.ericedouard.life.matters

import com.ericedouard.life.connector.OutOfReachReason

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.text.BasicText
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.shell.TabbedPages
import com.ericedouard.life.ui.*
import kotlinx.coroutines.CancellationException

internal fun ProjectInFull.visibleMatters(hidden: Set<String>, revealing: Boolean) =
    if (revealing) matters else matters.filterNot { it.id in hidden }

/** What a project is for, where it stands and its matters. A matter he hid since it was read is left out. */
@Composable
internal fun ProjectContent(id: String, api: () -> LifeAPI?, away: Boolean, hidden: Set<String>, revealing: Boolean, pages: TabbedPages, outOfReachReason: OutOfReachReason? = null, named: (String) -> Unit) {
    var read by remember(id) { mutableStateOf<ProjectInFull?>(null) }
    var attempt by remember { mutableIntStateOf(0) }
    var failed by remember { mutableStateOf(false) }
    LaunchedEffect(id, attempt, away) {
        if (read != null) return@LaunchedEffect
        failed = false
        try {
            read = api()?.readProject(id)
            read?.let { named(it.project.name) }
            failed = read == null
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            failed = true
        }
    }
    val full = read
    when {
        full != null -> {
            when (full.project.status) {
                "parked" -> QuietNote("Parked")
                "done" -> QuietNote("Done")
                "dropped" -> QuietNote("Dropped")
            }
            full.project.goal?.let { QuietNote(it) }
            full.project.situation?.joinToString("\n\n") { it.markdown }?.takeIf { it.isNotBlank() }?.let { MarkdownWords(it) }
            val rows = full.visibleMatters(hidden, revealing)
            if (rows.isNotEmpty()) SectionHeading("Matters")
            for (row in rows) {
                BasicText(row.name, Modifier.fillMaxWidth().clickable { pages.open(MatterPage(row.id, row.name)) }
                    .padding(vertical = 12.dp), style = body(Brand.current.ai))
            }
        }
        failed || away -> {
            val awayLine = (outOfReachReason ?: OutOfReachReason.NotAnswering).pageLoadLine
            QuietNote(if (away) awayLine else "Couldn’t read this project.")
            Pill("Try again", false) { attempt++ }
        }
        else -> CircularProgressIndicator(color = Brand.current.muted)
    }
}
