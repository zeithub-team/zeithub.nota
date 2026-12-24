const fail = (text) => Object.assign(new Error(text), { userText: text });

// ---- форматы ----
async function render(tab, doc) {
  const ext = doc.name.split(".").pop().toLowerCase();
  const url = (type) => doc.id
    ? "/file/" + doc.id + "/" + encodeURIComponent(doc.name)
    : (tab.url = URL.createObjectURL(type ? new Blob([doc.file], { type }) : doc.file));
  const bytes = async () => {
    if (doc.file) return doc.file.arrayBuffer();
    const r = await fetch("/file/" + doc.id);
    if (r.status === 404) throw fail("Файл не найден: его переместили или удалили.");
    if (!r.ok) throw fail("Файл занят другой программой или к нему нет доступа.");
    return r.arrayBuffer();
  };

  switch (ext) {
    case "pdf": {
      // на телефонах и в Linux у браузера нет своего просмотра PDF
      if (navigator.pdfViewerEnabled === false) return pdfPages(tab, await bytes());
      const f = el("iframe");
      f.title = doc.name;
      f.src = url("application/pdf");
      return tab.view.replaceChildren(f);
    }
    case "png": case "jpg": case "jpeg": case "gif": case "webp": case "bmp": case "ico": case "avif": case "svg": {
      const img = el("img");
      img.alt = doc.name;
      img.src = url(ext === "svg" ? "image/svg+xml" : undefined);
      await img.decode();
      tab.view.classList.add("image"); tab.zoomed = img;
      tab.view.replaceChildren(img);
      return photo(tab, img);
    }
    case "docx": return word(tab, await bytes());
    case "xlsx": case "xlsm": {
      const data = await bytes();
      if (data.byteLength < 4e6) try { return await book(tab, data); } catch (e) { console.warn(e); }
      return renderSheets(tab, await parseSheets(await bytes(), false));
    }
    case "xls": case "csv": case "tsv": case "ods":
      return renderSheets(tab, await parseSheets(await bytes(), ext === "csv" || ext === "tsv"));
    case "doc":
      throw fail("Старый формат .doc не поддерживается. Сохраните файл как .docx в Word или LibreOffice.");
    case "ppt": case "rtf": case "heic": case "rar": case "7z":
      throw fail("Формат ." + ext + " пока не поддерживается.");
    case "mp4": case "m4v": case "webm": case "mov": case "mkv": case "mp3": case "wav": case "ogg": case "m4a": case "flac": case "opus": {
      const m = el(/^(mp4|m4v|webm|mov|mkv)$/.test(ext) ? "video" : "audio");
      m.controls = true;
      m.src = url();
      await new Promise((ok, no) => { m.onloadedmetadata = ok; m.onerror = () => no(fail("Не удалось воспроизвести: такой способ сжатия не поддерживается.")); });
      tab.view.classList.add("media");
      if (m.localName === "video") return tab.view.replaceChildren(m);
      const card = el("div", "player");
      card.append(wave(doc.name), el("b", "", doc.name.replace(/\.\w+$/, "")), m);
      return tab.view.replaceChildren(card);
    }
    case "md": case "markdown": {
      await lib("marked.js");
      await lib("highlight.min.js");
      const html = marked.parse(decodeText(await bytes())).replace(/<input ([^>]*)type="checkbox"[^>]*>/g, (m) => `<span class="check">${/checked/.test(m) ? "☑" : "☐"}</span>`);
      paper(tab, html);
      for (const c of tab.view.querySelectorAll("pre code[class^=language-]")) { const language = c.className.slice(9); if (hljs.getLanguage(language)) c.innerHTML = hljs.highlight(c.textContent, { language }).value; }
      return;
    }
    case "pptx": return deck(tab, await bytes());
    case "epub": return epub(tab, await bytes());
    case "fb2": return fb2(tab, await bytes());
    case "odt": return odt(tab, await bytes());
    case "zip": case "jar": case "apk": return archive(tab, await bytes());
    default:
      return code(tab, ext, await bytes());
  }
}

function parseSheets(buffer, csv, convert) {
  return new Promise((resolve, reject) => {
    const w = new Worker("/sheet-worker.js");
    const done = (fn, v) => { clearTimeout(timer); w.terminate(); fn(v); };
    const timer = setTimeout(() => done(reject, fail("Таблица слишком большая или повреждена.")), 30000);
    w.onmessage = ({ data }) => data.error ? done(reject, fail(data.error)) : done(resolve, data.sheets);
    w.onerror = () => done(reject, fail("Не удалось прочитать таблицу."));
    w.postMessage({ buffer, csv, convert }, [buffer]);
  });
}

function renderSheets(tab, sheets) {
  sheetView(tab, sheets.map((s) => ({ name: s.name, note: s.cut && "Показаны первые 5000 строк и 200 столбцов.", empty: !s.rows.length, draw() {
    const table = el("table"), head = el("tr"), thead = el("thead"), body = el("tbody");
    head.append(el("th"), ...s.cols.map((c) => el("th", "", c)));
    thead.append(head);
    s.rows.forEach((row, i) => {
      const tr = el("tr");
      tr.append(el("th", "", i + 1), ...row.map((c, x) => {
        if (c === 0) return "";
        const td = el("td", c?.[1] ? "n" : "", c?.[0] ?? "");
        td.dataset.at = s.cols[x] + (i + 1);
        if (c?.[2]) [td.colSpan, td.rowSpan] = c[2];
        return td;
      }));
      body.append(tr);
    });
    table.append(thead, body);
    return table;
  } })));
}
/** Общая рамка таблиц: строка с полным содержимым ячейки, сетка, листы. */
function sheetView(tab, sheets) {
  tab.view.classList.add("sheet");
  const line = el("div", "cellbar"), at = el("b"), value = el("span"), note = el("div", "note"), grid = el("div", "grid"), bar = el("div", "sheets");
  line.append(at, value);
  grid.onclick = (e) => {
    const td = e.target.closest("td");
    if (!td) return;
    grid.querySelector("td.sel")?.classList.remove("sel");
    td.classList.add("sel");
    at.textContent = td.dataset.at;
    value.textContent = td.dataset.full ?? td.textContent;
  };
  const pick = (s, b) => {
    for (const x of bar.children) x.classList.toggle("on", x === b);
    note.hidden = !s.note;
    note.textContent = s.note || "";
    closeFind();
    at.textContent = "";
    value.textContent = "Нажмите на ячейку, чтобы увидеть её целиком";
    grid.scrollTo(0, 0);
    grid.replaceChildren(s.empty ? el("div", "msg", "Лист пустой") : s.draw());
  };
  for (const s of sheets) {
    const b = el("button", "", s.name);
    b.onclick = () => pick(s, b);
    bar.append(b);
  }
  bar.hidden = sheets.length < 2;
  tab.zoomed = grid;
  tab.view.replaceChildren(line, note, grid, bar);
  bar.firstChild?.click();
}
/** .xlsx с цветами, шрифтами, ширинами и форматами чисел. */
async function book(tab, data) {
  await Promise.all([lib("exceljs.min.js"), lib("xlsx.full.min.js"), typeof xlsxRead === "undefined" && lib("../xlsx-read.js")]);
  const { snap } = await xlsxRead.open(data, tab.name ?? ""), MAX = 2000;
  sheetView(tab, snap.sheetOrder.map((id) => snap.sheets[id]).filter((s) => !s.hidden).map((s) => {
    const ys = Object.keys(s.cellData).map(Number), last = Math.min(MAX, Math.max(-1, ...ys)), cols = Math.min(100, Math.max(-1, ...ys.map((y) => Math.max(...Object.keys(s.cellData[y]).map(Number)))));
    return { name: s.name, empty: last < 0, note: Math.max(...ys) > MAX && "Показаны первые 2000 строк.", draw() {
      const table = el("table", "styled"), cg = el("colgroup"), head = el("tr"), thead = el("thead"), body = el("tbody"), skip = new Set(), spans = {};
      for (const m of s.mergeData) { spans[m.startRow + ":" + m.startColumn] = m; for (let y = m.startRow; y <= Math.min(last, m.endRow); y++) for (let x = m.startColumn; x <= Math.min(cols, m.endColumn); x++) if (y !== m.startRow || x !== m.startColumn) skip.add(y + ":" + x); }
      const letter = xlsxRead.colName, fx = s.freeze.xSplit, fy = s.freeze.ySplit, width = (x) => s.columnData[x]?.hd ? 0 : s.columnData[x]?.w ?? s.defaultColumnWidth;
      cg.append(el("col"));
      cg.firstChild.style.width = "44px";
      head.append(el("th"));
      let total = 44;
      const lefts = [], tops = [];
      for (let x = 0; x <= cols; x++) { const c = el("col"); c.style.width = width(x) + "px"; if (!width(x)) c.style.visibility = "collapse"; lefts[x] = total; total += width(x); cg.append(c); const th = el("th", "", letter(x)); if (x < fx && lefts[x] + width(x) < innerWidth * .6) { th.style.left = lefts[x] + "px"; th.style.zIndex = 5; } head.append(th); }
      table.style.width = total + "px";
      thead.append(head);
      let top = 26;
      for (let y = 0; y <= last; y++) {
        if (s.rowData[y]?.hd) continue;
        const tr = el("tr"), h = s.rowData[y]?.h ?? 26;
        tr.append(el("th", "", y + 1));
        tr.style.height = Math.max(26, h) + "px";
        tops[y] = top;
        top += Math.max(26, h);
        for (let x = 0; x <= cols; x++) {
          if (skip.has(y + ":" + x)) continue;
          const c = s.cellData[y]?.[x], st = snap.styles[c?.s] ?? {}, td = el("td"), m = spans[y + ":" + x];
          td.dataset.at = letter(x) + (y + 1);
          if (m) { td.colSpan = Math.min(cols, m.endColumn) - x + 1; td.rowSpan = Math.min(last, m.endRow) - y + 1; }
          if (c && c.v != null) {
            td.textContent = xlsxRead.show(c, st);
            if (c.f) td.dataset.full = td.textContent + "    " + c.f;
            if (c.t === 2) td.className = "n";
          }
          const z = td.style;
          if (st.bg) z.background = st.bg.rgb;
          if (st.cl) z.color = st.cl.rgb;
          if (st.bl) z.fontWeight = 700;
          if (st.it) z.fontStyle = "italic";
          if (st.fs && st.fs !== 11) z.fontSize = st.fs * 1.2 + "px";
          if (st.ul || st.st) z.textDecoration = [st.ul && "underline", st.st && "line-through"].filter(Boolean).join(" ");
          if (st.ht) z.textAlign = ["", "left", "center", "right", "justify"][st.ht] ?? "";
          if (st.vt) z.verticalAlign = ["", "top", "middle", "bottom"][st.vt];
          if (st.tb === 3) z.whiteSpace = "pre-wrap";
          for (const [k, side] of [["t", "Top"], ["r", "Right"], ["b", "Bottom"], ["l", "Left"]]) if (st.bd?.[k]) z["border" + side] = `${st.bd[k].s === 13 ? 3 : st.bd[k].s >= 7 ? 2 : 1}px solid ${st.bd[k].cl.rgb}`;
          // закреплённые строки и столбцы, как в Excel
          if (y < fy) { z.position = "sticky"; z.top = tops[y] + "px"; z.zIndex = 2; }
          if (x < fx && lefts[fx] < innerWidth * .6) { z.position = "sticky"; z.left = lefts[x] + "px"; z.zIndex = y < fy ? 3 : 1; }
          if (z.position && !st.bg) z.background = "var(--paper)";
          tr.append(td);
        }
        body.append(tr);
      }
      table.append(cg, thead, body);
      return table;
    } };
  }));
}

// ---- текст и код ----
const libs = {};
const lib = (name) => libs[name] ??= new Promise((ok, no) => {
  const s = el("script");
  s.src = name.startsWith("../") ? name.slice(2) : "/vendor/" + name;
  s.onload = ok;
  s.onerror = () => { delete libs[name]; no(fail("Не удалось загрузить часть программы.")); };
  document.head.append(s);
});
function decodeText(b) {
  const u = new Uint8Array(b);
  if (u[0] === 0xff && u[1] === 0xfe) return new TextDecoder("utf-16le").decode(b);
  if (u[0] === 0xfe && u[1] === 0xff) return new TextDecoder("utf-16be").decode(b);
  try { return new TextDecoder("utf-8", { fatal: true }).decode(b); } catch { return new TextDecoder("windows-1251").decode(b); }
}
const LANG = { yml: "yaml", htm: "xml", html: "xml", xaml: "xml", axaml: "xml", csproj: "xml", svg: "xml", ps1: "powershell", h: "c", hpp: "cpp", cc: "cpp", jsonl: "json", geojson: "json", ipynb: "json", mjs: "javascript", cjs: "javascript", jsx: "javascript", tsx: "typescript", conf: "ini", toml: "ini", env: "ini", properties: "ini", gradle: "java", bat: "dos", cmd: "dos", vue: "xml" };
const MAX_TEXT = 2 * 1024 * 1024;
async function code(tab, ext, b) {
  const head = new Uint8Array(b, 0, Math.min(b.byteLength, 4096)), wide = head[0] === 0xff || head[0] === 0xfe;
  if (!wide && head.includes(0)) throw fail("Это не текстовый файл, показать его не получится.");
  const cut = b.byteLength > MAX_TEXT, note = cut && el("div", "note", "Файл большой, показаны первые 2 МБ.");
  let text = decodeText(cut ? b.slice(0, MAX_TEXT) : b).replace(/\r\n?/g, "\n"), data;
  if (/^(json|geojson|ipynb)$/.test(ext) && !cut) try { data = JSON.parse(text); text = JSON.stringify(data, null, 2); } catch { /* показываем как есть */ }
  if (ext === "txt") {
    const page = el("article", "read");
    page.append(el("pre", "", text));
    tab.zoomed = page;
    return tab.view.replaceChildren(...(note ? [note] : []), page);
  }
  const page = el("article", "code"), lines = el("div", "lines"), pre = el("pre", "", text);
  if (text.length < 300000) {
    await lib("highlight.min.js");
    const language = LANG[ext] ?? ext;
    if (hljs.getLanguage(language)) pre.innerHTML = hljs.highlight(text, { language }).value; // библиотека сама экранирует текст
  }
  lines.textContent = Array.from({ length: text.split("\n").length }, (_, i) => i + 1).join("\n");
  page.append(lines, pre);
  const show = (node) => { tab.zoomed = node; tab.view.replaceChildren(...(note ? [note] : []), node); applyZoom(tab); };
  const wrap = { icon: "wrap-text", label: "Перенос строк", get on() { return page.classList.contains("wrap"); }, run() { page.classList.toggle("wrap"); } };
  if (data && typeof data === "object") {
    const tree = jsonTree(data), flip = { icon: "list-tree", label: "Дерево", on: true, run() { this.on = !this.on; show(this.on ? tree : page); tab.tools = this.on ? [flip] : [flip, wrap]; } };
    tab.tools = [flip];
    return show(tree);
  }
  tab.tools = [wrap];
  show(page);
}
/** JSON в виде дерева. Ветки строятся при раскрытии, поэтому большие файлы не тормозят. */
function jsonTree(data) {
  const root = el("article", "tree");
  const leaf = (v) => el("span", "v " + (v === null ? "nil" : typeof v), typeof v === "string" ? v : String(v));
  function branch(key, v, depth) {
    if (v === null || typeof v !== "object") { const r = el("div", "leaf"); if (key != null) r.append(el("span", "k", key)); r.append(leaf(v)); return r; }
    const d = el("details"), s = el("summary"), list = Array.isArray(v), all = Object.entries(v);
    if (key != null) s.append(el("span", "k", key));
    s.append(el("span", "n", list ? `список, ${all.length}` : all.length ? `полей: ${all.length}` : "пусто"));
    d.append(s);
    const fill = () => { if (d.childElementCount > 1) return; const box = el("div", "in"); for (const [k, x] of all.slice(0, 1000)) box.append(branch(list ? +k + 1 : k, x, depth + 1)); if (all.length > 1000) box.append(el("div", "leaf", `ещё ${all.length - 1000}: откройте вид текстом`)); d.append(box); };
    d.ontoggle = () => { if (d.open) fill(); };
    if (depth < 2) { fill(); d.open = true; }
    return d;
  }
  const v = Object.entries(data);
  for (const [k, x] of v.slice(0, 1000)) root.append(branch(Array.isArray(data) ? +k + 1 : k, x, 1));
  if (!v.length) root.append(el("div", "leaf", "пусто"));
  return root;
}
const clean = (html) => DOMPurify.sanitize(html, { USE_PROFILES: { html: true }, FORBID_TAGS: ["style", "form", "input"], FORBID_ATTR: ["style"], ALLOWED_URI_REGEXP: /^(?:https?:|mailto:|#|data:image\/|blob:)/i });
/** Текст для чтения: цвета берутся из темы, размер букв меняется масштабом. */
function article(html, cls = "") {
  const page = el("article", "read " + cls);
  page.innerHTML = clean(html);
  for (const a of page.querySelectorAll("a[href]")) if (!a.getAttribute("href").startsWith("#")) a.target = "_blank";
  for (const t of page.querySelectorAll("table")) { const w = el("div", "wide"); t.replaceWith(w); w.append(t); for (const c of t.querySelectorAll("td,th")) if (c.textContent.trim().length < 13) c.classList.add("short"); }
  return page;
}
function paper(tab, html, cls) {
  const page = article(html, cls);
  tab.zoomed = page;
  tab.view.replaceChildren(page);
  contents(tab, page);
}
/** Содержание, если в тексте есть хотя бы три заголовка. */
function contents(tab, page) {
  const heads = [...page.querySelectorAll("h1,h2,h3")].filter((h) => h.textContent.trim()), top = Math.min(...heads.map((h) => +h.localName[1]));
  tab.toc = heads.length > 2 ? heads.slice(0, 500).map((h) => ({ text: h.textContent.trim(), deep: +h.localName[1] - top, go: () => h.scrollIntoView({ block: "start" }) })) : null;
}
function applyZoom(tab, z = tab.zoom ?? 1) {
  tab.zoom = Math.min(5, Math.max(0.5, z));
  tab.zoomed?.style.setProperty("--zoom", tab.zoom);
}

// ---- Word ----
async function word(tab, data) {
  const narrow = () => tab.view.clientWidth < 700;
  let page, read;
  const asRead = async () => read ??= article((await mammoth.convertToHtml({ arrayBuffer: data })).value);
  const asPage = async () => {
    if (page) return page;
    await lib("jszip.min.js");
    await lib("docx-preview.min.js");
    page = el("div", "word");
    const css = el("div");
    await docx.renderAsync(data, page, css, { className: "docx", inWrapper: true, renderAltChunks: false, useBase64URL: true, experimental: false });
    page.prepend(css);
    for (const f of page.querySelectorAll("iframe, object, embed, script")) f.remove();
    for (const a of page.querySelectorAll("a[href]")) { const h = a.getAttribute("href"); if (/^(https?:|mailto:)/i.test(h)) a.target = "_blank"; else if (!h.startsWith("#")) a.removeAttribute("href"); }
    return page;
  };
  const show = async (pages) => {
    const node = await (pages ? asPage() : asRead());
    tab.zoomed = node;
    tab.view.replaceChildren(node);
    if (pages) {
      const w = Math.max(...[...node.querySelectorAll("section.docx")].map((s) => s.offsetWidth / (parseFloat(getComputedStyle(node).zoom) || 1)), 1);
      node.style.setProperty("--fit", Math.min(1.15, (tab.view.clientWidth - (narrow() ? 16 : 48)) / w));
      tab.toc = null;
    } else contents(tab, node);
    applyZoom(tab, 1);
  };
  const flip = { icon: "file-text", label: "Вид страницы", on: !narrow(), async run() { this.on = !this.on; await show(this.on); } };
  tab.tools = [flip];
  try { await show(flip.on); } catch (e) { if (!flip.on) throw e; console.warn(e); flip.on = false; tab.tools = []; await show(false); }
}

// ---- картинки ----
/** Двумя пальцами или двойным нажатием увеличить, одним двигать. */
function photo(tab, img) {
  let z = 1, x = 0, y = 0, start = null, last = 0;
  const on = new Map(), box = tab.view, put = () => {
    const mx = Math.max(0, (img.clientWidth * z - box.clientWidth) / 2), my = Math.max(0, (img.clientHeight * z - box.clientHeight) / 2);
    x = Math.max(-mx, Math.min(mx, x));
    y = Math.max(-my, Math.min(my, y));
    img.style.transform = `translate(${x}px,${y}px) scale(${z})`;
  };
  const at = () => { const r = box.getBoundingClientRect(), p = [...on.values()], cx = p.reduce((s, q) => s + q.x, 0) / p.length - r.left - r.width / 2, cy = p.reduce((s, q) => s + q.y, 0) / p.length - r.top - r.height / 2; return { cx, cy, d: p.length > 1 ? Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y) : 0 }; };
  const scale = (n, cx, cy) => { n = Math.max(1, Math.min(8, n)); x = cx - (cx - x) * n / z; y = cy - (cy - y) * n / z; z = n; put(); };
  const begin = () => { start = on.size ? { ...at(), z, x, y } : null; };
  img.draggable = false;
  box.onpointerdown = (e) => { box.setPointerCapture(e.pointerId); on.set(e.pointerId, { x: e.clientX, y: e.clientY }); begin(); };
  box.onpointermove = (e) => {
    if (!on.has(e.pointerId) || !start) return;
    on.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const a = at();
    if (on.size > 1) { z = start.z; x = start.x; y = start.y; scale(start.z * a.d / start.d, start.cx, start.cy); x += a.cx - start.cx; y += a.cy - start.cy; } else { x = start.x + a.cx - start.cx; y = start.y + a.cy - start.cy; }
    put();
  };
  box.onpointerup = box.onpointercancel = (e) => {
    const one = on.size === 1 && start && Math.hypot(at().cx - start.cx, at().cy - start.cy) < 8, p = on.size && at();
    on.delete(e.pointerId);
    begin();
    if (!one || e.type !== "pointerup") return;
    if (Date.now() - last < 300) { scale(z > 1 ? 1 : 3, p.cx, p.cy); last = 0; } else last = Date.now();
  };
  box.onwheel = (e) => { e.preventDefault(); const r = box.getBoundingClientRect(); scale(z * (e.deltaY < 0 ? 1.15 : 1 / 1.15), e.clientX - r.left - r.width / 2, e.clientY - r.top - r.height / 2); };
  tab.zoomed = null;
  tab.dark = true;
}
/** Обложка для звука: рисунок зависит от имени файла. */
function wave(name) {
  let h = 7;
  for (const c of name) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  const w = el("div", "wave");
  for (let i = 0; i < 36; i++) { const b = el("i"); h = (h * 1103515245 + 12345) >>> 0; b.style.height = 14 + (h >>> 8) % 78 * Math.sin((i + 1) / 37 * Math.PI) + "%"; w.append(b); }
  return w;
}

// ---- PDF без встроенного просмотра ----
async function pdfPages(tab, data) {
  const pdf = await import("/vendor/pdf/pdf.js");
  pdf.GlobalWorkerOptions.workerSrc = "/vendor/pdf/worker.js";
  let doc;
  try { doc = await pdf.getDocument({ data, standardFontDataUrl: "/vendor/pdf/fonts/", isEvalSupported: false }).promise; }
  catch (e) { throw fail(e.name === "PasswordException" ? "PDF защищён паролем, такой файл zeithub.nota пока не открывает." : "PDF повреждён, открыть не получилось."); }
  const first = (await doc.getPage(1)).getViewport({ scale: 1 }), box = el("div", "pdf");
  tab.zoomed = box;
  tab.pages = { count: doc.numPages, items: () => box.children };
  tab.view.classList.add("pages");
  tab.view.replaceChildren(box);
  // рисуем только видимые страницы, далёкие освобождаем: иначе большой файл займёт всю память
  const watch = new IntersectionObserver((list) => {
    for (const { target: p, isIntersecting } of list) {
      p.near = isIntersecting;
      if (!isIntersecting) { p.task?.cancel(); p.task = null; p.replaceChildren(); } else if (!p.firstChild && !p.busy) draw(p);
    }
  }, { root: tab.view, rootMargin: "100% 0px" });
  async function draw(p) {
    p.busy = true;
    try {
      const page = await doc.getPage(p.n), size = page.getViewport({ scale: 1 });
      p.style.aspectRatio = size.width + "/" + size.height;
      if (!p.near) return;
      const c = el("canvas"), v = page.getViewport({ scale: Math.min(2400, p.clientWidth * Math.min(3, devicePixelRatio * 1.3)) / size.width });
      c.width = v.width;
      c.height = v.height;
      p.task = page.render({ canvasContext: c.getContext("2d"), viewport: v });
      await p.task.promise;
      if (p.near) p.replaceChildren(c);
    } catch (e) { if (e.name !== "RenderingCancelledException") p.replaceChildren(el("div", "msg", "Страницу не удалось показать")); }
    finally { p.busy = false; if (p.near && !p.firstChild) requestAnimationFrame(() => p.near && !p.busy && !p.firstChild && draw(p)); }
  }
  // после увеличения перерисовываем резче
  tab.crisp = () => { for (const p of box.children) if (p.near && !p.busy) { const old = p.firstChild; if (old?.localName === "canvas" && old.width < p.clientWidth * devicePixelRatio * .9 && old.width < 2400) draw(p); } };
  for (let n = 1; n <= doc.numPages; n++) {
    const p = el("div", "sheet-page");
    p.n = n;
    p.style.aspectRatio = first.width + "/" + first.height;
    p.setAttribute("aria-label", `Страница ${n} из ${doc.numPages}`);
    box.append(p);
    watch.observe(p);
  }
}

// ---- документы внутри zip ----
async function unzip(b) {
  await lib("jszip.min.js");
  const zip = await JSZip.loadAsync(b), text = (p) => zip.file(p)?.async("string");
  return { zip, text, xml: async (p) => { const t = await text(p); return t && new DOMParser().parseFromString(t, "application/xml"); } };
}
const tags = (node, name) => [...node.getElementsByTagNameNS("*", name)];
const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
function join(base, rel) {
  const out = base.split("/").slice(0, -1);
  for (const p of decodeURIComponent(rel.split("#")[0]).split("/")) p === ".." ? out.pop() : p !== "." && out.push(p);
  return out.filter(Boolean).join("/");
}
async function picture(zip, path) {
  const f = zip.file(path), type = { png: "png", jpg: "jpeg", jpeg: "jpeg", gif: "gif", webp: "webp", svg: "svg+xml" }[path.split(".").pop().toLowerCase()];
  return f && type ? `data:image/${type};base64,` + await f.async("base64") : null;
}
async function deck(tab, b) {
  await lib("../slides.js");
  const d = await slides.open(b), box = el("div", "deck");
  if (!d.count) throw fail("В презентации нет слайдов.");
  tab.zoomed = box;
  tab.pages = { count: d.count, word: "Слайд", items: () => box.children };
  const watch = new IntersectionObserver((list) => { for (const { target: f, isIntersecting } of list) if (isIntersecting) { watch.unobserve(f); d.draw(f.n).then((s) => f.replaceChildren(s), () => f.replaceChildren(el("div", "msg", "Слайд не удалось показать"))); } }, { root: tab.view, rootMargin: "100% 0px" });
  for (let n = 0; n < d.count; n++) { const f = el("figure"); f.n = n; f.style.aspectRatio = d.ratio; f.setAttribute("aria-label", `Слайд ${n + 1} из ${d.count}`); box.append(f); }
  tab.view.replaceChildren(box);
  for (const f of box.children) watch.observe(f);
}
const title = (name, author, cover) => `<header>${cover ? `<img src="${cover}" alt="">` : ""}<p class="book">${esc(name)}</p><p class="author">${esc(author)}</p></header>`;
async function epub(tab, b) {
  const { zip, text, xml } = await unzip(b), root = tags(await xml("META-INF/container.xml"), "rootfile")[0].getAttribute("full-path"), opf = await xml(root);
  const items = Object.fromEntries(tags(opf, "item").map((i) => [i.getAttribute("id"), join(root, i.getAttribute("href"))]));
  const meta = (n) => tags(opf, n)[0]?.textContent.trim() ?? "", coverId = tags(opf, "meta").find((m) => m.getAttribute("name") === "cover")?.getAttribute("content");
  const cover = await picture(zip, items[coverId] ?? join(root, tags(opf, "item").find((i) => /cover-image/.test(i.getAttribute("properties") ?? ""))?.getAttribute("href") ?? ""));
  let html = title(meta("title"), meta("creator"), cover);
  for (const ref of tags(opf, "itemref")) {
    const path = items[ref.getAttribute("idref")], src = path && await text(path);
    if (!src) continue;
    const d = new DOMParser().parseFromString(src, "text/html");
    for (const img of d.querySelectorAll("img[src], image")) {
      const data = await picture(zip, join(path, img.getAttribute("src") ?? img.getAttribute("xlink:href") ?? ""));
      if (img.localName === "img") data ? img.setAttribute("src", data) : img.remove();
      else if (data) { const n = d.createElement("img"); n.src = data; img.closest("svg").replaceWith(n); }
    }
    for (const a of d.querySelectorAll("a[href]")) if (!/^https?:/.test(a.getAttribute("href"))) a.removeAttribute("href");
    html += "<section>" + d.body.innerHTML + "</section>";
  }
  paper(tab, html, "novel");
}
async function fb2(tab, b) {
  const raw = new TextDecoder("latin1").decode(b.slice(0, 200)), enc = raw.match(/encoding="([^"]+)"/)?.[1] ?? "utf-8";
  const d = new DOMParser().parseFromString(new TextDecoder(enc).decode(b), "application/xml");
  const pics = Object.fromEntries(tags(d, "binary").map((x) => [x.getAttribute("id"), `data:${x.getAttribute("content-type")};base64,` + x.textContent.replace(/\s/g, "")]));
  const map = { p: "p", title: "h2", subtitle: "h3", emphasis: "em", strong: "strong", v: "p", cite: "blockquote", epigraph: "blockquote", section: "section", "text-author": "p" };
  const walk = (n) => {
    if (n.nodeType === 3) return esc(n.data);
    if (n.nodeType !== 1) return "";
    if (n.localName === "image") { const src = pics[[...n.attributes].find((a) => a.localName === "href")?.value.slice(1)]; return src ? `<img src="${esc(src)}">` : ""; }
    if (n.localName === "title") return "<h2>" + tags(n, "p").map((p) => esc(p.textContent)).join("<br>") + "</h2>";
    if (n.localName === "empty-line") return "<br>";
    const inner = [...n.childNodes].map(walk).join(""), t = map[n.localName];
    return t ? `<${t}>${inner}</${t}>` : inner;
  };
  const bodies = tags(d, "body");
  if (!bodies.length) throw fail("Книга повреждена: текст не найден.");
  const info = tags(d, "title-info")[0], who = info && tags(info, "author")[0], pic = info && tags(info, "coverpage")[0]?.firstElementChild;
  const head = info ? title(tags(info, "book-title")[0]?.textContent ?? "", who ? [...who.children].filter((x) => /name$/.test(x.localName)).map((x) => x.textContent).join(" ") : "", pics[[...(pic?.attributes ?? [])].find((a) => a.localName === "href")?.value.slice(1)]) : "";
  paper(tab, head + bodies.map(walk).join(""), "novel");
}
async function odt(tab, b) {
  const { zip, xml } = await unzip(b), pics = {};
  for (const f of zip.file(/^Pictures\//)) pics[f.name] = await picture(zip, f.name);
  const walk = (n) => {
    if (n.nodeType === 3) return esc(n.data);
    if (n.nodeType !== 1) return "";
    const inner = () => [...n.childNodes].map(walk).join("");
    switch (n.localName) {
      case "h": { const l = Math.min(6, n.getAttribute("text:outline-level") || 1); return `<h${l}>${inner()}</h${l}>`; }
      case "p": return `<p>${inner()}</p>`;
      case "list": return `<ul>${inner()}</ul>`;
      case "list-item": return `<li>${inner()}</li>`;
      case "table": return `<table>${inner()}</table>`;
      case "table-row": return `<tr>${inner()}</tr>`;
      case "table-cell": return `<td>${inner()}</td>`;
      case "s": return " ".repeat(+n.getAttribute("text:c") || 1);
      case "tab": return "\t";
      case "line-break": return "<br>";
      case "image": { const src = pics[n.getAttribute("xlink:href")]; return src ? `<img src="${src}">` : ""; }
      case "annotation": case "tracked-changes": case "sequence-decls": return "";
      default: return inner();
    }
  };
  paper(tab, [...tags(await xml("content.xml"), "text")[0].childNodes].map(walk).join(""));
}
async function archive(tab, b) {
  const { zip } = await unzip(b), page = el("article", "files"), list = Object.values(zip.files).filter((f) => !f.dir), n = list.length, by = new Map();
  for (const f of list.slice(0, 3000)) { const dir = f.name.includes("/") ? f.name.replace(/\/[^/]*$/, "") : ""; by.set(dir, [...(by.get(dir) ?? []), f]); }
  for (const [dir, files] of [...by].sort((x, y) => x[0].localeCompare(y[0], "ru"))) {
    if (dir) page.append(el("h3", "", dir));
    for (const f of files) {
      const r = el("button", "row"), t = el("span", "text"), name = f.name.split("/").pop(), full = f._data?.uncompressedSize ?? 0;
      t.append(el("b", "", name), el("span", "", bytesText(full)));
      r.append(typeTile(name), t);
      r.onclick = async () => {
        if (full > 100 * 1024 * 1024) return;
        r.disabled = true;
        try { tab.inside?.(new File([await f.async("blob")], name)); } finally { r.disabled = false; }
      };
      page.append(r);
    }
  }
  tab.zoomed = page;
  tab.view.replaceChildren(...(n > 3000 ? [el("div", "note", "Показаны первые 3000 файлов.")] : []), ...(n ? [page] : [el("div", "msg", "Архив пустой")]));
}
const KIND = { pdf: "pdf", doc: "doc", docx: "doc", odt: "doc", xlsx: "xls", xlsm: "xls", xls: "xls", ods: "xls", csv: "xls", tsv: "xls", pptx: "ppt", epub: "book", fb2: "book", zip: "zip", jpg: "img", jpeg: "img", png: "img", gif: "img", webp: "img", bmp: "img", svg: "img", avif: "img", ico: "img", mp4: "av", m4v: "av", mov: "av", webm: "av", mkv: "av", mp3: "av", wav: "av", ogg: "av", m4a: "av", flac: "av", opus: "av" };
function typeTile(name) {
  const ext = name.includes(".") ? name.split(".").pop().toLowerCase() : "файл";
  return el("span", "kind k-" + (KIND[ext] ?? "etc"), ext.slice(0, 4));
}
function bytesText(n) {
  const u = ["Б", "КБ", "МБ", "ГБ"];
  let i = 0;
  while (n >= 1024 && i < 3) { n /= 1024; i++; }
  return n.toLocaleString("ru", { maximumFractionDigits: n < 10 && i ? 1 : 0 }) + " " + u[i];
}

/** Масштаб двумя пальцами внутри документа, чтобы шапка и кнопки оставались на месте. */
function pinch(tab) {
  let from = null;
  const v = tab.view, gap = (t) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
  v.addEventListener("touchstart", (e) => { if (e.touches.length === 2 && tab.zoomed) from = { d: gap(e.touches), z: tab.zoom ?? 1 }; }, { passive: true });
  v.addEventListener("touchmove", (e) => {
    if (!from || e.touches.length !== 2) return;
    e.preventDefault();
    const s = tab.zoomed.classList.contains("grid") ? tab.zoomed : v, r = s.getBoundingClientRect(), x = (e.touches[0].clientX + e.touches[1].clientX) / 2 - r.left, y = (e.touches[0].clientY + e.touches[1].clientY) / 2 - r.top;
    const old = tab.zoom ?? 1, w = s.scrollWidth, h = s.scrollHeight, fx = (s.scrollLeft + x) / w, fy = (s.scrollTop + y) / h;
    applyZoom(tab, from.z * gap(e.touches) / from.d);
    if (old !== tab.zoom) { s.scrollLeft = fx * s.scrollWidth - x; s.scrollTop = fy * s.scrollHeight - y; }
  }, { passive: false });
  v.addEventListener("touchend", () => { if (from) tab.crisp?.(); from = null; });
}
