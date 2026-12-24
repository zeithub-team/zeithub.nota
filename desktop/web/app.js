const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};
const icon = (name, size = 18) => {
  const ns = "http://www.w3.org/2000/svg", s = document.createElementNS(ns, "svg"), u = document.createElementNS(ns, "use");
  s.setAttribute("width", size);
  s.setAttribute("height", size);
  s.setAttribute("aria-hidden", "true");
  u.setAttribute("href", "/icons.svg#" + name);
  s.append(u);
  return s;
};
const api = async (path, method = "POST", body) => {
  const r = await fetch(path, { method, ...(body && { body: JSON.stringify(body), headers: { "Content-Type": "application/json" } }) });
  const text = await r.text();
  if (!r.ok) {
    let error;
    try { error = JSON.parse(text).error; } catch { /* не наш ответ */ }
    throw Object.assign(new Error(r.status), { userText: error ?? "Не получилось выполнить действие." });
  }
  return text ? JSON.parse(text) : null;
};

const THEMES = [
  ["emerald", "Emerald", "#0d1117", "#00f5a0"], ["ocean", "Ocean", "#0d1424", "#38bdf8"], ["violet", "Violet", "#140d1f", "#c084fc"],
  ["amber", "Amber", "#17130c", "#fbbf24"], ["light", "Light", "#f4f6f8", "#0a7d59"], ["dracula", "Dracula", "#282a36", "#bd93f9"],
  ["nord", "Nord", "#2e3440", "#88c0d0"], ["tokyo", "Tokyo Night", "#1a1b26", "#7aa2f7"], ["onedark", "One Dark", "#282c34", "#61afef"],
  ["gruvbox", "Gruvbox", "#282828", "#fabd2f"], ["catppuccin", "Catppuccin", "#1e1e2e", "#cba6f7"],
  ["solarized", "Solarized Dark", "#002b36", "#2aa198"], ["solarized-light", "Solarized Light", "#fdf6e3", "#1f6fa8"],
];
const LAYOUTS = [["studio", "Студия", "panel-left"], ["tabs", "Вкладки", "panel-top"], ["focus", "Фокус", "maximize"]];

let tabs = [], active = null, inFiles = false, inCloud = false, recent = [], section = "recent";
const look = { theme: "emerald", layout: "studio" };

// ---- общие детали ----
function mark(size) {
  const ns = "http://www.w3.org/2000/svg", s = document.createElementNS(ns, "svg");
  s.setAttribute("viewBox", "92 92 320 330");
  s.setAttribute("width", size);
  s.setAttribute("height", size);
  s.innerHTML = '<path fill="var(--accent)" d="M196 128a24 24 0 0 1 24-24H322L396 178V286a24 24 0 0 1-24 24H236V352A68 54 0 1 1 196 303Z"/>' +
    '<path fill="var(--bg-primary)" fill-opacity=".45" d="M322 104V158a20 20 0 0 0 20 20H396Z"/>' +
    '<path stroke="var(--bg-primary)" stroke-width="22" stroke-linecap="round" d="M248 214H346M248 260H312"/>';
  return s;
}
function brand(size) {
  const b = el("span", "brand"), w = el("span", "", "zeithub");
  w.append(el("b", "", ".nota"));
  b.append(mark(size), w);
  return b;
}
const kind = typeTile;

// ---- вкладки ----
function show(tab, files = false, clouds = false) {
  if (editor.active) { editor.close(); if (editor.active) return; }
  active = tab;
  inFiles = !tab && files;
  inCloud = !tab && clouds;
  closeFind();
  if (!tab?.sheet) sheets.unmount();
  $("home").hidden = !!tab || inFiles || inCloud;
  $("cloud").hidden = !inCloud;
  $("fm").hidden = !inFiles;
  $("menu").hidden = true;
  for (const t of tabs) t.view.hidden = t !== tab;
  document.title = tab ? tab.name + " · zeithub.nota" : "zeithub.nota";
  if (tab?.sheet) sheets.mount(tab);
  draw();
  if (inFiles) fm.refresh();
  else if (inCloud) cloud.shown();
  else if (!tab) loadRecent();
}
const showFiles = () => show(null, true);
const showCloud = () => show(null, false, true);

async function close(tab) {
  if (tab.sheet?.dirty && !await fm.ask({ title: "Закрыть без сохранения?", text: "Правки в «" + tab.name + "» пропадут.", ok: "Закрыть", danger: true })) return;
  const i = tabs.indexOf(tab);
  tabs.splice(i, 1);
  if (tab.sheet && active === tab) sheets.unmount();
  tab.view.remove();
  if (tab.url) URL.revokeObjectURL(tab.url);
  if (active === tab) show(tabs[i] ?? tabs[i - 1] ?? null);
  else draw();
}

// doc: { id, name } с диска или { file, name } после перетаскивания
async function open(doc) {
  const known = doc.id && tabs.find((t) => t.id === doc.id);
  if (known) return show(known);
  const tab = { id: doc.id, name: doc.name, folder: doc.folder, view: el("div", "doc"), zoom: 1 };
  tab.inside = (file) => open({ file, name: file.name });
  tab.view.append(el("div", "msg", "Открываю…"));
  $("view").append(tab.view);
  tabs.push(tab);
  show(tab);
  await patient(tab, doc);
  if (doc.id) loadRecent();
}
async function fill(tab, doc) {
  try {
    if (doc.id) await cloud.newer(tab);
    if (!await openBook(tab, doc)) await render(tab, doc);
  } catch (e) {
    tab.view.className = "doc";
    tab.zoomed = null;
    tab.view.replaceChildren(el("div", "msg bad", e.userText ?? "Не удалось открыть файл. Возможно, он повреждён, защищён паролем или перемещён."));
  }
  drawRail();
}
/** Показать файл заново: его изменили. */
async function reload(tab) {
  if (tab.sheet && active === tab) sheets.unmount();
  for (const k of ["sheet", "tools", "toc", "pages", "zoomed", "crisp"]) delete tab[k];
  tab.view.className = "doc";
  tab.view.replaceChildren(el("div", "msg", "Открываю…"));
  await patient(tab, tab);
}
/** Если файл долго не открывается, говорит об этом и даёт попробовать ещё раз, а не молчит. */
async function patient(tab, doc) {
  const msg = tab.view.firstElementChild, timer = setTimeout(() => {
    if (!msg.isConnected || $("ask").open) return;
    const b = el("button", "again", "Попробовать ещё раз");
    b.onclick = () => reload(tab);
    msg.replaceChildren("Файл долго не открывается.", el("br"), b);
  }, 30000);
  try { await fill(tab, doc); } finally { clearTimeout(timer); }
}

// ---- таблицы ----
const BOOKS = ["xlsx", "xlsm", "xls", "csv", "tsv", "ods"];
async function openBook(tab, doc) {
  const ext = doc.name.split(".").pop().toLowerCase();
  if (!BOOKS.includes(ext)) return false;
  let data = doc.file ? await doc.file.arrayBuffer() : await (async () => { const r = await fetch("/file/" + doc.id); return r.ok ? r.arrayBuffer() : null; })();
  if (!data) return false;
  if (data.byteLength > 15 * 1024 * 1024) { fm.say("Большая таблица открыта только для просмотра."); return false; }
  try {
    if (!ext.startsWith("xlsx") && ext !== "xlsm") data = await parseSheets(data, ext === "csv" || ext === "tsv", true);
    await sheets.open(tab, data);
  } catch (e) { console.error(e); return false; }
  tab.sheet.saveAs = ext !== "xlsx" || !tab.id; // в .xls и .csv не пишем: там потерялись бы стили и листы
  if (active === tab) sheets.mount(tab);
  return true;
}
async function newBook() {
  const n = tabs.filter((t) => t.name.startsWith("Новая таблица")).length;
  const tab = { name: "Новая таблица" + (n ? " " + (n + 1) : "") + ".xlsx", view: el("div", "doc"), zoom: 1 };
  $("view").append(tab.view);
  tabs.push(tab);
  await sheets.open(tab, null);
  tab.sheet.saveAs = true;
  show(tab);
}
async function save() {
  const tab = active, s = tab?.sheet;
  if (!s || s.saving) return;
  let as = s.saveAs;
  if (!as && s.lost.length) {
    if (!await fm.ask({ title: "Сохранить копию?", text: "В файле есть " + s.lost.join(", ") + ". zeithub.nota это не сохраняет, поэтому запишет правки в новый файл, а исходный не тронет.", ok: "Сохранить копию" })) return;
    as = true;
  }
  s.saving = true;
  try {
    const { data, done } = await sheets.bytes(tab);
    const name = tab.name.replace(/\.\w+$/, "") + (s.lost.length ? " (zeithub.nota)" : "") + ".xlsx";
    const r = await fetch(as ? "/api/save-as?name=" + encodeURIComponent(name) : "/api/save/" + tab.id, { method: "POST", body: new Blob([data]) });
    if (r.status === 204) return; // окно выбора закрыли
    const text = await r.text(), body = text ? JSON.parse(text) : null;
    if (!r.ok) throw Object.assign(new Error(), { userText: body?.error });
    if (as) { tab.id = body.id; tab.name = body.name; tab.folder = body.folder; s.saveAs = false; s.lost = []; }
    done();
    fm.say(body.note ?? "Сохранено", !!body.note);
    loadRecent();
  } catch (e) { console.error(e); fm.say(e.userText ?? "Не удалось сохранить. Правки остались в окне, попробуйте ещё раз.", true); }
  finally { s.saving = false; draw(); }
}
function dirtyChanged() {
  api("/api/dirty/" + tabs.some((t) => t.sheet?.dirty) || editor.dirty);
  drawHead();
  drawSide();
}
async function closeWindow() {
  const n = tabs.filter((t) => t.sheet?.dirty).length;
  if (editor.dirty && !await fm.ask({ title: "Выйти без сохранения?", text: "Правки в тексте пропадут.", ok: "Выйти", danger: true })) return;
  if (n && !await fm.ask({ title: "Выйти без сохранения?", text: "Есть несохранённые таблицы: " + n + ".", ok: "Выйти", danger: true })) return;
  await api("/api/dirty/false");
  api("/api/window/close");
}

async function openRecent(d) {
  const known = tabs.find((t) => t.id === d.id);
  if (known) return show(known);
  let doc;
  try { doc = await api("/api/recent/" + d.id); } catch { return loadRecent(); }
  await open(doc);
}
async function pickFiles() { for (const d of await api("/api/pick")) await open(d); }
async function loadRecent() { recent = await api("/api/recent", "GET"); drawSide(); drawHome(); }
async function star(d) { await api("/api/star/" + d.id); await loadRecent(); }

// ---- отрисовка ----
function draw() { drawHead(); drawSide(); drawRail(); }

function drawHead() {
  const shut = el("button");
  shut.append(icon("x", 13));
  shut.title = "Закрыть файл (Ctrl+W)";
  shut.onclick = () => close(active);
  $("crumb").replaceChildren(...(active ? [kind(active.name), el("span", "title", active.name + (active.sheet?.dirty ? " •" : "")), shut] : [el("span", "title", inFiles ? "Файлы" : inCloud ? "Облако" : "Главная")]));
  $("tabs").replaceChildren(...tabs.map((t) => {
    const b = el("div", "tab" + (t === active ? " on" : "")), n = el("button", "name"), x = el("button", "x");
    n.append(kind(t.name), el("span", "", t.name));
    n.title = t.name;
    n.onclick = () => show(t);
    x.append(icon("x", 13));
    x.setAttribute("aria-label", "Закрыть " + t.name);
    x.onclick = () => close(t);
    if (t.sheet?.dirty) n.append(el("i", "dot"));
    b.append(n, x);
    return b;
  }));
  $("tabs").querySelector(".on")?.scrollIntoView({ block: "nearest", inline: "nearest" });
}

function row(d, on, go, action) {
  const r = el("div", "row" + (on ? " on" : "")), b = el("button", "name");
  b.append(kind(d.name), el("span", "", d.name));
  b.title = d.folder ? d.name + "\n" + d.folder : d.name;
  b.onclick = go;
  r.append(b, action);
  return r;
}

function drawSide() {
  const q = $("filter").value.trim().toLowerCase(), fits = (d) => d.name.toLowerCase().includes(q);
  const out = [];
  const opened = tabs.filter(fits);
  if (opened.length) {
    out.push(el("h2", "cap", "Открытые"));
    for (const t of opened) {
      const x = el("button", "act");
      x.append(icon("x", 13));
      x.setAttribute("aria-label", "Закрыть " + t.name);
      x.onclick = () => close(t);
      out.push(row(t, t === active, () => show(t), x));
    }
  }
  const seg = el("div", "seg");
  for (const [id, label, ic] of [["recent", "Недавние", "clock"], ["starred", "Избранное", "star"]]) {
    const b = el("button", id === section ? "on" : "");
    b.append(icon(ic, 13), el("span", "", label));
    b.onclick = () => { section = id; drawSide(); };
    seg.append(b);
  }
  out.push(seg);
  const list = recent.filter((d) => fits(d) && (section === "recent" || d.starred));
  for (const d of list) {
    const s = el("button", "act star" + (d.starred ? " set" : ""));
    s.append(icon("star", 13));
    s.setAttribute("aria-label", (d.starred ? "Убрать из избранного " : "В избранное ") + d.name);
    s.onclick = () => star(d);
    out.push(row(d, false, () => openRecent(d), s));
  }
  if (!list.length) out.push(el("p", "empty", q ? "Ничего не найдено" : section === "recent" ? "Здесь появятся открытые файлы" : "Нажмите звёздочку у файла, чтобы он остался здесь"));
  $("files").replaceChildren(...out);
}

function drawHome() {
  const hero = el("div", "hero");
  hero.append(brand(52), el("p", "", "Документы без лишнего. Файлы на компьютере и в вашем облаке."));
  const go = el("button", "bigdrop");
  go.append(icon("folder-open", 22), el("b", "", "Открыть документ"), el("span", "", "или перетащите файл в окно: PDF, Word, Excel, презентации, Markdown, JSON, код, видео, книги"));
  go.onclick = pickFiles;
  const fresh = el("button", "fresh");
  fresh.append(icon("plus", 16), el("span", "", "Новая таблица"));
  fresh.onclick = newBook;
  const parts = [hero, go, fresh];
  if (recent.length) {
    const h = el("h2", "cap"), grid = el("div", "cards");
    h.append(icon("clock", 14), el("span", "", "Недавние"));
    for (const d of recent.slice(0, 9)) {
      const c = el("button", "card"), t = el("span", "text");
      t.append(el("span", "", d.name), el("small", "", d.folder));
      c.append(kind(d.name), t);
      c.title = d.name;
      c.onclick = () => openRecent(d);
      grid.append(c);
    }
    parts.push(h, grid);
  }
  const wrap = el("div", "wrap");
  wrap.append(...parts);
  $("home").replaceChildren(wrap);
}

function drawRail() {
  const z = active?.zoomed, item = (ic, label, title, fn, off) => {
    const b = el("button", "tool"), i = el("span", "ic");
    i.append(icon(ic));
    b.append(i, el("span", "label", label));
    b.title = title;
    b.disabled = !!off;
    b.onclick = fn;
    return b;
  };
  const saver = active?.sheet ? [item("save", "Сохранить", "Сохранить (Ctrl+S)", save)] : [];
  const view = item("palette", "Вид", "Вид и цвета", toggleLook);
  view.id = "look-button";
  $("rail").replaceChildren(
    item("folder-open", "Открыть", "Открыть (Ctrl+O)", pickFiles),
    item("files", "Файлы", "Файлы (Ctrl+E)", showFiles),
    item("cloud", "Облако", "Облако", showCloud),
    ...cloud.tools(active).map((t) => item(...t)),
    ...saver,
    ...(active?.sheet ? [] : [
      item("search", "Найти", "Найти в документе (Ctrl+F)", openFind, !z || active.view.classList.contains("image")),
      item("zoom-in", "Крупнее", "Крупнее (Ctrl и +)", () => zoom(1), !z),
      item("zoom-out", "Мельче", "Мельче (Ctrl и −)", () => zoom(-1), !z),
      item("printer", "Печать", "Печать (Ctrl+P)", () => print(), !z),
    ]),
    ...(active?.toc ? [item("table-of-contents", "Разделы", "Содержание", toggleToc)] : []),
    ...(active?.tools ?? []).map((t) => { const b = item(t.icon, { "Вид страницы": "Страница", "Перенос строк": "Перенос" }[t.label] ?? t.label, t.label, async () => { await t.run(); drawRail(); }); b.classList.toggle("on", !!t.on); return b; }),
    el("span", "grow"), view);
}

function zoom(dir) {
  if (!active?.zoomed) return;
  active.zoom = dir ? Math.min(3, Math.max(0.5, Math.round((active.zoom + dir * 0.1) * 10) / 10)) : 1;
  active.zoomed.style.setProperty("--zoom", active.zoom);
  active.crisp?.();
}

// ---- вид и цвета ----
function applyLook() {
  document.documentElement.dataset.theme = look.theme;
  document.documentElement.dataset.layout = look.layout;
}
function setLook(change) {
  Object.assign(look, change);
  applyLook();
  drawLook();
  api("/api/look", "POST", look);
}
function drawLook() {
  const group = (title, cls, items) => {
    const g = el("div", cls);
    g.append(...items);
    return [el("h2", "cap", title), g];
  };
  $("look").replaceChildren(
    ...group("Вид", "layouts", LAYOUTS.map(([id, name, ic]) => {
      const b = el("button", look.layout === id ? "on" : "");
      b.append(icon(ic, 20), el("span", "", name));
      b.onclick = () => setLook({ layout: id });
      return b;
    })),
    ...group("Цвета", "themes", THEMES.map(([id, name, bg, accent]) => {
      const b = el("button", look.theme === id ? "on" : ""), sw = el("i");
      sw.style.background = `linear-gradient(135deg, ${bg} 50%, ${accent} 50%)`;
      b.append(sw, el("span", "", name));
      b.onclick = () => setLook({ theme: id });
      return b;
    })));
}
function toggleToc() {
  const m = $("menu"), at = $("rail").getBoundingClientRect();
  m.replaceChildren(...active.toc.map((t) => { const b = el("button"); b.append(el("span", "", t.text)); b.style.paddingLeft = 10 + t.deep * 14 + "px"; b.onclick = () => { m.hidden = true; t.go(); }; return b; }));
  m.hidden = false;
  m.style.left = Math.max(8, Math.min(at.left - m.offsetWidth - 8, innerWidth - m.offsetWidth - 8)) + "px";
  m.style.top = Math.max(60, at.top + 60 > innerHeight - m.offsetHeight ? innerHeight - m.offsetHeight - 90 : at.top + 60) + "px";
}
function toggleLook() { drawLook(); $("look").hidden = !$("look").hidden; }

// ---- поиск в документе ----
let hits = [], hit = -1;
function openFind() {
  if (!active?.zoomed || active.view.classList.contains("image")) return;
  $("find").hidden = false;
  $("find-text").select();
  runFind();
}
function closeFind() {
  $("find").hidden = true;
  hits = [];
  CSS.highlights?.clear();
}
function runFind() {
  hits = [];
  hit = -1;
  CSS.highlights.clear();
  const q = $("find-text").value.toLowerCase();
  if (q) {
    const walk = document.createTreeWalker(active.zoomed, NodeFilter.SHOW_TEXT);
    while (walk.nextNode() && hits.length < 5000) {
      const text = walk.currentNode.data.toLowerCase();
      for (let i = text.indexOf(q); i >= 0; i = text.indexOf(q, i + q.length)) {
        const r = new Range();
        r.setStart(walk.currentNode, i);
        r.setEnd(walk.currentNode, i + q.length);
        hits.push(r);
      }
    }
    CSS.highlights.set("found", new Highlight(...hits));
  }
  step(1);
}
function step(dir) {
  $("find-count").textContent = $("find-text").value ? (hits.length ? "" : "Нет") : "";
  if (!hits.length) return;
  hit = (hit + dir + hits.length) % hits.length;
  const now = new Highlight(hits[hit]);
  now.priority = 1;
  CSS.highlights.set("current", now);
  hits[hit].startContainer.parentElement.scrollIntoView({ block: "center", inline: "nearest" });
  $("find-count").textContent = `${hit + 1} из ${hits.length}`;
}

// ---- события ----
$("logo").append(brand(20));
$("logo").onclick = $("side-home").onclick = () => show(null);
$("side-home").append(icon("house", 15));
$("side-files").append(icon("files", 15));
$("side-files").onclick = showFiles;
$("side-cloud").append(icon("cloud", 15));
$("side-cloud").onclick = showCloud;
$("side-open").append(icon("folder-open", 15), el("span", "", "Открыть"));
$("side-open").onclick = pickFiles;
$("filter").before(icon("search", 14));
$("filter").oninput = drawSide;
$("find-prev").append(icon("chevron-up", 15));
$("find-next").append(icon("chevron-down", 15));
$("find-close").append(icon("x", 15));
$("find-text").oninput = runFind;
$("find-prev").onclick = () => step(-1);
$("find-close").onclick = closeFind;
$("find").onsubmit = (e) => { e.preventDefault(); step(1); };

for (const b of document.querySelectorAll("[data-win]")) b.onclick = () => b.dataset.win === "close" ? closeWindow() : api("/api/window/" + b.dataset.win);
const bare = (e) => e.target === $("head") || "drag" in e.target.dataset || !!e.target.closest("#crumb") && !e.target.closest("button");
$("head").onmousedown = (e) => { if (e.button === 0 && e.detail === 1 && bare(e)) api("/api/window/drag"); };
$("head").ondblclick = (e) => { if (bare(e)) api("/api/window/max"); };

addEventListener("pointerdown", (e) => {
  if (!e.target.closest("#look, #look-button")) $("look").hidden = true;
  if (!e.target.closest("#menu")) $("menu").hidden = true;
});
addEventListener("blur", () => { $("look").hidden = true; }); // щелчок внутри PDF
addEventListener("keydown", (e) => {
  if (e.key === "Escape") { closeFind(); $("look").hidden = $("menu").hidden = true; }
  if (e.key === "Enter" && e.shiftKey && e.target === $("find-text")) { e.preventDefault(); step(-1); }
  if (inFiles && fm.key(e)) return e.preventDefault();
  if (!e.ctrlKey) return;
  if (active?.sheet && e.code === "KeyS") { e.preventDefault(); return save(); }
  const act = {
    KeyO: pickFiles, KeyE: showFiles, KeyF: active?.zoomed && openFind, KeyW: active && (() => close(active)),
    Equal: active?.zoomed && (() => zoom(1)), NumpadAdd: active?.zoomed && (() => zoom(1)),
    Minus: active?.zoomed && (() => zoom(-1)), NumpadSubtract: active?.zoomed && (() => zoom(-1)),
    Digit0: active?.zoomed && (() => zoom(0)),
    Tab: tabs.length > 1 && (() => show(tabs[(tabs.indexOf(active) + (e.shiftKey ? -1 : 1) + tabs.length) % tabs.length])),
  }[e.code];
  if (act) { e.preventDefault(); act(); }
});
addEventListener("dragover", (e) => { e.preventDefault(); $("drop").hidden = false; });
addEventListener("dragleave", (e) => { if (!e.relatedTarget) $("drop").hidden = true; });
addEventListener("drop", async (e) => {
  e.preventDefault();
  $("drop").hidden = true;
  if (inCloud && cloud.disk.me) return cloud.disk.upload([...e.dataTransfer.files]);
  for (const file of [...e.dataTransfer.files]) await open({ file, name: file.name });
});

async function start() { // вызывает cloud.js, когда загружено всё
  Object.assign(look, await api("/api/look", "GET"));
  applyLook();
  drawHome();
  show(null);
  for (const d of await api("/api/startup")) await open(d);
}
