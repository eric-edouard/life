// What a chat file token names inside one message (glossary "chat file token"): here, in core, so the token's sealing
// and the sources' `MessagingReads.fileOf` share one shape without core importing sources.

/** Which file of a message: its nth file, its link preview's image, its thumbnail, or the sticker it is. */
export type FilePart = { file: number } | "preview" | "thumbnail" | "sticker";
