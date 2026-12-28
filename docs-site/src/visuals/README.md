# Technical figures

A figure is one HTML file here, put in a page with `<!-- visual: name -->`. `day-to-memory.html` is the reference.

- Everything is visible at once. Nothing appears step by step, and nobody waits for a figure.
- Motion shows one thing: where data goes. `src/scene.ts` sends packets along the lines and lights what they reach, in a loop of a few seconds.
- `<figure class="scene" id="name" aria-label="…">`: the label says what is drawn and what the example is. No digits in the name.
- `<ol class="beats">`: one `<li>` for each step, one short sentence each. They are the text beside the motion, and what agents read in the Markdown.
- `data-flow="3"` on a line (an svg path, or `<i class="path">`) sends a packet along it at step 3. `-3` runs it backwards, `3 -8` runs it twice. 3.5 comes after 3 and still belongs to line 3 of the list.
- `data-lit="3"` lights a box at step 3, once the packets of that step arrive. `--lit` changes its colour.
- `data-as` says what moves: `plain`, `sealed` (nobody on the way can read it), `key`, `ok` or `no`. `data-carries` puts words on it.
- One line is one path. A path with two branches needs two.
- Its own `<style>` starts every selector with `#name`. Shared parts (`node`, `trace`, `wire`, `path`) are in `theme.css`.
- It must make sense as a still image, with no script. Reduced motion shows it that way.
- A figure's class names also match the site's own CSS: `map`, `send` and `fixed` are taken, so pick others.
