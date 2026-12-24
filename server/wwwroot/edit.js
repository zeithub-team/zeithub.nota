// Правка на весь экран: таблицы, документы Word, презентации, PDF и обычный текст.
const editor = (() => {
  const TEXT = new Set("txt md markdown log json jsonl geojson xml yaml yml toml ini conf env properties html htm css scss less js mjs cjs ts tsx jsx vue cs csproj java kt gradle py rb php go rs c h cpp hpp swift dart lua r sql sh ps1 bat cmd dockerfile gitignore editorconfig srt vtt tex csv tsv".split(" "));
  const ext = (name) => name.split(".").pop().toLowerCase();
  const OFFICE = { xlsx: "sheet", docx: "word", pptx: "slides", pdf: "pdf" };
  const can = (name) => OFFICE[ext(name)] ?? (TEXT.has(ext(name)) ? "text" : null);
  const box = el("section");
  box.id = "editor";
  box.hidden = true;
  let job = null;

  /** job: { name, file | null, save(blob, name, copy) → { name, text }, closed() } */
  async function open(j) {
    job = { ...j, dirty: !j.file };
    const head = el("header"), back = el("button", "e-back"), title = el("b"), save = el("button", "e-save", "Сохранить"), stage = el("div", "e-stage");
    back.append(icon("arrow-left", 22));
    back.setAttribute("aria-label", "Закрыть правку");
    back.onclick = close;
    save.onclick = store;
    head.append(back, title, save);
    box.replaceChildren(head, stage);
    (job.host ?? document.body).append(box);
    box.hidden = false;
    document.body.classList.add("editing");
    stage.append(el("p", "e-msg", "Открываю…"));
    draw();
    try {
      await ({ sheet, word, slides: deckKind, pdf: pdfKind })[can(job.name)]?.(stage) ?? (can(job.name) === "text" && await text(stage));
    } catch (e) {
      if (!e.userText) console.error(e);
      stage.replaceChildren(el("p", "e-msg", e.userText ?? "Не удалось открыть файл для правки."));
      job && (job.data = null, job.dirty = false);
    }
    draw();
  }
  async function text(stage) {
    const area = el("textarea");
    let crlf = false, bom = false;
    if (job.file) {
      let s;
      try { s = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(await job.file.arrayBuffer()); }
      catch { throw Object.assign(new Error(), { userText: "Файл в старой кодировке. Смотреть его можно, править нет: буквы испортились бы." }); }
      if (s.startsWith("\ufeff")) { bom = true; s = s.slice(1); }
      crlf = s.includes("\r\n");
      area.value = s;
    }
    area.spellcheck = false;
    area.setAttribute("aria-label", "Текст файла");
    area.oninput = changed;
    stage.replaceChildren(area);
    if (matchMedia("(pointer: fine)").matches || !job.file) area.focus();
    job.data = async () => ({ blob: new Blob([(bom ? "\ufeff" : "") + (crlf ? area.value.replace(/\n/g, "\r\n") : area.value)]), done() {} });
  }
  const script = (src) => new Promise((ok, no) => { if (document.querySelector(`script[src="${src}"]`)) return ok(); const s = el("script"); s.src = src; s.onload = () => ok(); s.onerror = () => { s.remove(); no(new Error("Часть программы не загрузилась. Проверьте связь.")); }; document.head.append(s); });
  const blank = async (kind) => (await fetch("/office/blank." + kind)).arrayBuffer();
  async function word(stage) {
    const css = document.querySelector('link[href="/office/word.css"]') ?? el("link");
    css.rel = "stylesheet";
    css.href = "/office/word.css";
    document.head.append(css);
    await script("/office/word.js");
    const host = el("div", "e-word"), j = job, small = innerWidth < 760;
    stage.replaceChildren(host);
    let armed = false;
    const ed = await nota_word(j.file ? await j.file.arrayBuffer() : await blank("docx"), host, { author: j.author ?? "Вы", initialZoom: small ? Math.max(.4, (innerWidth - 16) / 794) : 1, showOutlineButton: !small, onChange: () => { if (armed) changed(); }, onError: (e) => { console.error(e); j.say?.("Документ открылся с ошибкой. Перед сохранением проверьте его.", true); } });
    const area = host.querySelector(".docx-editor__scroll-container");
    if (small && area) requestAnimationFrame(() => { area.scrollLeft = (area.scrollWidth - area.clientWidth) / 2; });
    setTimeout(() => { armed = true; }, 1200); // при открытии редактор сам присылает «изменение»
    j.stop = () => ed.destroy();
    j.data = async () => { const b = await ed.save(); if (!b) throw new Error("Документ не сохранился. Правки остались на экране."); return { blob: b instanceof Blob ? b : new Blob([b]), done() {} }; };
  }
  const visual = (file, name, kind) => async (stage) => {
    await script(file);
    const j = job, ed = await name().open(stage, j.file ? await j.file.arrayBuffer() : kind === "pdf" ? null : await blank(kind), changed, (...a) => j.say?.(...a));
    j.stop = () => ed.destroy();
    j.data = async () => ({ blob: await ed.save(), done() {} });
  };
  const deckKind = visual("/slides-edit.js", () => slidesEdit, "pptx"), pdfKind = visual("/pdf-edit.js", () => pdfEdit, "pdf");
  async function sheet(stage) {
    const t = job.tab = { name: job.name, view: stage };
    await sheets.open(t, job.file ? await job.file.arrayBuffer() : null);
    stage.className = "e-stage";
    tabs.push(t);
    sheets.mount(t);
    if (t.sheet.lost.length) job.warn = "В файле есть " + t.sheet.lost.join(", ") + ". Чтобы их не потерять, правки сохранятся в отдельную копию.";
    job.data = async () => { const { data, done } = await sheets.bytes(t); return { blob: new Blob([data]), done() { done(); t.sheet.lost = []; }, copy: t.sheet.lost.length > 0 }; };
    if (job.warn) { const n = el("p", "e-warn", job.warn); stage.before(n); }
  }
  function draw() {
    if (!job) return;
    job.mark?.();
    box.querySelector("b").textContent = job.name + (job.dirty ? " •" : "");
    const s = box.querySelector(".e-save");
    s.disabled = !job.dirty || !job.data || job.busy;
    s.textContent = job.busy ? "Сохраняю…" : job.dirty ? "Сохранить" : "Сохранено";
  }
  function changed() { if (job && !job.dirty) { job.dirty = true; draw(); } }
  async function store() {
    const j = job;
    if (!j?.data || j.busy) return;
    j.busy = true;
    draw();
    try {
      const { blob, done, copy } = await j.data();
      j.dirty = false; // всё, что введут во время отправки, снова пометит файл
      const r = await j.save(blob, j.name, copy);
      if (r === null) { j.dirty = true; return; } // окно выбора закрыли
      done();
      if (r?.name) j.name = r.name;
      box.querySelector(".e-warn")?.remove();
      j.say?.(r?.text ?? "Сохранено", !!r?.text);
    } catch (e) { j.dirty = true; if (!e.status) console.error(e); j.say?.(e.userText ?? (e.message || "Не удалось сохранить. Правки остались на экране."), true); }
    finally { j.busy = false; draw(); }
  }
  let sure = 0;
  function close() {
    if (!job) return false;
    if (job.dirty && Date.now() - sure > 4000) { sure = Date.now(); job.say?.("Есть несохранённые правки. Нажмите «Назад» ещё раз, чтобы выйти без них.", true); return true; }
    sure = 0;
    const j = job;
    job = null;
    try { j.stop?.(); } catch (e) { console.error(e); }
    if (j.tab) { sheets.unmount(); tabs.splice(tabs.indexOf(j.tab), 1); }
    box.hidden = true;
    box.replaceChildren();
    document.body.classList.remove("editing");
    j.mark?.();
    j.closed?.();
    return true;
  }
  addEventListener("keydown", (e) => { if (job && (e.ctrlKey || e.metaKey) && e.code === "KeyS") { e.preventDefault(); e.stopPropagation(); store(); } }, true);
  return { open, close, can, changed, get active() { return !!job; }, get dirty() { return !!job?.dirty; } };
})();
