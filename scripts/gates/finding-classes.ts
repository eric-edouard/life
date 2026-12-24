// Single rule classification for all static gates (plan/2026-12-17-style-listed.md).
// "flag" keeps blocking until the owner decides otherwise.
// Unknown rules block. bun lint's rules carry their class as their level (oxlint.config.ts), so they are not here.

export type FindingClass = "blocks" | "listed";
export type FindingTool =
  | "dupes"
  | "fallow"
  | "periphery"
  | "swift-ast"
  | "swiftlint";

type RawClass = "blocks" | "flag" | "listed";

const SWIFTLINT_PREFIXES = ["ceiling/", "production/", "tests/"] as const;

const FALLOW_LISTED_CATEGORIES = new Set([
  "shallow-directory",
  "unused_class_members",
  "unused_component_emits",
  "unused_component_inputs",
  "unused_component_outputs",
  "unused_component_props",
  "unused_effect_layers",
  "unused_enum_members",
  "unused_exports",
  "unused_files",
  "unused_load_data_keys",
  "unused_namespace_members",
  "unused_server_actions",
  "unused_store_members",
  "unused_svelte_events",
  "unused_tagged_errors",
  "unused_types",
]);

const BASELINE_TOOLS: Record<string, FindingTool> = {
  "fallow-baseline.json": "fallow",
  "fallow-dupes-baseline.json": "dupes",
  "fallow-policy-baseline.json": "fallow",
  "periphery-baseline.json": "periphery",
  "swift-ast-baseline.json": "swift-ast",
  "swiftlint-baseline.json": "swiftlint",
};

const SWIFT_RULES: Record<string, RawClass> = {
  accessibility_label_for_image: "blocks",
  accessibility_trait_for_button: "blocks",
  anonymous_argument_in_multiline_closure: "listed",
  array_init: "listed",
  async_without_await: "listed",
  "ceiling/closure_body_length": "listed",
  "ceiling/cyclomatic_complexity": "listed",
  "ceiling/file_length": "listed",
  "ceiling/function_body_length": "listed",
  "ceiling/type_body_length": "listed",
  closure_body_length: "listed",
  contains_over_filter_is_empty: "listed",
  contains_over_range_nil_comparison: "listed",
  convenience_type: "listed",
  cyclomatic_complexity: "listed",
  discarded_notification_center_observer: "blocks",
  discouraged_default_parameter: "listed",
  discouraged_none_name: "blocks",
  discouraged_optional_boolean: "listed",
  discouraged_optional_collection: "listed",
  empty_collection_literal: "listed",
  empty_count: "listed",
  empty_string: "listed",
  enum_case_associated_values_count: "listed",
  explicit_acl: "listed",
  explicit_enum_raw_value: "listed",
  explicit_top_level_acl: "listed",
  explicit_type_interface: "listed",
  fatal_error_message: "listed",
  file_length: "listed",
  file_name: "listed",
  file_types_order: "listed",
  final_test_case: "listed",
  function_body_length: "listed",
  function_default_parameter_at_end: "listed",
  function_parameter_count: "listed",
  identifier_name: "listed",
  implicit_optional_initialization: "listed",
  implicitly_unwrapped_optional: "blocks",
  incompatible_concurrency_annotation: "flag",
  large_tuple: "listed",
  legacy_multiple: "listed",
  legacy_objc_type: "listed",
  local_doc_comment: "listed",
  missing_docs: "listed",
  multiple_closures_with_trailing_closure: "listed",
  nesting: "listed",
  no_empty_block: "listed",
  no_extension_access_modifier: "listed",
  no_grouping_extension: "listed",
  no_magic_numbers: "listed",
  non_overridable_class_declaration: "listed",
  object_literal: "listed",
  one_declaration_per_file: "listed",
  optional_data_string_conversion: "blocks",
  optional_enum_case_matching: "listed",
  orphaned_doc_comment: "listed",
  pattern_matching_keywords: "listed",
  prefer_asset_symbols: "listed",
  prefer_condition_list: "listed",
  prefer_key_path: "listed",
  prefer_self_in_static_references: "listed",
  prefer_zero_over_explicit_init: "listed",
  prefixed_toplevel_constant: "listed",
  private_swiftui_state: "flag",
  "production/force_try": "blocks",
  "production/force_unwrapping": "blocks",
  raw_value_for_camel_cased_codable_enum: "flag",
  redundant_nil_coalescing: "listed",
  redundant_self: "listed",
  redundant_type_annotation: "listed",
  required_deinit: "listed",
  shorthand_argument: "listed",
  sorted_enum_cases: "listed",
  static_over_final_class: "listed",
  strict_fileprivate: "listed",
  "swift-conditional-directive": "listed",
  "swift-json-decoder-only-in-wire": "listed",
  "swift-navigation-stack-only-in-router": "flag",
  "swift-no-ambient-now": "listed",
  "swift-no-async-orchestration-in-body": "flag",
  "swift-no-default-file-manager": "listed",
  "swift-no-detached-task": "blocks",
  "swift-no-detector-or-formatter-in-body": "listed",
  "swift-no-dispatch-main": "flag",
  "swift-no-fixed-height-or-single-line": "blocks",
  "swift-no-grab-bag-filenames": "listed",
  "swift-no-legacy-observation": "listed",
  "swift-no-literal-sleep": "listed",
  "swift-no-optional-pairing-target": "flag",
  "swift-no-raw-spacing-color-font": "listed",
  "swift-no-retired-glossary-symbols": "listed",
  "swift-no-standard-defaults": "listed",
  "swift-no-step-logic-in-setup-views": "listed",
  "swift-no-test-stopwatch": "listed",
  "swift-no-try-optional": "blocks",
  "swift-no-urlsession-in-views": "listed",
  "swift-preview-inside-debug": "listed",
  "swift-unchecked-sendable": "blocks",
  test_case_accessibility: "listed",
  "tests/force_try": "listed",
  "tests/force_unwrapping": "listed",
  trailing_closure: "listed",
  type_body_length: "listed",
  type_contents_order: "listed",
  type_name: "listed",
  unhandled_throwing_task: "blocks",
  unneeded_escaping: "listed",
  unneeded_throws_rethrows: "listed",
  unused_closure_parameter: "listed",
  unused_enumerated: "listed",
  unused_parameter: "listed",
  variable_shadowing: "listed",
  void_function_in_ternary: "listed",
};

/**
 * Whole steps whose findings (and tool crashes) are listed rather than blocking. Dupes is not one: its findings are
 * listed per key inside `checkFindingBaseline`, so a raised dupes ceiling still fails.
 */
export const LISTED_STEPS: ReadonlySet<string> = new Set(["swift format"]);

const resolveRaw = (raw: RawClass | undefined): FindingClass =>
  raw === "listed" ? "listed" : "blocks";

const swiftLintClassOf = (key: string): FindingClass => {
  const direct = SWIFT_RULES[key];
  if (direct !== undefined) {
    return resolveRaw(direct);
  }
  for (const prefix of SWIFTLINT_PREFIXES) {
    if (!key.startsWith(prefix)) {
      continue;
    }
    const stripped = SWIFT_RULES[key.slice(prefix.length)];
    if (stripped !== undefined) {
      return resolveRaw(stripped);
    }
  }
  return "blocks";
};

const swiftAstClassOf = (key: string): FindingClass => {
  const sep = key.indexOf(":");
  const rule = sep !== -1 ? key.slice(0, sep) : key;
  return resolveRaw(SWIFT_RULES[rule]);
};

const fallowClassOf = (key: string): FindingClass => {
  const sep = key.indexOf(":");
  const rest = sep !== -1 ? key.slice(sep + 1) : key;
  const nextSep = rest.indexOf(":");
  const category = nextSep !== -1 ? rest.slice(0, nextSep) : rest;
  if (
    category.startsWith("health/") ||
    FALLOW_LISTED_CATEGORIES.has(category)
  ) {
    return "listed";
  }
  return "blocks";
};

/** Classifies a static gate finding by tool and structured key before formatting it as text. */
export const classOf = (tool: FindingTool, key: string): FindingClass => {
  switch (tool) {
    case "dupes":
    case "periphery":
      return "listed";
    case "fallow":
      return fallowClassOf(key);
    case "swift-ast":
      return swiftAstClassOf(key);
    case "swiftlint":
      return swiftLintClassOf(key);
    default:
      return "blocks";
  }
};

/** Maps a finding baseline file path to its gate tool. */
export const toolOfBaseline = (file: string): FindingTool | undefined => {
  const name = file.slice(file.lastIndexOf("/") + 1);
  return BASELINE_TOOLS[name];
};
