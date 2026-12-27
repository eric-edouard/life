package com.ericedouard.life.matters

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.text.BasicText
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.ericedouard.life.App
import com.ericedouard.life.shell.Page
import com.ericedouard.life.shell.PageFrame
import com.ericedouard.life.shell.ScrollingColumn
import com.ericedouard.life.ui.*
import kotlinx.coroutines.CancellationException

internal fun ProjectInFull.visibleMatters(hidden: Set<String>, revealing: Boolean) =
    if (revealing) matters else matters.filterNot { it.id in hidden }

internal data class ProjectPage(val id: String, val name: String) : Page {
    @Composable override fun Content(app: App) {
        var value by remember(id) { mutableStateOf<ProjectInFull?>(null) }
        var attempt by remember { mutableIntStateOf(0) }
        var failed by remember { mutableStateOf(false) }
        val away = app.thread.outOfReachSince != null
        LaunchedEffect(id, attempt, away) {
            if (value != null) return@LaunchedEffect
            failed = false
            try {
                value = app.store.api()?.readProject(id)
                failed = value == null
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                failed = true
            }
        }
        val read = value
        PageFrame(app, read?.project?.name ?: name) { padding ->
            ScrollingColumn(padding) {
                when {
                    read != null -> {
                        when (read.project.status) {
                            "parked" -> QuietNote("Parked")
                            "done" -> QuietNote("Done")
                            "dropped" -> QuietNote("Dropped")
                        }
                        read.project.goal?.let { QuietNote(it) }
                        read.project.situation?.joinToString("\n\n") { it.markdown }?.takeIf { it.isNotBlank() }?.let { MarkdownWords(it) }
                        val rows = read.visibleMatters(app.hiddenInLife?.allHiddenMatterIDs.orEmpty(), app.hidden.showsHiddenInLife)
                        if (rows.isNotEmpty()) SectionHeading("Matters")
                        for (row in rows) {
                            BasicText(row.name, Modifier.fillMaxWidth().clickable { app.pages.open(MatterPage(row.id, row.name)) }
                                .padding(vertical = 12.dp), style = body(Brand.current.ai))
                        }
                    }
                    failed || away -> {
                        QuietNote(if (away) "Your computer isn’t answering." else "Couldn’t read this project.")
                        Pill("Try again", false) { attempt++ }
                    }
                    else -> CircularProgressIndicator(color = Brand.current.muted)
                }
            }
        }
    }
}
