// Правка PDF: текст, маркер, перо, картинки, страницы. Исходный файл остаётся внутри, поверх дорисовываем своё.
const pdfEdit = (() => {
  const COLORS = ["#000000", "#ffffff", "#7f7f7f", "#c00000", "#ff6b00", "#ffc000", "#00a65a", "#0070c0", "#002060", "#7030a0"];
  const LINE = 1.2, BASE = .93; // высота строки и место базовой линии для Liberation Sans
  const A4 = [595.28, 841.89];

  async function open(stage, data, changed, say) {
    const pdf = await import("/vendor/pdf/pdf.js");
    pdf.GlobalWorkerOptions.workerSrc = "/vendor/pdf/worker.js";
    if (!window.PDFLib) await lib("../office/pdf-lib.js");
    const files = [], load = async (bytes) => {
      let view;
      try { await PDFLib.PDFDocument.load(bytes); view = await pdf.getDocument({ data: bytes.slice(0), standardFontDataUrl: "/vendor/pdf/fonts/", isEvalSupported: false }).promise; }
      catch (e) { throw Object.assign(new Error(), { userText: /encrypt|password/i.test(e.name + e.message) ? "PDF защищён от изменений. Смотреть можно, править нет." : "PDF повреждён, для правки не открылся." }); }
      files.push({ bytes, view });
      return files.length - 1;
    };
    let pages = [];
    if (data) { const f = await load(data); for (let i = 0; i < files[f].view.numPages; i++) pages.push({ f, i, turn: 0, objs: [] }); } else pages.push({ f: -1, i: 0, turn: 0, objs: [] });
    for (const [w, file] of [["400", "Regular"], ["700", "Bold"]]) { const ff = new FontFace("NotaPDF", `url(/office/LiberationSans-${file}.ttf)`, { weight: w }); document.fonts.add(ff); ff.load().catch(() => {}); }

    const wrap = el("div", "pe"), bar = el("div", "se-bar"), list = el("div", "pe-list");
    wrap.append(bar, list);
    stage.replaceChildren(wrap);
    let tool = "move", color = "#000000", sel = null, typing = null, dead = false;
    const undo = [];
    const copy = (ps) => ps.map((p) => ({ ...p, objs: p.objs.map((o) => ({ ...o })) }));
    function step() { undo.push(copy(pages)); if (undo.length > 80) undo.shift(); changed(); }
    const size = (p) => p.w ? [p.w, p.h] : A4;
    const btn = (ic, label, run, on, text) => { const b = el("button", (on ? "on" : "") + (text ? " wide" : "")); b.type = "button"; b.append(ic.length < 3 ? el("b", "", ic) : icon(ic, 19)); if (text) b.append(el("span", "", text)); b.title = label; b.setAttribute("aria-label", label); if (on != null) b.setAttribute("aria-pressed", !!on); b.onpointerdown = (e) => e.preventDefault(); b.onclick = run; return b; };

    // ---- страницы ----
    const near = new IntersectionObserver((es) => { for (const { target: s, isIntersecting } of es) { s.near = isIntersecting; if (isIntersecting) picture(s); else { s.canvas?.remove(); s.canvas = null; } } }, { root: list, rootMargin: "120% 0px" });
    async function measure(p) {
      if (p.w || p.f < 0) return;
      const pg = await files[p.f].view.getPage(p.i + 1);
      p.base = pg.rotate;
      const v = pg.getViewport({ scale: 1, rotation: (pg.rotate + p.turn) % 360 });
      p.w = v.width; p.h = v.height;
    }
    async function picture(s) {
      const p = s.page;
      if (p.f < 0 || s.canvas || s.busy) return;
      s.busy = true;
      try {
        const pg = await files[p.f].view.getPage(p.i + 1), rotation = (pg.rotate + p.turn) % 360, w = Math.min(2200, s.clientWidth * Math.min(3, devicePixelRatio * 1.3)), v = pg.getViewport({ scale: w / p.w, rotation }), c = el("canvas");
        c.width = v.width; c.height = v.height;
        await pg.render({ canvasContext: c.getContext("2d", { willReadFrequently: true }), viewport: v }).promise;
        if (s.near && !dead) { s.prepend(c); s.canvas = c; }
      } finally { s.busy = false; }
    }
    async function all(keep = true) {
      commit();
      const top = list.scrollTop;
      for (const p of pages) await measure(p);
      if (dead) return;
      list.replaceChildren(...pages.map((p, n) => {
        const box = el("section"), s = el("div", "pe-page"), head = el("div", "pe-head");
        s.page = p;
        s.style.aspectRatio = size(p).join("/");
        head.append(el("span", "", `Страница ${n + 1}`),
          btn("arrow-up", "Страницу выше", () => shift(n, -1)), btn("arrow-down", "Страницу ниже", () => shift(n, 1)),
          btn("rotate-cw", "Повернуть", () => turn(p)), btn("file-plus", "Пустая страница после этой", () => { step(); pages.splice(n + 1, 0, { f: -1, i: 0, turn: 0, objs: [], w: p.w, h: p.h }); all(); }),
          btn("trash-2", "Удалить страницу", () => { if (pages.length < 2) return say("Последнюю страницу удалить нельзя.", true); step(); pages.splice(n, 1); all(); }));
        box.append(head, s);
        draw(s);
        near.observe(s);
        return box;
      }));
      if (keep) list.scrollTop = top;
      drawBar();
    }
    function shift(n, d) { const m = n + d; if (m < 0 || m >= pages.length) return; step(); [pages[n], pages[m]] = [pages[m], pages[n]]; all(); }
    function turn(p) {
      if (p.objs.length) return say("На странице уже есть добавленное. Сохраните, откройте заново и тогда поворачивайте.", true);
      step();
      if (p.f < 0) { const [w, h] = size(p); p.w = h; p.h = w; } else { p.turn = (p.turn + 90) % 360; p.w = 0; }
      all();
    }

    // ---- добавленное поверх ----
    const q = (p, v) => v / size(p)[0] * 100 + "cqw";
    function draw(s) {
      const p = s.page;
      for (const o of s.querySelectorAll(".pe-o")) o.remove();
      for (const o of p.objs) {
        const n = el("div", "pe-o " + o.t + (o === sel ? " on" : ""));
        n.obj = o;
        Object.assign(n.style, { left: q(p, o.x), top: q(p, o.y), ...(o.w && { width: q(p, o.w) }), ...(o.h && { height: q(p, o.h) }) });
        if (o.t === "text") { n.textContent = o.text; Object.assign(n.style, { fontSize: q(p, o.size), color: o.color, fontWeight: o.bold ? 700 : 400 }); }
        if (o.t === "rect") { n.style.background = o.color; if (o.multiply) n.style.mixBlendMode = "multiply"; }
        if (o.t === "img") { const i = el("img"); i.src = o.url; i.alt = ""; i.draggable = false; n.append(i); }
        if (o.t === "pen") { const v = document.createElementNS("http://www.w3.org/2000/svg", "svg"), l = document.createElementNS("http://www.w3.org/2000/svg", "polyline"); v.setAttribute("viewBox", `0 0 ${o.w} ${o.h}`); l.setAttribute("points", o.pts.map(([x, y]) => x + "," + y).join(" ")); Object.assign(l.style, { fill: "none", stroke: o.color, strokeWidth: o.size, strokeLinecap: "round", strokeLinejoin: "round" }); v.append(l); n.append(v); }
        if (o === sel && o.t !== "pen") { const h = el("i"); h.dataset.k = 1; n.append(h); }
        s.append(n);
      }
    }
    const redraw = () => { for (const s of list.querySelectorAll(".pe-page")) draw(s); drawBar(); };
    const at = (s, e) => { const r = s.getBoundingClientRect(), k = size(s.page)[0] / r.width; return [(e.clientX - r.left) * k, (e.clientY - r.top) * k]; };

    function type(s, o) {
      sel = o;
      redraw();
      const n = [...s.querySelectorAll(".pe-o")].find((x) => x.obj === o);
      n.querySelector("i")?.remove();
      n.contentEditable = "plaintext-only";
      if (n.contentEditable !== "plaintext-only") n.contentEditable = "true";
      typing = { n, o, s, was: o.text };
      n.focus();
      getSelection().selectAllChildren(n);
      if (o.text) getSelection().collapseToEnd();
      n.oninput = () => changed();
      drawBar();
    }
    function commit() {
      if (!typing) return;
      const { n, o, s, was } = typing, text = n.innerText.replace(/\n$/, "");
      typing = null;
      if (text !== was) { step(); }
      o.text = text;
      if (!text.trim()) { s.page.objs = s.page.objs.filter((x) => x !== o); if (sel === o) sel = null; }
      draw(s);
    }
    /** Строка исходного PDF под пальцем: закрываем её фоном и кладём сверху такую же, уже изменяемую. */
    async function take(s, x, y) {
      const p = s.page;
      if (p.f < 0) return false;
      const pg = await files[p.f].view.getPage(p.i + 1), v = pg.getViewport({ scale: 1, rotation: (pg.rotate + p.turn) % 360 }), all = (await pg.getTextContent()).items.filter((i) => i.str).map((i) => {
        const m = pdf.Util.transform(v.transform, i.transform), size = Math.hypot(m[2], m[3]);
        return { str: i.str, x: m[4], base: m[5], w: i.width, size, flat: Math.abs(m[1]) < .01 && m[0] > 0, bold: /bold|black|semib/i.test(pg.commonObjs.has(i.fontName) ? pg.commonObjs.get(i.fontName)?.name ?? "" : "") };
      });
      const hit = all.find((i) => i.flat && i.str.trim() && x >= i.x - 2 && x <= i.x + i.w + 2 && y >= i.base - i.size && y <= i.base + i.size * .3);
      if (!hit) return false;
      // соседние куски той же строки
      const line = all.filter((i) => i.flat && Math.abs(i.base - hit.base) < hit.size * .2 && Math.abs(i.size - hit.size) < hit.size * .15).sort((a, b) => a.x - b.x), i = line.indexOf(hit);
      let a = i, b = i;
      while (a > 0 && line[a].x - (line[a - 1].x + line[a - 1].w) < hit.size * .9) a--;
      while (b < line.length - 1 && line[b + 1].x - (line[b].x + line[b].w) < hit.size * .9) b++;
      const part = line.slice(a, b + 1), x0 = part[0].x, x1 = Math.max(...part.map((z) => z.x + z.w)), text = part.map((z, n) => (n && z.x - (part[n - 1].x + part[n - 1].w) > hit.size * .18 && !/\s$/.test(part[n - 1].str) && !/^\s/.test(z.str) ? " " : "") + z.str).join("").trimEnd();
      const box = { x: x0 - 1, y: hit.base - hit.size * .86, w: x1 - x0 + 2, h: hit.size * 1.14 }, [back, ink] = shades(s, box);
      step();
      p.objs.push({ t: "rect", ...box, color: back });
      const o = { t: "text", x: x0, y: hit.base - hit.size * BASE, size: hit.size, text, color: ink, bold: part.some((z) => z.bold) };
      p.objs.push(o);
      type(s, o);
      return true;
    }
    /** Цвет фона и букв внутри прямоугольника. */
    function shades(s, b) {
      const c = s.canvas;
      if (!c) return ["#ffffff", "#000000"];
      const k = c.width / size(s.page)[0], d = c.getContext("2d").getImageData(Math.max(0, b.x * k), Math.max(0, b.y * k), Math.max(1, b.w * k), Math.max(1, b.h * k)).data, n = new Map(), hex = (r, g, z) => "#" + [r, g, z].map((v) => v.toString(16).padStart(2, "0")).join("");
      for (let i = 0; i < d.length; i += 4) { const h = hex(d[i], d[i + 1], d[i + 2]); n.set(h, (n.get(h) ?? 0) + 1); }
      const top = [...n].sort((x, y) => y[1] - x[1]), back = top[0][0], rgb = (h) => h.slice(1).match(/../g).map((v) => parseInt(v, 16)), far = (h) => { const p = rgb(h), z = rgb(back); return Math.abs(p[0] - z[0]) + Math.abs(p[1] - z[1]) + Math.abs(p[2] - z[2]); };
      const ink = top.filter(([, c2]) => c2 > 2).sort((x, y) => far(y[0]) - far(x[0]))[0]?.[0] ?? "#000000";
      return [back, far(ink) > 60 ? ink : "#000000"];
    }

    list.addEventListener("pointerdown", async (e) => {
      const s = e.target.closest(".pe-page");
      if (!s) return;
      if (typing) { if (typing.n.contains(e.target)) return; commit(); if (tool === "text") { sel = null; redraw(); return; } }
      const p = s.page, [x, y] = at(s, e), n = e.target.closest(".pe-o"), grip = e.target.dataset?.k;
      if (tool === "text") { e.preventDefault(); if (n?.obj.t === "text") return type(s, n.obj); step(); const o = { t: "text", x, y: y - 8, size: 14, text: "", color, bold: false }; p.objs.push(o); return type(s, o); }
      if (tool === "edit") { e.preventDefault(); if (n?.obj.t === "text") return type(s, n.obj); if (!await take(s, x, y)) say("Здесь нет текста, который можно изменить. На сканах текст — часть картинки: закрасьте его и впишите новый.", true); return; }
      const draws = tool === "pen" || tool === "mark" || tool === "hide";
      if (!draws && !n) { sel = null; return redraw(); }
      e.preventDefault();
      let o, r0, moved = false;
      if (draws) {
        step();
        o = tool === "pen" ? { t: "pen", x, y, w: 1, h: 1, pts: [[0, 0]], size: 2, color, abs: [[x, y]] } : { t: "rect", x, y, w: 1, h: 1, color: tool === "mark" ? "#fff176" : "#ffffff", multiply: tool === "mark" };
        p.objs.push(o);
      } else {
        o = n.obj;
        if (sel === o && !grip && o.t === "text" && e.detail > 1) return type(s, o);
        sel = o;
        r0 = { ...o };
        redraw();
      }
      const move = (ev) => {
        const [mx, my] = at(s, ev);
        if (draws) {
          if (o.t === "pen") { o.abs.push([mx, my]); const xs = o.abs.map((z) => z[0]), ys = o.abs.map((z) => z[1]); o.x = Math.min(...xs); o.y = Math.min(...ys); o.w = Math.max(1, Math.max(...xs) - o.x); o.h = Math.max(1, Math.max(...ys) - o.y); o.pts = o.abs.map(([a, b]) => [a - o.x, b - o.y]); } else { o.x = Math.min(x, mx); o.y = Math.min(y, my); o.w = Math.abs(mx - x); o.h = Math.abs(my - y); }
        } else {
          if (!moved && Math.hypot(mx - x, my - y) < 2) return;
          if (!moved) { Object.assign(o, r0); step(); moved = true; }
          if (grip) { const k = Math.max(.1, (r0.w ? (mx - r0.x) / r0.w : 1 + (mx - x) / 80)); if (o.t === "text") o.size = Math.max(4, Math.min(300, r0.size * (1 + (mx - x + my - y) / 90))); else if (o.t === "img") { o.w = Math.max(8, r0.w * k); o.h = o.w * r0.h / r0.w; } else { o.w = Math.max(3, mx - r0.x); o.h = Math.max(3, my - r0.y); } } else { o.x = r0.x + mx - x; o.y = r0.y + my - y; }
        }
        draw(s);
      };
      const end = () => {
        removeEventListener("pointermove", move); removeEventListener("pointerup", end); removeEventListener("pointercancel", end);
        if (draws && o.t === "rect" && (o.w < 3 || o.h < 3)) { p.objs.pop(); undo.pop(); }
        delete o.abs;
        redraw();
      };
      addEventListener("pointermove", move); addEventListener("pointerup", end); addEventListener("pointercancel", end);
    });

    // ---- кнопки ----
    const input = (accept, run) => { const i = el("input"); i.type = "file"; i.accept = accept; i.onchange = () => { if (i.files[0]) run(i.files[0]); }; i.click(); };
    const here = () => { const r = list.getBoundingClientRect(), mid = r.top + r.height / 2; return [...list.querySelectorAll(".pe-page")].find((s) => s.getBoundingClientRect().bottom > mid) ?? list.querySelector(".pe-page"); };
    async function addPicture(file) {
      if (!/^image\/(png|jpeg)$/.test(file.type)) return say("Подойдут картинки PNG и JPG.", true);
      const url = await new Promise((ok) => { const r = new FileReader(); r.onload = () => ok(r.result); r.readAsDataURL(file); }), i = new Image();
      i.src = url;
      try { await i.decode(); } catch { return say("Картинка повреждена.", true); }
      const s = here(), [W, H] = size(s.page), k = Math.min(W * .4 / i.naturalWidth, H * .4 / i.naturalHeight, 1), w = i.naturalWidth * k, h = i.naturalHeight * k;
      step();
      sel = { t: "img", x: (W - w) / 2, y: (H - h) / 2, w, h, url, bytes: await file.arrayBuffer(), png: file.type === "image/png" };
      s.page.objs.push(sel);
      tool = "move";
      redraw();
    }
    async function join2(file) {
      let f;
      try { f = await load(await file.arrayBuffer()); } catch (e) { return say(e.userText, true); }
      step();
      for (let i = 0; i < files[f].view.numPages; i++) pages.push({ f, i, turn: 0, objs: [] });
      await all();
      say("Страницы добавлены в конец");
    }
    function palette() {
      const old = wrap.querySelector(".se-pal");
      if (old) return old.remove();
      const p = el("div", "se-pal"), use = (c) => { p.remove(); color = c; if (sel && sel.t !== "img") { if (!typing) step(); sel.color = c; if (typing) typing.n.style.color = c; else redraw(); } drawBar(); };
      for (const c of COLORS) { const b = el("button"); b.type = "button"; b.style.background = c; b.setAttribute("aria-label", "Цвет " + c); b.onpointerdown = (e) => e.preventDefault(); b.onclick = () => use(c); p.append(b); }
      const own = el("input"); own.type = "color"; own.setAttribute("aria-label", "Свой цвет"); own.onchange = () => use(own.value); p.append(own);
      wrap.append(p);
    }
    const back = () => { commit(); const s = undo.pop(); if (!s) return; pages = s; sel = null; all(); };
    function drawBar() {
      const set = (t) => () => { commit(); if (t === "hide" && tool !== "hide") say("Закраска прячет текст только на вид: из файла его можно достать."); tool = t; sel = null; list.dataset.tool = t; redraw(); };
      list.dataset.tool = tool;
      const ink = btn("palette", "Цвет", palette);
      ink.style.color = color === "#000000" ? "" : color;
      const out = [btn("rotate-ccw", "Отменить (Ctrl+Z)", back), el("i"),
        btn("move", "Выбрать и двигать", set("move"), tool === "move"), btn("pencil", "Изменить текст, который есть в PDF", set("edit"), tool === "edit", "Править"), btn("type", "Добавить текст", set("text"), tool === "text", "Текст"),
        btn("highlighter", "Маркер", set("mark"), tool === "mark"), btn("pen-tool", "Перо, подпись", set("pen"), tool === "pen"), btn("eraser", "Закрасить белым", set("hide"), tool === "hide"),
        btn("image", "Добавить картинку", () => input("image/png,image/jpeg", addPicture)), btn("file-plus", "Добавить страницы из другого PDF", () => input("application/pdf,.pdf", join2)), el("i"), ink];
      if (sel?.t === "text") out.push(
        btn("A+", "Крупнее", () => { commit(); if (!sel) return; step(); sel.size *= 1.15; redraw(); }), btn("A−", "Мельче", () => { commit(); if (!sel) return; step(); sel.size = Math.max(4, sel.size / 1.15); redraw(); }),
        btn("Ж", "Полужирный", () => { commit(); if (!sel) return; step(); sel.bold = !sel.bold; redraw(); }, sel.bold));
      if (sel) out.push(btn("trash-2", "Удалить (Delete)", drop));
      bar.replaceChildren(...out);
    }
    function drop() { if (typing) typing = null; if (!sel) return; step(); for (const p of pages) p.objs = p.objs.filter((o) => o !== sel); sel = null; redraw(); }
    const keys = (e) => {
      if (dead) return;
      if (typing) { if (e.key === "Escape") { commit(); redraw(); } return; }
      if (e.target.closest?.("input,textarea,dialog")) return;
      if ((e.key === "Delete" || e.key === "Backspace") && sel) { e.preventDefault(); drop(); }
      if ((e.ctrlKey || e.metaKey) && e.code === "KeyZ") { e.preventDefault(); back(); }
    };
    addEventListener("keydown", keys);
    await all(false);

    // ---- запись ----
    async function save() {
      commit();
      const { PDFDocument, rgb, degrees, BlendMode, LineCapStyle } = PDFLib;
      const out = data ? await PDFDocument.load(files[0].bytes) : await PDFDocument.create(), own = out.getPages(), extra = {};
      let fonts;
      const font = async (bold, set = "LiberationSans") => { if (!fonts) { out.registerFontkit(fontkit); fonts = {}; } return fonts[set + bold] ??= await out.embedFont(await (await fetch(`/office/${set}-${bold ? "Bold" : "Regular"}.ttf`)).arrayBuffer(), { subset: set === "LiberationSans" }); };
      /** Знаки, которых нет в основном шрифте (₼, ₽, ✓), берём из запасного. */
      async function write(pg, line, x, y, o, rotate, rot) {
        const kinds = [await font(o.bold)];
        if ([...line].some((c) => !kinds[0].embedder.font.hasGlyphForCodePoint(c.codePointAt(0)))) kinds.push(await font(o.bold, "Money"), await font(o.bold, "Signs"));
        const pick = (c) => kinds.find((f) => f.embedder.font.hasGlyphForCodePoint(c.codePointAt(0))) ?? kinds[0];
        let run = "", f = kinds[0];
        const flush = () => {
          if (!run) return;
          const w = f.widthOfTextAtSize(run, o.size), a = rot * Math.PI / 180;
          pg.drawText(run, { x, y, size: o.size, font: f, color: col(o.color), rotate });
          x += w * Math.cos(a); y += w * Math.sin(a);
          run = "";
        };
        for (const c of line) { const g = pick(c); if (g !== f) { flush(); f = g; } run += c; }
        flush();
      }
      const col = (h) => rgb(...h.slice(1).match(/../g).map((v) => parseInt(v, 16) / 255));
      const made = [];
      for (const p of pages) {
        let pg;
        if (p.f < 0) pg = null;
        else if (p.f === 0) pg = own[p.i];
        else { const src = extra[p.f] ??= await PDFDocument.load(files[p.f].bytes); [pg] = await out.copyPages(src, [p.i]); }
        made.push(pg);
      }
      while (out.getPageCount()) out.removePage(0);
      for (const [n, p] of pages.entries()) {
        const pg = made[n] ? out.addPage(made[n]) : out.addPage(size(p)), rot = made[n] ? (p.base + p.turn) % 360 : 0;
        if (p.turn) pg.setRotation(degrees(rot));
        if (!p.objs.length) continue;
        let point;
        if (made[n]) { const v = (await files[p.f].view.getPage(p.i + 1)).getViewport({ scale: 1, rotation: rot }); point = (x, y) => v.convertToPdfPoint(x, y); } else point = (x, y) => [x, size(p)[1] - y];
        const rotate = degrees(rot);
        for (const o of p.objs) {
          if (o.t === "text") {
            for (const [i, line] of o.text.split("\n").entries()) { if (!line) continue; const [x, y] = point(o.x, o.y + o.size * (BASE + i * LINE)); await write(pg, line.replace(/\t/g, "    "), x, y, o, rotate, rot); }
          } else if (o.t === "pen") {
            for (let i = 1; i < o.pts.length; i++) { const [a, b] = [o.pts[i - 1], o.pts[i]].map(([x, y]) => { const [u, w] = point(o.x + x, o.y + y); return { x: u, y: w }; }); pg.drawLine({ start: a, end: b, thickness: o.size, color: col(o.color), lineCap: LineCapStyle.Round }); }
          } else {
            const [x, y] = point(o.x, o.y + o.h), place = { x, y, width: o.w, height: o.h, rotate };
            if (o.t === "img") pg.drawImage(await (o.png ? out.embedPng(o.bytes) : out.embedJpg(o.bytes)), place);
            else pg.drawRectangle({ ...place, color: col(o.color), ...(o.multiply && { blendMode: BlendMode.Multiply }) });
          }
        }
      }
      return new Blob([await out.save()], { type: "application/pdf" });
    }
    return { save, destroy() { dead = true; removeEventListener("keydown", keys); near.disconnect(); for (const f of files) f.view.destroy(); } };
  }
  return { open };
})();
