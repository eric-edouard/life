// Pi's automatic credential scan needs filesystem access outside the workspace.
export function selectionOf(model) {
  if (model === undefined) return [];
  if (
    typeof model !== "string" ||
    model.length > 256 ||
    !/^[a-zA-Z0-9][a-zA-Z0-9._-]*\/[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(model)
  )
    throw Error("Invalid isolated model");
  return [
    "--provider",
    "openrouter",
    "--model",
    model,
    "--api-key",
    "local-placeholder",
  ];
}
