import { appendJsonl } from "../../core/jsonl";
import { PluginSource } from "../../records/plugin-source";
import { PLUGIN_SOURCES } from "../store/memory-paths";

/** Appends plugin sources' kind and label when they differ from their last line, so memory survives a gone plugin. */
export const recordPluginSources = (lines: PluginSource[]) =>
  appendJsonl(PLUGIN_SOURCES, PluginSource, lines);
