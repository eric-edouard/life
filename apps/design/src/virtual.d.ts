declare module "virtual:design-files" {
  const files: string[];
  export default files;
}

declare module "virtual:shown-kinds" {
  const pages: import("../../../scripts/shown-kinds").ShownKindPage[];
  export default pages;
}
