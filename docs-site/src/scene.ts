// Moves the data in the figures. A figure is complete without this script. `data-flow="3"` on a line sends a packet
// along it at step 3 (`-3` runs it backwards, `3 -8` runs it twice), and `data-lit="3"` lights a part when that packet
// arrives. Steps follow each other without a wait and loop. Step 3 and 3.5 both belong to line 3 of the figure's list.
const speed = 0.55; // pixels per millisecond

for (const scene of document.querySelectorAll<HTMLElement>("figure")) {
  const parts = [
    ...scene.querySelectorAll<HTMLElement | SVGGeometryElement>(
      "[data-flow], [data-lit]"
    ),
  ];
  if (
    parts.length === 0 ||
    matchMedia("(prefers-reduced-motion: reduce)").matches
  ) {
    continue;
  }
  const lines = [...scene.querySelectorAll(".beats > li")];
  const numbers = (value = "") => value.split(" ").filter(Boolean).map(Number);
  const steps = [
    ...new Set(
      parts.flatMap(({ dataset }) =>
        [...numbers(dataset.flow), ...numbers(dataset.lit)].map(Math.abs)
      )
    ),
  ].toSorted((a, b) => a - b);
  const button = document.createElement("button");
  let isPaused = false;
  let isVisible = false;
  let isStarted = false;

  // The points of a line, in the figure's own pixels.
  const pointsOf = (line: HTMLElement | SVGGeometryElement) => {
    const home = scene.getBoundingClientRect();
    if (line instanceof SVGGeometryElement) {
      const matrix = line.getScreenCTM();
      const length = line.getTotalLength();
      return Array.from({ length: 25 }, (_, i) => {
        const point = line
          .getPointAtLength((length * i) / 24)
          .matrixTransform(matrix ?? undefined);
        return [point.x - home.left, point.y - home.top] as const;
      });
    }
    const box = line.getBoundingClientRect();
    const [x, y] = [box.left - home.left, box.top - home.top];
    return box.width > box.height
      ? [
          [x, y + box.height / 2] as const,
          [x + box.width, y + box.height / 2] as const,
        ]
      : [
          [x + box.width / 2, y] as const,
          [x + box.width / 2, y + box.height] as const,
        ];
  };

  const send = async (
    line: HTMLElement | SVGGeometryElement,
    isBack: boolean,
    delay: number
  ) => {
    const points = pointsOf(line);
    if (isBack) {
      points.reverse();
    }
    let length = 0;
    for (const [i, [x, y]] of points.entries()) {
      const [px, py] = points[i - 1] ?? [x, y];
      length += Math.hypot(x - px, y - py);
    }
    const { as = "", carries } = line.dataset;
    // Three parts, one behind the other: the direction shows even in a still.
    await Promise.all(
      (carries === undefined ? [0, 1, 2] : [0]).map(async (i) => {
        const packet = document.createElement("span");
        packet.className = `packet ${as}`;
        packet.ariaHidden = "true";
        packet.textContent = carries ?? "";
        packet.classList.toggle("chip", carries !== undefined);
        scene.append(packet);
        await packet.animate(
          points.map(([x, y], at) => ({
            opacity: at === 0 ? 0 : 1 - i * 0.3,
            transform: `translate(${x}px, ${y}px) translate(-50%, -50%) scale(${1 - i * 0.18})`,
          })),
          {
            delay: delay + i * 45,
            duration: Math.min(1100, Math.max(320, length / speed)),
            easing: "cubic-bezier(0.4, 0, 0.6, 1)",
          }
        ).finished;
        packet.remove();
      })
    );
  };

  const isSeen = (part: Element) => {
    const box = part.getBoundingClientRect();
    return (
      box.width + box.height > 0 && box.bottom > 0 && box.top < innerHeight
    );
  };
  // Every wait is an animation, so pausing the figure's animations pauses all of it.
  const wait = (duration: number) => scene.animate([], { duration }).finished;

  const run = async () => {
    for (const step of steps) {
      const now = parts.filter(
        (part) =>
          [...numbers(part.dataset.flow), ...numbers(part.dataset.lit)].some(
            (value) => Math.abs(value) === step
          ) && isSeen(part)
      );
      if (now.length === 0) {
        continue;
      }
      for (const [i, line] of lines.entries()) {
        line.classList.toggle("now", i + 1 === Math.floor(step));
      }
      const flows = now.flatMap((part) =>
        numbers(part.dataset.flow)
          .filter((value) => Math.abs(value) === step)
          .map((value) => [part, value < 0] as const)
      );
      await Promise.all(
        flows.map(([part, isBack], i) => send(part, isBack, i * 50))
      );
      const lit = now.filter((part) =>
        numbers(part.dataset.lit).includes(step)
      );
      for (const [i, part] of lit.entries()) {
        part.animate(
          [
            {
              backgroundColor:
                "color-mix(in srgb, var(--lit, var(--blume-accent)) 50%, transparent)",
              offset: 0,
            },
          ],
          { delay: i * 70, duration: 900, easing: "ease-out" }
        );
      }
      if (lit.length > 0) {
        await wait(flows.length > 0 ? 120 : 380);
      }
    }
    for (const line of lines) {
      line.classList.remove("now");
    }
    await wait(900);
    void run();
  };

  const update = () => {
    button.ariaLabel = isPaused ? "Play" : "Pause";
    button.dataset.does = button.ariaLabel;
    const isMoving = isVisible && !isPaused;
    for (const animation of scene.getAnimations({ subtree: true })) {
      if (isMoving) {
        animation.play();
      } else {
        animation.pause();
      }
    }
    if (isMoving && !isStarted) {
      isStarted = true;
      void run();
    }
  };
  button.type = "button";
  button.addEventListener("click", () => {
    isPaused = !isPaused;
    update();
  });
  scene.classList.add("moves");
  scene.append(button);
  new IntersectionObserver(([entry]) => {
    isVisible = entry?.isIntersecting ?? false;
    update();
  }).observe(scene);
}
