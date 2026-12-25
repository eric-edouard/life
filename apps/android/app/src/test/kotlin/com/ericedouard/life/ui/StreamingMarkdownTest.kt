package com.ericedouard.life.ui

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** Pure JVM tests for live-streaming Markdown splitting and tail healing (`#5532`). */
class StreamingMarkdownTest {
    @Test fun splitStreamingBlocksHandlesEmptySingleAndMultipleBlocks() {
        assertEquals(emptyList<String>() to "", splitStreamingBlocks(""))
        assertEquals(emptyList<String>() to "Still typing", splitStreamingBlocks("Still typing"))

        val (settled, active) = splitStreamingBlocks("First paragraph.\n\nSecond paragraph.\n\nTail")
        assertEquals(listOf("First paragraph.", "Second paragraph."), settled)
        assertEquals("Tail", active)
    }

    @Test fun splitStreamingBlocksKeepsTrailingBlankLinesFencesAndRelatedBlocksTogether() {
        val trailing = splitStreamingBlocks("Done paragraph.\n\n")
        assertEquals(emptyList<String>(), trailing.first)
        assertEquals("Done paragraph.\n\n", trailing.second)

        val fenced = "```kotlin\nval a = 1\n\nval b = 2\n```\n\nAfter"
        val (fencedSettled, fencedActive) = splitStreamingBlocks(fenced)
        assertEquals(listOf("```kotlin\nval a = 1\n\nval b = 2\n```"), fencedSettled)
        assertEquals("After", fencedActive)

        val quote = "> Hello there\n\n*Sam, Mail*\n\nNext"
        val (quoteSettled, quoteActive) = splitStreamingBlocks(quote)
        assertEquals(listOf("> Hello there\n\n*Sam, Mail*"), quoteSettled)
        assertEquals("Next", quoteActive)

        val looseList = "1. One\n\n2. Two\n\nAfter"
        val (listSettled, listActive) = splitStreamingBlocks(looseList)
        assertEquals(listOf("1. One\n\n2. Two"), listSettled)
        assertEquals("After", listActive)

        val indented = "- Parent\n\n  Child\n\nAfter"
        val (indentedSettled, indentedActive) = splitStreamingBlocks(indented)
        assertEquals(listOf("- Parent\n\n  Child"), indentedSettled)
        assertEquals("After", indentedActive)
    }

    @Test fun healStreamingTailClosesOrHidesUnclosedCodeFences() {
        assertEquals("", healStreamingTail("```kotlin"))
        assertEquals("Intro", healStreamingTail("Intro\n```kotlin"))
        assertEquals("```kotlin\nval x = 1\n```", healStreamingTail("```kotlin\nval x = 1"))
        assertEquals("~~~text\nline\n~~~", healStreamingTail("~~~text\nline"))
    }

    @Test fun healStreamingTailStripsDanglingHeadings() {
        assertEquals("", healStreamingTail("#"))
        assertEquals("", healStreamingTail("###"))
        assertEquals("Before", healStreamingTail("Before\n##"))
        assertEquals("## Real heading", healStreamingTail("## Real heading"))
    }

    @Test fun healStreamingTailRewritesIncompleteLinksAndImages() {
        assertEquals("See [note](life:streaming)", healStreamingTail("See [note](life:msg:123"))
        assertEquals("See [site](https://streaming.invalid)", healStreamingTail("See [site](https://example.org/pa"))
        assertEquals("See [shot](https://streaming.invalid)", healStreamingTail("See ![shot](https://example.org/a"))
        assertEquals("Done [ok](https://example.org)", healStreamingTail("Done [ok](https://example.org)"))
    }

    @Test fun healStreamingTailHealsInlineCodeAndEmphasis() {
        assertEquals("Run ", healStreamingTail("Run `"))
        assertEquals("Run `cmd`", healStreamingTail("Run `cmd"))
        assertEquals("Wait ", healStreamingTail("Wait **"))
        assertEquals("Wait **bold**", healStreamingTail("Wait **bold"))
        assertEquals("Wait ***both***", healStreamingTail("Wait ***both"))
        assertEquals("Wait **bold *it***", healStreamingTail("Wait **bold *it"))
        assertEquals("Wait ~~gone~~", healStreamingTail("Wait ~~gone"))
        assertEquals("Wait __under__", healStreamingTail("Wait __under"))

        // Leave valid non-emphasis punctuation untouched.
        assertEquals("* item", healStreamingTail("* item"))
        assertEquals("foo__bar", healStreamingTail("foo__bar"))
        assertEquals("2 * 3", healStreamingTail("2 * 3"))
        assertEquals("`a * b`", healStreamingTail("`a * b`"))
    }

    @Test fun streamingBlocksParsesHealedTailAndDropsBlankResults() {
        assertTrue(streamingBlocks("###").isEmpty())
        assertTrue(streamingBlocks("```kotlin").isEmpty())

        val blocks = streamingBlocks("Check **today")
        val words = (blocks.single() as MarkdownBlock.Words).words
        assertEquals("today", words.first { it.isBold }.text)

        val linkBlocks = streamingBlocks("Open [doc](life:msg:abc")
        val linkRun = (linkBlocks.single() as MarkdownBlock.Words).words.first { it.text == "doc" }
        assertEquals("life:streaming", linkRun.link)

        val webLinkBlocks = streamingBlocks("Open [site](https://example.org/part")
        val webLinkRun = (webLinkBlocks.single() as MarkdownBlock.Words).words.first { it.text == "site" }
        assertEquals("https://streaming.invalid", webLinkRun.link)
    }
}
