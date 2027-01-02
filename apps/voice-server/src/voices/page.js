(() => {
  /**
   * @typedef {{ id: string, name: string, isOwner?: boolean }} Person
   * @typedef {{ jobId: string, start: number, end: number }} ClipAudio
   * @typedef {{
   *   text: string,
   *   audio: ClipAudio | null,
   *   jobId: string,
   *   speakerLabel: string,
   *   turnIndex: number,
   *   personId: string | null,
   * }} Clip
   * @typedef {{ jobId: string, speakerLabel: string }} VoiceRef
   * @typedef {{
   *   id: string,
   *   kind: string,
   *   scope?: string,
   *   name: string | null,
   *   personId: string | null,
   *   likely: string[],
   *   words: number,
   *   conversations: number,
   *   clips: Clip[],
   *   voices: VoiceRef[],
   * }} Card
   * @typedef {{ personId: string, score: number, margin: number }} Ranking
   * @typedef {{
   *   id: string,
   *   kind: string,
   *   personId: string | null,
   *   words: number,
   *   basis?: string,
   *   position: [number, number, number],
   *   ranking: Ranking[],
   * }} MapPoint
   * @typedef {{ model: string, points: MapPoint[] }} VoiceModel
   * @typedef {{
   *   building?: boolean,
   *   candidateThreshold: number,
   *   cards: Card[],
   *   models: VoiceModel[],
   *   people: Person[],
   * }} VoiceMapData
   * @typedef {(
   *   | { kind: 'confirm', name: string }
   *   | { kind: 'assign', personId: string }
   *   | { kind: 'stranger' }
   *   | { kind: 'media' }
   *   | { kind: 'several', people: string[], unknown: boolean }
   *   | { kind: 'same_person', fromPersonId: string, intoPersonId: string }
   *   | { kind: 'different_people', fromPersonId: string, intoPersonId: string }
   * )} AnswerValue
   * @typedef {(
   *   | { kind: 'person', personId: string }
   *   | { kind: 'new', id: string, name: string }
   *   | { kind: 'media' }
   *   | { kind: 'unknown' }
   * )} TargetValue
   * @typedef {{
   *   points: { customdata?: string }[],
   * }} PlotlyClickEvent
   * @typedef {HTMLElement & {
   *   on: (event: string, listener: (event: PlotlyClickEvent) => void) => void,
   *   removeAllListeners: (event: string) => void,
   * }} PlotlyElement
   * @typedef {{
   *   restyle: (
   *     plot: HTMLElement,
   *     update: Record<string, unknown>,
   *     indices: number[]
   *   ) => Promise<unknown>,
   * }} PlotlyApi
   * @typedef {{
   *   colorOf: (index: number) => string,
   *   draw: (
   *     plot: HTMLElement,
   *     traces: unknown[],
   *     points: MapPoint[],
   *     revision: string | undefined
   *   ) => Promise<unknown>,
   *   unnamed: string,
   * }} VoiceCloudApi
   * @typedef {Window & { Plotly: PlotlyApi, voiceCloud: VoiceCloudApi }} VoiceWindow
   */

  const host = /** @type {VoiceWindow} */ (window);

  const token = new URLSearchParams(location.hash.slice(1)).get("token");
  // Keep the token only in this page's memory, never in history or browser storage.
  history.replaceState(null, "", location.pathname);

  /** @param {string} id */
  const el = (id) => {
    const node = document.querySelector(`#${id}`);
    if (!node) {
      throw new Error(`Missing #${id}`);
    }
    return /** @type {HTMLElement} */ (node);
  };
  const playerEl = () => /** @type {HTMLAudioElement} */ (el("player"));
  const modelEl = () => /** @type {HTMLSelectElement} */ (el("model"));
  const nameEl = () => /** @type {HTMLInputElement} */ (el("name"));
  const plotEl = () => /** @type {PlotlyElement} */ (el("plot"));

  /** @param {string} message */
  const status = (message) => {
    el("status").textContent = message;
  };
  /** @param {unknown} e */
  const showError = (e) => status(e instanceof Error ? e.message : String(e));

  /** @type {VoiceMapData | null} */
  let data = null;
  /** @type {Card | null} */
  let selected = null;
  /** @type {string | null} */
  let audioUrl = null;
  let playback = 0;
  let saving = false;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let refresh;
  let isSeveral = false;
  /** @param {Card} card */
  const isSplit = (card) => card.scope === "turns";
  /** @type {Set<string | null>} */
  const hiddenPeople = new Set();
  /** @param {string | null | undefined} id */
  const nameOf = (id) =>
    data?.people.find((p) => p.id === id)?.name ?? "Unnamed voice";
  const modelOf = () => data?.models.find((m) => m.model === modelEl().value);
  /** @param {string} id */
  const pointOf = (id) =>
    modelOf()?.points.find((p) => p.id === id && p.kind === "unnamed");
  /**
   * @param {string} text
   * @param {() => unknown} action
   */
  const button = (text, action) => {
    const node = document.createElement("button");
    node.type = "button";
    node.textContent = text;
    node.addEventListener("click", () => {
      void Promise.resolve(action()).catch(showError);
    });
    return node;
  };
  /**
   * @param {string} path
   * @param {RequestInit} [options]
   */
  async function request(path, options = {}) {
    const response = await fetch(path, {
      ...options,
      cache: "no-store",
      headers: {
        Authorization: `Bearer ${token ?? ""}`,
        "Content-Type": "application/json",
      },
    });
    if (!response.ok) {
      throw new Error(
        response.status === 401 || response.status === 403
          ? "This link cannot open the voice map. Run bun run voices for a new link."
          : `Could not load or save (${response.status}). Try again.`
      );
    }
    return response;
  }
  function stopAudio() {
    playback += 1;
    const player = playerEl();
    player.pause();
    player.hidden = true;
    player.removeAttribute("src");
    if (audioUrl !== null) {
      URL.revokeObjectURL(audioUrl);
      audioUrl = null;
    }
  }
  /** @param {Clip} clip */
  async function play(clip) {
    stopAudio();
    const current = playback;
    if (!clip.audio) {
      status("This older clip is available only in the phone's recording.");
      return;
    }
    const clipAudio = clip.audio;
    status("Loading clip…");
    const response = await request(`/transcripts/${clipAudio.jobId}/audio`);
    const blob = await response.blob();
    if (current !== playback) {
      return;
    }
    audioUrl = URL.createObjectURL(blob);
    const player = playerEl();
    player.src = audioUrl;
    player.hidden = false;
    player.onloadedmetadata = () => {
      player.currentTime = clipAudio.start;
      player.play().catch(showError);
    };
    player.ontimeupdate = () => {
      if (player.currentTime >= clipAudio.end) {
        player.pause();
      }
    };
    status("");
  }
  /**
   * @param {Card} card
   * @param {boolean} [autoplay]
   */
  function show(card, autoplay = true) {
    if (saving) {
      return;
    }
    stopAudio();
    selected = card;
    isSeveral = false;
    const isSamePerson = card.kind === "same_person";
    el("several-people").replaceChildren();
    el("several-people").hidden = true;
    el("done").hidden = true;
    el("name-form").hidden = isSamePerson;
    el("ignore").hidden = isSamePerson;
    el("media").hidden = isSamePerson;
    el("several").hidden = isSamePerson || isSplit(card);
    el("detail").hidden = false;
    const cardName = card.name !== null && card.name !== "" ? card.name : null;
    el("title").textContent = isSamePerson
      ? "Same person?"
      : (cardName ?? "Who's this?");
    el("context").textContent = isSamePerson
      ? `${nameOf(card.personId)} and ${cardName ?? nameOf(card.likely[1])} sound alike.`
      : `${card.words.toLocaleString()} words across ${card.conversations} conversations`;
    showClips(card);
    showRankings(card);
    nameEl().value = "";
    if (autoplay && !isSamePerson) {
      const clip = card.clips.find((c) => c.audio !== null);
      if (clip) {
        play(clip).catch(showError);
      }
    }
  }
  /** @param {Card} card */
  function showRankings(card) {
    if (card.kind === "same_person") {
      const intoPersonId = card.likely[0] ?? "";
      const fromPersonId = card.likely[1] ?? "";
      el("answers").replaceChildren(
        ...(intoPersonId !== "" && fromPersonId !== ""
          ? [
              button(`Same person (merge into ${nameOf(intoPersonId)})`, () =>
                answer({ fromPersonId, intoPersonId, kind: "same_person" })
              ),
              button("Different people", () =>
                answer({ fromPersonId, intoPersonId, kind: "different_people" })
              ),
            ]
          : [])
      );
      return;
    }
    el("answers").replaceChildren(
      ...(pointOf(card.id)?.ranking ?? []).map((r) =>
        button(
          `${nameOf(r.personId)} · likeness ${r.score.toFixed(3)} · margin ${r.margin.toFixed(3)}`,
          () => answer({ kind: "assign", personId: r.personId })
        )
      )
    );
  }
  /** @param {Card} card */
  function showClips(card) {
    el("clips").replaceChildren(
      ...card.clips.map((clip) => {
        const node = document.createElement("div");
        node.className = "clip";
        const quote = document.createElement("blockquote");
        quote.textContent = clip.text;
        const listen = button(
          clip.audio ? "Play clip" : "Only on the phone",
          () => play(clip)
        );
        listen.disabled = !clip.audio;
        node.append(quote, listen);
        if (isSeveral) {
          node.append(clipNames(clip));
        }
        return node;
      })
    );
  }
  /** @param {string | null} personId */
  function personSelect(personId) {
    const select = document.createElement("select");
    select.setAttribute("aria-label", "Who is speaking in this clip?");
    for (const person of [
      { id: "", name: "Unknown" },
      ...(data?.people ?? []),
    ]) {
      const option = document.createElement("option");
      option.value = person.id;
      option.textContent = person.name;
      select.append(option);
    }
    select.value = personId ?? "";
    return select;
  }
  /** @param {Clip} clip */
  function clipNames(clip) {
    const form = document.createElement("form");
    const select = personSelect(clip.personId);
    const name = document.createElement("input");
    name.placeholder = "Or type a new name";
    name.setAttribute("aria-label", "New name for this clip");
    name.maxLength = 200;
    const save = button("Save clip", async () => {
      if (saving || clip.speakerLabel === "") {
        return;
      }
      saving = true;
      save.disabled = true;
      try {
        const text = name.value.trim();
        /** @type {AnswerValue} */
        const value =
          text !== ""
            ? { kind: "confirm", name: text }
            : { kind: "assign", personId: select.value };
        const target = targetOf(value, crypto.randomUUID());
        await nameTurn(clip, target);
        if (target.kind === "person") {
          clip.personId = target.personId;
        } else if (target.kind === "new") {
          clip.personId = target.id;
          data?.people.push({ id: target.id, name: target.name });
        } else {
          clip.personId = null;
        }
        if (selected) {
          showClips(selected);
          showPeople();
        }
        status("Clip saved. Name the other clips, then choose Done.");
      } finally {
        saving = false;
        save.disabled = false;
      }
    });
    form.onsubmit = (event) => {
      event.preventDefault();
    };
    form.append(select, name, save);
    return form;
  }
  function readSeveralPeople() {
    const required = new Set([
      ...(data?.people ?? [])
        .filter((p) => p.isOwner === true)
        .map((p) => p.id),
      ...(selected?.clips ?? []).map((clip) =>
        clip.personId !== null && clip.personId !== ""
          ? clip.personId
          : "unknown"
      ),
    ]);
    const checkedInputs = /** @type {HTMLInputElement[]} */ ([
      ...el("several-people").querySelectorAll("input:checked"),
    ]).filter((input) => !input.disabled);
    const chosen = new Set([
      ...required,
      ...checkedInputs.map((input) => input.value),
    ]);
    return { chosen, required };
  }
  function showPeople() {
    const { chosen, required } = readSeveralPeople();
    el("several-people").replaceChildren(
      ...[
        ...(data?.people ?? []),
        { id: "unknown", name: "Someone unknown too" },
      ].map((person) => {
        const label = document.createElement("label");
        const input = document.createElement("input");
        input.type = "checkbox";
        input.value = person.id;
        input.checked = chosen.has(person.id);
        input.disabled = required.has(person.id);
        label.append(input, document.createTextNode(person.name));
        return label;
      })
    );
  }
  /**
   * @param {Clip} clip
   * @param {TargetValue} target
   */
  const nameTurn = (clip, target) =>
    request(
      `/transcripts/${clip.jobId}/speakers/${encodeURIComponent(clip.speakerLabel)}`,
      {
        body: JSON.stringify({ target, turnIndex: clip.turnIndex }),
        method: "PUT",
      }
    );
  /**
   * @param {AnswerValue} value
   * @param {string} id
   * @returns {TargetValue}
   */
  function targetOf(value, id) {
    if (value.kind === "confirm") {
      const existing = data?.people.find(
        (p) => p.name.toLowerCase() === value.name.toLowerCase()
      );
      return existing
        ? { kind: "person", personId: existing.id }
        : { id, kind: "new", name: value.name };
    }
    if (value.kind === "assign" && value.personId !== "") {
      return { kind: "person", personId: value.personId };
    }
    return { kind: value.kind === "media" ? "media" : "unknown" };
  }
  /** @param {AnswerValue} value */
  async function answer(value) {
    if (saving || !selected) {
      return;
    }
    saving = true;
    const card = selected;
    const controls =
      /** @type {Array<HTMLButtonElement | HTMLInputElement | HTMLSelectElement>} */ ([
        ...el("detail").querySelectorAll("button, input, select"),
      ]);
    for (const control of controls) {
      control.disabled = true;
    }
    status("Saving…");
    try {
      if (isSplit(card)) {
        const target = targetOf(value, crypto.randomUUID());
        for (const clip of card.clips) {
          await nameTurn(clip, target);
        }
      } else {
        await request("/naming-queue/answer", {
          body: JSON.stringify({
            answer: value,
            voices: card.voices.map(({ jobId, speakerLabel }) => ({
              jobId,
              speakerLabel,
            })),
          }),
          method: "POST",
        });
      }
      selected = null;
      stopAudio();
      el("detail").hidden = true;
      await load();
      status(
        value.kind === "same_person"
          ? "People merged."
          : value.kind === "different_people"
            ? "Marked as different people."
            : "Voice named. Choose another voice."
      );
    } finally {
      saving = false;
      for (const control of controls) {
        control.disabled = false;
      }
    }
  }
  async function draw() {
    if (!data) {
      return;
    }
    const currentData = data;
    const model = modelOf();
    const points = model?.points ?? [];
    const people = [...new Set(points.map((p) => p.personId))];
    const traces = people.map((personId) => {
      const same = points.filter((p) => p.personId === personId);
      const hasPerson = personId !== null && personId !== "";
      const color = hasPerson
        ? host.voiceCloud.colorOf(
            currentData.people.findIndex((p) => p.id === personId)
          )
        : host.voiceCloud.unnamed;
      return {
        customdata: same.map((p) => p.personId ?? p.id),
        hoverinfo: "text",
        marker: {
          color,
          // A hollow (recognized) sample's ring takes its person's colour too.
          line: { color, width: 1.5 },
          opacity: 0.8,
          size: same.map((p) => {
            if (hasPerson) {
              return p.kind === "centroid" ? 9 : 4;
            }
            return 5 + Math.min(22, Math.sqrt(p.words) / 8);
          }),
          symbol: same.map((p) =>
            p.basis === "recognized" ? "circle-open" : "circle"
          ),
        },
        mode: "markers",
        name: hasPerson ? nameOf(personId) : "Unnamed",
        text: same.map((p) =>
          hasPerson ? nameOf(personId) : `${p.words.toLocaleString()} words`
        ),
        type: "scatter3d",
        visible: !hiddenPeople.has(personId),
        x: same.map((p) => p.position[0]),
        y: same.map((p) => p.position[1]),
        z: same.map((p) => p.position[2]),
      };
    });
    el("visibility").replaceChildren(
      ...traces.map((trace, i) => {
        const personId = people[i] ?? null;
        const label = document.createElement("label");
        const checkbox = document.createElement("input");
        checkbox.type = "checkbox";
        checkbox.checked = trace.visible;
        checkbox.onchange = () => {
          if (checkbox.checked) {
            hiddenPeople.delete(personId);
          } else {
            hiddenPeople.add(personId);
          }
          host.Plotly.restyle(el("plot"), { visible: checkbox.checked }, [
            i,
          ]).catch(showError);
        };
        const swatch = document.createElement("span");
        swatch.className = "swatch";
        swatch.style.backgroundColor = trace.marker.color;
        swatch.setAttribute("aria-hidden", "true");
        label.append(checkbox, swatch, document.createTextNode(trace.name));
        return label;
      })
    );
    await host.voiceCloud.draw(plotEl(), traces, points, model?.model);
    plotEl().removeAllListeners("plotly_click");
    plotEl().on("plotly_click", (event) => {
      const id = event.points[0]?.customdata;
      const card = currentData.cards.find((c) => c.id === id);
      if (card) {
        show(card);
      } else {
        status(`${nameOf(id)} — this voice is already named.`);
      }
    });
    /** @param {Card[]} cards */
    const listed = (cards) =>
      cards.map((card) => {
        const cardName =
          card.name !== null && card.name !== "" ? card.name : null;
        return button(
          card.kind === "same_person"
            ? `Same person? ${nameOf(card.personId)} & ${cardName ?? nameOf(card.likely[1])}`
            : `${cardName ?? "Unnamed voice"} · ${card.words.toLocaleString()} words`,
          () => show(card)
        );
      });
    // The queue's order is authoritative. Only filter by its best shared likeness in this model.
    const easy = currentData.cards.filter(
      (c) =>
        (pointOf(c.id)?.ranking[0]?.score ?? -1) >
        currentData.candidateThreshold
    );
    el("easy").replaceChildren(...listed(easy));
    if (easy.length === 0) {
      el("easy").textContent = "No easy targets in this voice model.";
    }
    el("all").replaceChildren(...listed(currentData.cards));
    if (currentData.cards.length === 0) {
      el("all").textContent = "All caught up.";
    }
    if (selected && !isSeveral) {
      const currentSelected = selected;
      const card = currentData.cards.find((c) => c.id === currentSelected.id);
      if (card) {
        showRankings(card);
      } else {
        selected = null;
        el("detail").hidden = true;
        stopAudio();
      }
    }
  }
  async function load() {
    clearTimeout(refresh);
    const response = await request("/speakers/map");
    const next = /** @type {VoiceMapData} */ (await response.json());
    if (next.building === true) {
      refresh = setTimeout(() => {
        load().catch(showError);
      }, 500);
    }
    if (response.status === 202) {
      status("Building the voice map…");
      return;
    }
    data = next;
    const modelSelect = modelEl();
    const previous = modelSelect.value;
    modelSelect.replaceChildren(
      ...data.models.map((m) => {
        const option = document.createElement("option");
        option.value = m.model;
        option.textContent = m.model;
        return option;
      })
    );
    if (data.models.some((m) => m.model === previous)) {
      modelSelect.value = previous;
    }
    await draw();
    status(
      data.models.length > 0
        ? ""
        : "No voice samples yet. Voices can still be named from the list."
    );
  }
  for (const id of ["show-all", "show-none"]) {
    el(id).onclick = () => {
      for (const node of /** @type {NodeListOf<HTMLInputElement>} */ (
        el("visibility").querySelectorAll("input")
      )) {
        node.checked = id === "show-all";
        if (typeof node.onchange === "function") {
          node.onchange(/** @type {Event} */ ({}));
        }
      }
    };
  }
  el("refresh").onclick = () => load().catch(showError);
  modelEl().onchange = () => {
    draw().catch(showError);
  };
  el("name-form").onsubmit = (event) => {
    event.preventDefault();
    const name = nameEl().value.trim();
    if (name !== "") {
      answer({ kind: "confirm", name }).catch(showError);
    }
  };
  el("ignore").onclick = () => {
    answer({ kind: "stranger" }).catch(showError);
  };
  el("media").onclick = () => {
    answer({ kind: "media" }).catch(showError);
  };
  el("several").onclick = () => {
    isSeveral = true;
    if (selected) {
      showClips(selected);
    }
    showPeople();
    el("several-people").hidden = false;
    el("done").hidden = false;
    el("name-form").hidden = true;
    el("answers").replaceChildren();
    status(
      "Name each clip, then choose everyone heard in this voice and Done."
    );
  };
  el("done").onclick = () => {
    const { chosen } = readSeveralPeople();
    answer({
      kind: "several",
      people: [...chosen].filter((id) => id !== "unknown"),
      unknown: chosen.has("unknown"),
    }).catch(showError);
  };
  window.addEventListener("pagehide", () => {
    clearTimeout(refresh);
    stopAudio();
  });
  if (token !== null && token !== "") {
    load().catch(showError);
  } else {
    status("Open this page with bun run voices on your Mac.");
  }
})();
