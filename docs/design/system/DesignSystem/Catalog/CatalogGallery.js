// CatalogGallery: the Debug index and its selected sample. The page supplies the sample markup.
import { esc } from "../../parts.js";

export function render({ groups = [], search = "", selected, sample = "" } = {}) {
  if (selected) {
    return `<section><button type="button" data-gallery-back>Back</button><h2>${esc(selected)}</h2>${sample}<footer><button type="button" data-gallery-previous>Previous</button><button type="button" data-gallery-next>Next</button></footer></section>`;
  }
  return `<section><h2>Component gallery</h2><input type="search" aria-label="Find a component" placeholder="Find a component" value="${esc(search)}">${groups.map(({ name, components }) => `<section><h3>${esc(name)}</h3>${components.map(({ id, kind }) => `<button type="button" data-gallery-page="${esc(id)}">${esc(id)}${kind ? ` <small>${esc(kind)}</small>` : ""}</button>`).join("")}</section>`).join("")}</section>`;
}
