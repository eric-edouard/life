// Plays the technical figures (`.scene`). Each beat is one line of the figure's list: elements marked data-at="3" carry
// `on` from beat 3 and `now` during it, and the figure carries data-beat. CSS does all the drawing. A scene plays once,
// when it is on screen, and rests on its last beat, with every line listed (`done`). Without this script, or with reduced
// motion, it shows finished.
for (const scene of document.querySelectorAll<HTMLElement>(".scene")) {
  const lines = [...scene.querySelectorAll<HTMLElement>(".beats > li")];
  const parts = [...scene.querySelectorAll<HTMLElement>("[data-at]")];
  const button = document.createElement("button");
  let beat = 0;
  let timer = 0;
  let isPaused = false;
  let isVisible = false;

  const show = (next: number) => {
    beat = next;
    scene.dataset.beat = String(beat);
    scene.classList.remove("done");
    for (const [i, line] of lines.entries()) {
      line.classList.toggle("now", i + 1 === beat);
    }
    for (const part of parts) {
      const at = Number(part.dataset.at);
      part.classList.toggle("on", at <= beat);
      part.classList.toggle("now", at === beat);
      part.classList.toggle("off", Number(part.dataset.until) <= beat);
    }
  };
  const isDone = () => scene.classList.contains("done");
  const label = () => {
    const word = isDone() ? "Play again" : isPaused ? "Play" : "Pause";
    button.ariaLabel = word;
    button.dataset.does = word;
  };
  const play = () => {
    clearTimeout(timer);
    label();
    if (isPaused || !isVisible || isDone()) {
      return;
    }
    const words = lines[beat - 1]?.textContent.trim().split(/\s+/).length ?? 0;
    // Long enough to read the line and look at what moved.
    timer = window.setTimeout(
      () => {
        if (beat === lines.length) {
          scene.classList.add("done");
          label();
          return;
        }
        show(beat + 1);
        play();
      },
      beat === 0 ? 300 : 1600 + words * 230
    );
  };

  if (
    lines.length === 0 ||
    matchMedia("(prefers-reduced-motion: reduce)").matches
  ) {
    continue;
  }
  scene.classList.add("plays");
  button.type = "button";
  button.addEventListener("click", () => {
    if (isDone()) {
      isPaused = false;
      show(0);
      if (scene.getBoundingClientRect().top < 0) {
        scene.scrollIntoView({ behavior: "smooth" });
      }
    } else {
      isPaused = !isPaused;
    }
    play();
  });
  scene.querySelector(".beats")?.after(button);
  show(0);
  new IntersectionObserver(
    ([entry]) => {
      isVisible = entry?.isIntersecting ?? false;
      play();
    },
    { rootMargin: "-25% 0px -25% 0px" }
  ).observe(scene);
}
