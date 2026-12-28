# Technical figures

A figure is one HTML file here, put in a page with `<!-- visual: name -->`. `day-to-memory.html` is the reference.

- `<figure class="scene" id="name" aria-label="…">`: the label says what is drawn and what the example is. No digits in the name.
- `<ol class="beats">`: one `<li>` for each beat, one short sentence each. They are the subtitles, the text without motion, and what agents read in the Markdown.
- `data-at="3"` shows an element from beat 3. `src/scene.ts` adds `on` from that beat, `now` during it, and `off` from `data-until`. The figure carries `data-beat`.
- Its own `<style>` starts every selector with `#name`. Shared parts (`node`, `trace`, `wire`, `code`) are in `theme.css`.
- The finished figure is the default state: it must make sense as a still image, with no script.
- A figure's class names also match the site's own CSS: `map`, `send` and `fixed` are taken, so pick others.
- `class="scene outline"` shows what is to come as a faint outline. Use it when no two parts share a place.
- After its last beat a figure is `done`: the list of beats opens under it, and nothing is pinned over the drawing.
- A figure without `beats` is a still drawing.
