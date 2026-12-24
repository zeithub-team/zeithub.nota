// Правка презентаций. Меняем сам XML слайда: всё, чего редактор не знает (анимация, переходы, диаграммы), остаётся в файле.
const slidesEdit = (() => {
  const A = "http://schemas.openxmlformats.org/drawingml/2006/main", P = "http://schemas.openxmlformats.org/presentationml/2006/main", R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships", PR = "http://schemas.openxmlformats.org/package/2006/relationships", CT = "http://schemas.openxmlformats.org/package/2006/content-types";
  const kids = (n) => [...n?.children ?? []], kid = (n, name) => kids(n).find((c) => c.localName === name);
  const parse = (s) => new DOMParser().parseFromString(s, "application/xml"), print = (d) => { const s = new XMLSerializer().serializeToString(d); return s.startsWith("<?xml") ? s : '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' + s; };
  const make = (doc, ns, name, attrs = {}) => { const e = doc.createElementNS(ns, name); for (const k in attrs) e.setAttribute(k, attrs[k]); return e; };
  const COLORS = ["000000", "FFFFFF", "7F7F7F", "C00000", "FF6B00", "FFC000", "00A65A", "0070C0", "002060", "7030A0"];

  async function open(stage, data, changed, say) {
    await lib("../slides.js");
    const d = await slides.open(data), { zip, main } = d;
    const relsPath = (p) => p.replace(/([^/]+)$/, "_rels/$1.rels"), docs = new Map([["ppt/presentation.xml", main.doc]]);
    const doc = async (p, empty) => { if (!docs.has(p)) docs.set(p, parse(await zip.file(p)?.async("string") ?? empty)); return docs.get(p); };
    const presRels = await doc("ppt/_rels/presentation.xml.rels"), types = await doc("[Content_Types].xml");
    const relOf = (id) => tags(presRels, "Relationship").find((r) => r.getAttribute("Id") === id);
    const idList = () => tags(main.doc, "sldIdLst")[0];
    const slideOf = (s) => { const to = relOf(s.getAttributeNS(R, "id")).getAttribute("Target"); return to.startsWith("/") ? to.slice(1) : join("ppt/presentation.xml", to); };
    const list = () => kids(idList()).map((s) => ({ el: s, path: slideOf(s) }));
    const touched = new Set(), undo = [], redo = [];
    let now = 0, sel = null, typing = null, busy = Promise.resolve(), dead = false;

    // ---- разметка ----
    const strip = el("div", "se-strip"), work = el("div", "se-work"), bar = el("div", "se-bar"), frame = el("div", "se-sel"), wrap = el("div", "se");
    frame.hidden = true;
    for (const k of ["nw", "ne", "sw", "se"]) { const h = el("i"); h.dataset.k = k; frame.append(h); }
    wrap.append(bar, strip, work);
    stage.replaceChildren(wrap);
    const btn = (ic, label, run, text) => { const b = el("button", text ? "wide" : ""); b.type = "button"; b.append(ic.length < 3 ? el("b", "", ic) : icon(ic, 19)); if (text) b.append(el("span", "", text)); b.title = label; b.setAttribute("aria-label", label); b.onpointerdown = (e) => e.preventDefault(); b.onclick = run; return b; };

    // ---- отмена: снимок слайда и порядка ----
    const snap = async () => { const p = list()[now].path; return { now, path: p, xml: print((await d.part(p)).doc), order: print(main.doc), rels: print(presRels), ct: print(types), files: [...new Set(list().map((x) => x.path))] }; };
    async function step() { undo.push(await snap()); if (undo.length > 60) undo.shift(); redo.length = 0; changed(); }
    const swap = (to, xml) => { const n = parse(xml).documentElement; to.replaceChild(to.importNode(n, true), to.documentElement); };
    async function travel(from, to) {
      commit();
      await busy;
      const s = from.pop();
      if (!s) return;
      const cur = await snap();
      cur.path = s.path;
      cur.xml = print((await d.part(s.path)).doc);
      to.push(cur);
      swap(main.doc, s.order); swap(presRels, s.rels); swap(types, s.ct); swap((await d.part(s.path)).doc, s.xml);
      touched.add(s.path);
      now = Math.min(s.now, list().length - 1);
      sel = null;
      changed();
      await all();
    }

    // ---- показ ----
    const tree = async () => tags((await d.part(list()[now].path)).doc, "spTree")[0];
    async function paint() {
      const box = await d.drawPath(list()[now].path, true);
      if (dead) return;
      for (const n of box.querySelectorAll(".shape")) {
        const ph = n.node && tags(n.node, "ph")[0], tx = n.querySelector(":scope>.tx");
        if (ph && tx && !tx.textContent) { tx.dataset.hint = ph ? /^(ctrT|t)itle$/i.test(ph.getAttribute("type") ?? "") ? "Заголовок" : ph.getAttribute("type") === "subTitle" ? "Подзаголовок" : "Текст" : "Текст"; n.classList.add("hollow"); }
      }
      box.append(frame);
      work.replaceChildren(box);
      const same = sel && [...box.querySelectorAll(".shape")].find((n) => n.node === sel);
      sel = same ? sel : null;
      mark(same);
      const r = box.getBoundingClientRect(), th = strip.children[now];
      if (r.width && th) thumb(th, list()[now].path);
    }
    async function thumb(cell, path) { const s = await d.drawPath(path); cell.querySelector(".slide")?.remove(); s.inert = true; cell.append(s); }
    async function all() {
      const l = list();
      strip.replaceChildren(...l.map((s, i) => {
        const c = el("button", "se-thumb" + (i === now ? " on" : ""));
        c.type = "button";
        c.append(el("small", "", String(i + 1)));
        c.style.aspectRatio = d.ratio;
        c.setAttribute("aria-label", `Слайд ${i + 1}`);
        c.onclick = () => { commit(); now = i; sel = null; for (const [n, x] of [...strip.children].entries()) x.classList.toggle("on", n === i); paint(); };
        see.observe(c);
        c.path = s.path;
        return c;
      }));
      await paint();
      strip.children[now]?.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
    const see = new IntersectionObserver((es) => { for (const { target: c, isIntersecting } of es) if (isIntersecting) { see.unobserve(c); thumb(c, c.path); } }, { root: strip, rootMargin: "300px" });
    const nodeEl = () => [...work.querySelectorAll(".shape")].find((n) => n.node === sel);
    function mark(n) {
      frame.hidden = !n;
      if (n) for (const k of ["left", "top", "width", "height"]) frame.style[k] = n.style[k];
      frame.classList.toggle("fixed", !!n && !n.free);
      drawBar(n);
    }

    // ---- положение ----
    /** Своё положение фигуры; у заготовок из макета его может не быть, тогда создаём. */
    function xfrm(n) {
      const g = n.localName === "graphicFrame", host = g ? n : kid(n, "spPr"), D = n.ownerDocument;
      let x = kid(host, "xfrm");
      if (!x) {
        x = make(D, g ? P : A, g ? "p:xfrm" : "a:xfrm");
        x.append(make(D, A, "a:off", { x: 0, y: 0 }), make(D, A, "a:ext", { cx: 0, cy: 0 }));
        host.prepend(x);
      }
      return x;
    }
    function put(n, r) {
      const x = xfrm(n), off = kid(x, "off"), ext = kid(x, "ext"), v = (z) => String(Math.round(z));
      off.setAttribute("x", v(r.x)); off.setAttribute("y", v(r.y)); ext.setAttribute("cx", v(Math.max(1, r.w))); ext.setAttribute("cy", v(Math.max(1, r.h)));
    }
    let tap = 0;
    work.addEventListener("pointerdown", (e) => {
      if (typing?.contains(e.target)) return;
      const hold = e.target.dataset?.k, n = hold ? nodeEl() : e.target.closest(".shape");
      if (typing) commit();
      if (!n?.node) { sel = null; mark(null); return; }
      const again = sel === n.node && Date.now() - tap < 450, was = sel === n.node;
      tap = Date.now();
      sel = n.node;
      mark(n);
      if (again && !hold && n.querySelector(":scope>.tx")) { e.preventDefault(); return type(n); }
      if (!n.free || (!was && e.pointerType === "touch")) return;
      e.preventDefault();
      const box = n.parentElement.getBoundingClientRect(), k = d.W / box.width, r0 = { ...n.rect }, x0 = e.clientX, y0 = e.clientY;
      let r = null;
      frame.setPointerCapture?.(e.pointerId);
      const move = (ev) => {
        const dx = (ev.clientX - x0) * k, dy = (ev.clientY - y0) * k;
        if (!r && Math.hypot(ev.clientX - x0, ev.clientY - y0) < 4) return;
        r = { ...r0 };
        if (!hold) { r.x += dx; r.y += dy; if (Math.abs(r.x + r.w / 2 - d.W / 2) < d.W / 120) r.x = (d.W - r.w) / 2; } else {
          const min = d.W / 60;
          if (hold.includes("e")) r.w = Math.max(min, r0.w + dx); else { r.w = Math.max(min, r0.w - dx); r.x = r0.x + r0.w - r.w; }
          if (hold.includes("s")) r.h = Math.max(min, r0.h + dy); else { r.h = Math.max(min, r0.h - dy); r.y = r0.y + r0.h - r.h; }
          if (sel.localName === "pic") { const h = r.w * r0.h / r0.w; if (hold.includes("n")) r.y = r0.y + r0.h - h; r.h = h; }
        }
        for (const t of [n, frame]) Object.assign(t.style, { left: r.x / d.W * 100 + "%", top: r.y / d.H * 100 + "%", width: r.w / d.W * 100 + "%", height: r.h / d.H * 100 + "%" });
      };
      const end = async () => { removeEventListener("pointermove", move); removeEventListener("pointerup", end); removeEventListener("pointercancel", end); if (r) { tap = 0; await step(); touch(); put(sel, r); await paint(); } };
      addEventListener("pointermove", move); addEventListener("pointerup", end); addEventListener("pointercancel", end);
    });
    const touch = () => touched.add(list()[now].path);

    // ---- текст ----
    function type(n) {
      const t = n.querySelector(":scope>.tx");
      typing = t;
      t.was = t.innerHTML;
      // после разбиения строк браузер копирует атрибуты, но не свойства: помечаем номерами
      t.ps = [...t.querySelectorAll("p")];
      t.rs = [...t.querySelectorAll("span:not(.bu)")];
      t.ps.forEach((p, i) => { p.dataset.p = i; });
      t.rs.forEach((s, i) => { s.dataset.r = i; });
      for (const b of t.querySelectorAll(".bu")) b.contentEditable = "false";
      t.contentEditable = "true";
      delete t.dataset.hint;
      n.classList.remove("hollow");
      frame.classList.add("typing");
      t.focus();
      const r = document.createRange(); r.selectNodeContents(t); const s = getSelection(); s.removeAllRanges(); s.addRange(r);
      if (t.textContent) s.collapseToEnd();
      t.onpaste = (e) => { e.preventDefault(); document.execCommand("insertText", false, e.clipboardData.getData("text/plain")); };
      t.oninput = changed;
      drawBar(n);
    }
    function commit() {
      const t = typing;
      if (!t) return;
      typing = null;
      frame.classList.remove("typing");
      t.contentEditable = "false";
      if (t.innerHTML === t.was || !t.body) return;
      const body = t.body, D = body.ownerDocument, olds = t.ps.map((p) => p.src), path = list()[now].path;
      const lines = [...t.childNodes].filter((n) => n.nodeType === 1 ? n.textContent || n.localName === "p" || n.localName === "div" : n.textContent.trim());
      const fresh = lines.map((line, i) => {
        const from = olds[line.dataset?.p] ?? olds[Math.min(i, olds.length - 1)], p = make(D, A, "a:p"), pp = kid(from, "pPr"), firstRun = kids(from).find((r) => r.localName === "r"), end = kid(from, "endParaRPr");
        if (pp) p.append(pp.cloneNode(true));
        const style = (src) => { const rp = kid(src, "rPr") ?? kid(firstRun, "rPr"); if (rp) return rp.cloneNode(true); const n = make(D, A, "a:rPr", { lang: "ru-RU" }); if (end) { for (const a of end.attributes) if (a.name !== "dirty") n.setAttribute(a.name, a.value); for (const c of kids(end)) n.append(c.cloneNode(true)); } return n; };
        const walk = (n, src) => {
          for (const c of n.nodeType === 3 ? [n] : n.childNodes) {
            if (c.nodeType === 3) {
              const v = c.data.replace(/[\u200b\n\r]/g, "");
              if (!v) continue;
              const r = make(D, A, "a:r"), tt = make(D, A, "a:t");
              tt.textContent = v;
              r.append(style(src), tt);
              p.append(r);
            } else if (c.classList?.contains("bu")) continue;
            else if (c.localName === "br") { if (c !== line.lastChild && c.nextSibling) p.append(make(D, A, "a:br")); } else walk(c, t.rs[c.dataset?.r]?.src ?? src);
          }
        };
        walk(line, null);
        if (!kids(p).some((r) => r.localName === "r")) { const e = end?.cloneNode(true) ?? make(D, A, "a:endParaRPr", { lang: "ru-RU" }); p.append(e); }
        return p;
      });
      busy = (async () => {
        // снимок до правки: XML ещё прежний
        await step();
        for (const p of kids(body).filter((x) => x.localName === "p")) p.remove();
        body.append(...(fresh.length ? fresh : [make(D, A, "a:p")]));
        touched.add(path);
        await paint();
      })();
    }

    // ---- вид текста выбранной фигуры ----
    async function style(change) {
      commit();
      await busy;
      const n = nodeEl(), t = n?.querySelectorAll(".tx");
      if (!t?.length) return;
      await step();
      for (const x of t) for (const s of x.querySelectorAll("span:not(.bu)")) {
        let rp = kid(s.src, "rPr");
        if (!rp) { rp = make(s.src.ownerDocument, A, "a:rPr"); s.src.prepend(rp); }
        change(rp, s);
      }
      if (![...t].some((x) => x.querySelector("span:not(.bu)"))) for (const x of t) for (const p of kids(x.body).filter((q) => q.localName === "p")) {
        let e = kid(p, "endParaRPr");
        if (!e) { e = make(p.ownerDocument, A, "a:endParaRPr"); p.append(e); }
        change(e, { pt: +(e.getAttribute("sz") ?? 1800) / 100 });
      }
      touch();
      await paint();
    }
    const lit = (n, css, val) => { const s = [...n?.querySelectorAll(".tx span:not(.bu)") ?? []]; return s.length > 0 && s.every((x) => x.style[css] === val); };
    const setFill = (rp, hex) => { kid(rp, "solidFill")?.remove(); kid(rp, "gradFill")?.remove(); const f = make(rp.ownerDocument, A, "a:solidFill"); f.append(make(rp.ownerDocument, A, "a:srgbClr", { val: hex })); const ln = kid(rp, "ln"); ln ? ln.after(f) : rp.prepend(f); };
    async function align(v) {
      commit();
      await busy;
      const n = nodeEl();
      if (!n) return;
      await step();
      for (const x of n.querySelectorAll(".tx")) for (const p of kids(x.body).filter((q) => q.localName === "p")) { let pp = kid(p, "pPr"); if (!pp) { pp = make(p.ownerDocument, A, "a:pPr"); p.prepend(pp); } pp.setAttribute("algn", v); }
      touch();
      await paint();
    }
    async function shapeFill(hex) {
      commit();
      await busy;
      if (!sel || !kid(sel, "spPr")) return;
      await step();
      const pr = kid(sel, "spPr");
      for (const c of kids(pr)) if (/Fill$/.test(c.localName)) c.remove();
      const f = hex ? make(pr.ownerDocument, A, "a:solidFill") : make(pr.ownerDocument, A, "a:noFill");
      if (hex) f.append(make(pr.ownerDocument, A, "a:srgbClr", { val: hex }));
      const after = kids(pr).filter((c) => /^(xfrm|prstGeom|custGeom)$/.test(c.localName)).pop();
      after ? after.after(f) : pr.prepend(f);
      touch();
      await paint();
    }

    // ---- фигуры ----
    async function nextId() { return Math.max(1, ...tags((await d.part(list()[now].path)).doc, "cNvPr").map((c) => +c.getAttribute("id") || 0)) + 1; }
    async function insert(xml) {
      commit();
      await busy;
      await step();
      const t = await tree(), n = t.ownerDocument.importNode(parse(`<x xmlns:a="${A}" xmlns:p="${P}" xmlns:r="${R}">${xml}</x>`).documentElement.firstElementChild, true), ext = kid(t, "extLst");
      ext ? ext.before(n) : t.append(n);
      sel = n;
      touch();
      await paint();
      return n;
    }
    async function addText() {
      const id = await nextId(), w = Math.round(d.W * .5), h = Math.round(d.H * .12);
      await insert(`<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="Текст ${id}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="${Math.round((d.W - w) / 2)}" y="${Math.round((d.H - h) / 2)}"/><a:ext cx="${w}" cy="${h}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr><p:txBody><a:bodyPr wrap="square"><a:spAutoFit/></a:bodyPr><a:lstStyle/><a:p><a:r><a:rPr lang="ru-RU" sz="2400"/><a:t>Текст</a:t></a:r></a:p></p:txBody></p:sp>`);
      const n = nodeEl();
      if (n) { type(n); const s = getSelection(); s.selectAllChildren(typing); }
    }
    async function addShape(prst) {
      const id = await nextId(), w = Math.round(d.W * .22), h = Math.round(prst === "ellipse" ? w : w * .6);
      await insert(`<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="Фигура ${id}"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="${Math.round((d.W - w) / 2)}" y="${Math.round((d.H - h) / 2)}"/><a:ext cx="${w}" cy="${h}"/></a:xfrm><a:prstGeom prst="${prst}"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="0070C0"/></a:solidFill></p:spPr><p:txBody><a:bodyPr anchor="ctr"/><a:lstStyle/><a:p><a:pPr algn="ctr"/><a:endParaRPr lang="ru-RU" sz="1800"><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill></a:endParaRPr></a:p></p:txBody></p:sp>`);
    }
    async function addPicture(file) {
      const ext = { "image/png": "png", "image/jpeg": "jpeg", "image/gif": "gif" }[file.type];
      if (!ext) return say("Подойдут картинки PNG, JPG и GIF.", true);
      const url = URL.createObjectURL(file), img = new Image();
      img.src = url;
      try { await img.decode(); } catch { return say("Картинка повреждена.", true); } finally { URL.revokeObjectURL(url); }
      commit();
      await busy;
      let n = 1;
      while (zip.file(`ppt/media/nota${n}.${ext}`)) n++;
      const media = `ppt/media/nota${n}.${ext}`, path = list()[now].path;
      zip.file(media, await file.arrayBuffer());
      const root = types.documentElement;
      if (!tags(types, "Default").some((x) => x.getAttribute("Extension").toLowerCase() === ext)) root.prepend(make(types, CT, "Default", { Extension: ext, ContentType: file.type }));
      const rd = await relDoc(path), rid = freeId(rd);
      rd.documentElement.append(make(rd, PR, "Relationship", { Id: rid, Type: R + "/image", Target: "../media/" + media.split("/").pop() }));
      (await d.part(path)).rels[rid] = { type: "image", path: media };
      const k = Math.min(d.W * .5 / img.naturalWidth, d.H * .6 / img.naturalHeight), w = Math.round(img.naturalWidth * k), h = Math.round(img.naturalHeight * k), id = await nextId();
      await insert(`<p:pic><p:nvPicPr><p:cNvPr id="${id}" name="Рисунок ${id}"/><p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="${rid}"/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr><a:xfrm><a:off x="${Math.round((d.W - w) / 2)}" y="${Math.round((d.H - h) / 2)}"/><a:ext cx="${w}" cy="${h}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>`);
    }
    async function drop() { if (!sel) return; commit(); await busy; await step(); sel.remove(); sel = null; touch(); await paint(); }

    // ---- слайды ----
    const relDoc = async (p) => { const rd = await doc(relsPath(p), `<Relationships xmlns="${PR}"/>`); touched.add(p); return rd; };
    const freeId = (rd) => { let n = 1; const ids = new Set(tags(rd, "Relationship").map((r) => r.getAttribute("Id"))); while (ids.has("rId" + n)) n++; return "rId" + n; };
    async function add(xml, rels) {
      let n = 1;
      while (zip.file(`ppt/slides/slide${n}.xml`) || docs.has(`ppt/slides/slide${n}.xml`)) n++;
      const path = `ppt/slides/slide${n}.xml`;
      zip.file(path, xml);
      zip.file(relsPath(path), rels);
      docs.set(path, null); // занято; сам XML живёт в d.part
      types.documentElement.append(make(types, CT, "Override", { PartName: "/" + path, ContentType: "application/vnd.openxmlformats-officedocument.presentationml.slide+xml" }));
      const rid = freeId(presRels);
      presRels.documentElement.append(make(presRels, PR, "Relationship", { Id: rid, Type: R + "/slide", Target: "slides/slide" + n + ".xml" }));
      main.rels[rid] = { type: "slide", path };
      const s = make(main.doc, P, "p:sldId", { id: Math.max(255, ...kids(idList()).map((x) => +x.getAttribute("id"))) + 1 });
      s.setAttributeNS(R, "r:id", rid);
      kids(idList())[now].after(s);
      now++;
      sel = null;
      await all();
    }
    async function newSlide() {
      commit();
      await busy;
      await step();
      const cur = await d.part(list()[now].path), first = now === 0;
      let lay = Object.values(cur.rels).find((r) => r.type === "slideLayout")?.path;
      const master = Object.values((await d.part(lay)).rels).find((r) => r.type === "slideMaster")?.path;
      // после титульного слайда логичнее обычный: заголовок и текст
      if (first && master) for (const r of Object.values((await d.part(master)).rels)) if (r.type === "slideLayout" && (await d.part(r.path)).doc.documentElement.getAttribute("type") === "obj") { lay = r.path; break; }
      const src = (await d.part(lay)).doc, D = parse(`<p:sld xmlns:a="${A}" xmlns:r="${R}" xmlns:p="${P}"><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/></p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`), t = tags(D, "spTree")[0];
      let id = 2;
      for (const s of tags(src, "sp")) {
        const ph = tags(s, "ph")[0];
        if (!ph || /^(dt|ftr|sldNum)$/.test(ph.getAttribute("type") ?? "")) continue;
        const at = [...ph.attributes].map((a) => `${a.name}="${a.value}"`).join(" ");
        t.append(D.importNode(parse(`<x xmlns:a="${A}" xmlns:p="${P}"><p:sp><p:nvSpPr><p:cNvPr id="${id}" name="Место ${id++}"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph ${at}/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:endParaRPr lang="ru-RU"/></a:p></p:txBody></p:sp></x>`).documentElement.firstElementChild, true));
      }
      await add(print(D), `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="${PR}"><Relationship Id="rId1" Type="${R}/slideLayout" Target="../slideLayouts/${lay.split("/").pop()}"/></Relationships>`);
    }
    async function copySlide() {
      commit();
      await busy;
      await step();
      const p = list()[now].path, rd = parse(print(await relDoc(p)));
      for (const r of tags(rd, "Relationship")) if (/\/(notesSlide|comments)$/.test(r.getAttribute("Type"))) r.remove();
      await add(print((await d.part(p)).doc), print(rd));
    }
    async function dropSlide() {
      const l = list();
      if (l.length < 2) return say("Последний слайд удалить нельзя.", true);
      commit();
      await busy;
      await step();
      // сам файл слайда уберём при сохранении: до этого удаление можно отменить
      relOf(l[now].el.getAttributeNS(R, "id")).remove();
      l[now].el.remove();
      now = Math.min(now, l.length - 2);
      sel = null;
      await all();
    }
    async function moveSlide(to) {
      const l = list(), n = now + to;
      if (n < 0 || n >= l.length) return;
      commit();
      await busy;
      await step();
      to > 0 ? l[n].el.after(l[now].el) : l[n].el.before(l[now].el);
      now = n;
      await all();
    }

    // ---- кнопки ----
    const pick = el("input");
    pick.type = "file";
    pick.accept = "image/png,image/jpeg,image/gif";
    pick.onchange = () => { if (pick.files[0]) addPicture(pick.files[0]); pick.value = ""; };
    function palette(run, none) {
      const p = el("div", "se-pal");
      for (const c of [...(none ? [null] : []), ...COLORS]) { const b = el("button", c ? "" : "none"); b.type = "button"; if (c) b.style.background = "#" + c; b.setAttribute("aria-label", c ? "Цвет " + c : "Без заливки"); b.onpointerdown = (e) => e.preventDefault(); b.onclick = () => { p.remove(); run(c); }; p.append(b); }
      const custom = el("input");
      custom.type = "color";
      custom.setAttribute("aria-label", "Свой цвет");
      custom.onchange = () => { p.remove(); run(custom.value.slice(1).toUpperCase()); };
      p.append(custom);
      wrap.querySelector(".se-pal")?.remove();
      wrap.append(p);
    }
    function drawBar(n) {
      wrap.querySelector(".se-pal")?.remove();
      const text = n?.querySelector(".tx"), out = [btn("rotate-ccw", "Отменить (Ctrl+Z)", () => travel(undo, redo)), el("i")];
      if (n) {
        if (text) out.push(
          btn("pencil", "Изменить текст", () => type(n)),
          btn("A+", "Крупнее", () => style((rp, s) => rp.setAttribute("sz", Math.round(Math.min(400, s.pt * 1.15 + .5)) * 100))),
          btn("A−", "Мельче", () => style((rp, s) => rp.setAttribute("sz", Math.round(Math.max(6, s.pt / 1.15)) * 100))),
          btn("Ж", "Полужирный", () => { const on = lit(n, "fontWeight", "700"); style((rp) => rp.setAttribute("b", on ? 0 : 1)); }),
          btn("К", "Курсив", () => { const on = lit(n, "fontStyle", "italic"); style((rp) => rp.setAttribute("i", on ? 0 : 1)); }),
          btn("Ч", "Подчёркнутый", () => { const on = [...n.querySelectorAll(".tx span:not(.bu)")].every((x) => x.style.textDecoration.includes("underline")); style((rp) => rp.setAttribute("u", on ? "none" : "sng")); }),
          btn("palette", "Цвет текста", () => palette((c) => style((rp) => setFill(rp, c)))),
          btn("align-left", "По левому краю", () => align("l")), btn("align-center", "По центру", () => align("ctr")), btn("align-right", "По правому краю", () => align("r")));
        if (sel.localName === "sp") out.push(btn("paint-bucket", "Заливка", () => palette(shapeFill, true)));
        if (n.free) out.push(btn("trash-2", "Удалить (Delete)", drop));
      } else out.push(
        btn("plus", "Новый слайд", newSlide, "Слайд"), btn("type", "Добавить текст", addText, "Текст"), btn("image", "Добавить картинку", () => pick.click(), "Картинка"),
        btn("square", "Прямоугольник", () => addShape("rect")), btn("circle", "Круг", () => addShape("ellipse")), btn("move-right", "Стрелка", () => addShape("rightArrow")), el("i"),
        btn("copy", "Копия слайда", copySlide), btn("arrow-up", "Слайд раньше", () => moveSlide(-1)), btn("arrow-down", "Слайд позже", () => moveSlide(1)), btn("trash-2", "Удалить слайд", dropSlide));
      bar.replaceChildren(...out);
    }
    const keys = (e) => {
      if (dead || typing || e.target.closest?.("input,textarea,dialog")) return e.key === "Escape" && typing ? commit() : undefined;
      if (e.key === "Delete" || e.key === "Backspace") { if (sel) { e.preventDefault(); drop(); } }
      if ((e.ctrlKey || e.metaKey) && e.code === "KeyZ") { e.preventDefault(); e.shiftKey ? travel(redo, undo) : travel(undo, redo); }
      if ((e.ctrlKey || e.metaKey) && e.code === "KeyY") { e.preventDefault(); travel(redo, undo); }
    };
    addEventListener("keydown", keys);
    await all();
    drawBar(null);
    if (list().length === 1) { const n = [...work.querySelectorAll(".shape.hollow")][0]; if (n) { sel = n.node; mark(n); } }

    return {
      async save() {
        commit();
        await busy;
        const live = new Set(list().map((s) => s.path));
        for (const p of touched) if (live.has(p)) { zip.file(p, print((await d.part(p)).doc)); if (docs.get(relsPath(p))) zip.file(relsPath(p), print(docs.get(relsPath(p)))); }
        // убираем слайды, на которые больше никто не ссылается
        const ct = parse(print(types));
        for (const f of zip.file(/^ppt\/slides\/slide\d+\.xml$/)) if (!live.has(f.name)) { zip.remove(f.name); zip.remove(relsPath(f.name)); for (const o of tags(ct, "Override")) if (o.getAttribute("PartName") === "/" + f.name) o.remove(); }
        zip.file("ppt/presentation.xml", print(main.doc));
        zip.file("ppt/_rels/presentation.xml.rels", print(presRels));
        zip.file("[Content_Types].xml", print(ct));
        return zip.generateAsync({ type: "blob", compression: "DEFLATE" });
      },
      destroy() { dead = true; removeEventListener("keydown", keys); see.disconnect(); },
    };
  }
  return { open };
})();
