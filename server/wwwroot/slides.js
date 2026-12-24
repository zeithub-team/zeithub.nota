// Слайды .pptx: положение, цвета, шрифты, фигуры, таблицы и картинки. Всё строится через DOM, без HTML из файла.
const slides = (() => {
  const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships", kids = (n) => n ? [...n.children] : [];
  const kid = (n, ...path) => path.reduce((x, name) => x && kids(x).find((c) => c.localName === name), n);
  const num = (n, a, d = 0) => { const v = n?.getAttribute(a); return v == null ? d : +v; };
  const clamp = (v) => Math.max(0, Math.min(255, Math.round(v)));

  async function open(buffer) {
    const { zip, xml } = await unzip(buffer), cache = new Map(), pics = new Map();
    const rels = async (path) => {
      const d = await xml(path.replace(/([^/]+)$/, "_rels/$1.rels"));
      return Object.fromEntries((d ? tags(d, "Relationship") : []).map((r) => { const to = r.getAttribute("Target"); return [r.getAttribute("Id"), { type: r.getAttribute("Type").split("/").pop(), path: to.startsWith("/") ? to.slice(1) : join(path, to) }]; }));
    };
    const part = (path) => { if (!cache.has(path)) cache.set(path, (async () => ({ path, doc: await xml(path), rels: await rels(path) }))()); return cache.get(path); };
    const image = (path) => { if (!pics.has(path)) pics.set(path, picture(zip, path)); return pics.get(path); };
    const main = await part("ppt/presentation.xml"), size = tags(main.doc, "sldSz")[0], W = num(size, "cx", 9144000), H = num(size, "cy", 6858000);
    const list = tags(main.doc, "sldId").map((s) => main.rels[s.getAttributeNS(REL, "id")]?.path).filter(Boolean);
    return { count: list.length, ratio: W + "/" + H, draw: (i) => draw(list[i]), zip, main, part, W, H, pics, drawPath: draw }; // последнее нужно редактору

    async function draw(path, edit) {
      const slide = await part(path), up = async (p, type) => { const r = Object.values(p.rels).find((x) => x.type === type); return r && part(r.path); };
      const layout = await up(slide, "slideLayout"), master = layout && await up(layout, "slideMaster"), theme = master && await up(master, "theme");
      const colors = Object.fromEntries(kids(tags(theme?.doc ?? main.doc, "clrScheme")[0]).map((c) => [c.localName, c.firstElementChild?.getAttribute("lastClr") ?? c.firstElementChild?.getAttribute("val")]));
      const map = Object.fromEntries([...(tags(master?.doc ?? main.doc, "clrMap")[0]?.attributes ?? [])].map((a) => [a.name, a.value]));
      const font = (kind) => tags(theme?.doc ?? main.doc, kind + "Font")[0] && kid(tags(theme.doc, kind + "Font")[0], "latin")?.getAttribute("typeface");

      function color(node, ph) {
        const c = node && kids(node).find((x) => /Clr$/.test(x.localName));
        if (!c) return null;
        let name = c.getAttribute("val");
        if (c.localName === "schemeClr") { if (name === "phClr") { if (!ph) return null; name = ph; } name = colors[map[name] ?? name] ?? (/^[0-9a-f]{6}$/i.test(name) ? name : "000000"); }
        if (c.localName === "sysClr") name = c.getAttribute("lastClr") ?? "000000";
        if (c.localName === "prstClr") name = { white: "FFFFFF", black: "000000", red: "FF0000", green: "008000", blue: "0000FF", yellow: "FFFF00", gray: "808080" }[name] ?? "000000";
        if (!/^[0-9a-f]{6}$/i.test(name ?? "")) return null;
        let rgb = name.match(/../g).map((x) => parseInt(x, 16)), alpha = 1;
        for (const m of kids(c)) {
          const v = num(m, "val") / 100000;
          if (m.localName === "lumMod" || m.localName === "shade") rgb = rgb.map((x) => x * v);
          if (m.localName === "lumOff") rgb = rgb.map((x) => x + 255 * v);
          if (m.localName === "tint") rgb = rgb.map((x) => x * v + 255 * (1 - v));
          if (m.localName === "alpha") alpha = v;
        }
        return `rgba(${rgb.map(clamp).join()},${alpha})`;
      }
      const hexOf = (node) => { const c = node && kids(node).find((x) => /Clr$/.test(x.localName)); const v = c?.getAttribute("val"); return c?.localName === "schemeClr" ? colors[map[v] ?? v] : v; };
      async function fill(pr, own, ph) {
        for (const f of kids(pr)) {
          if (f.localName === "noFill") return "none";
          if (f.localName === "solidFill") return color(f, ph) ?? "none";
          if (f.localName === "gradFill") {
            const stops = tags(f, "gs").map((g) => [num(g, "pos") / 1000, color(g, ph)]).filter((g) => g[1]).sort((a, b) => a[0] - b[0]);
            if (stops.length) return `linear-gradient(${num(kid(f, "lin"), "ang") / 60000 + 90}deg,${stops.map(([p, c]) => c + " " + p + "%").join()})`;
          }
          if (f.localName === "blipFill") { const src = await image(own.rels[tags(f, "blip")[0]?.getAttributeNS(REL, "embed")]?.path ?? ""); if (src) return `center/cover url("${src}")`; }
        }
        return null;
      }

      const box = el("div", "slide");
      box.style.aspectRatio = W + "/" + H;
      for (const p of [slide, layout, master]) {
        const bg = p && tags(p.doc, "bg")[0];
        if (!bg) continue;
        const v = await fill(kid(bg, "bgPr"), p) ?? color(kid(bg, "bgRef"));
        if (v && v !== "none") box.style.background = v;
        break;
      }
      const place = (x, m) => ({ x: m.x + (num(kid(x, "off"), "x") - m.ox) * m.sx, y: m.y + (num(kid(x, "off"), "y") - m.oy) * m.sy, w: num(kid(x, "ext"), "cx") * m.sx, h: num(kid(x, "ext"), "cy") * m.sy, rot: num(x, "rot") / 60000, flip: (x.getAttribute("flipH") === "1" ? "scaleX(-1) " : "") + (x.getAttribute("flipV") === "1" ? "scaleY(-1)" : "") });
      const at = (n, r) => { Object.assign(n.style, { left: r.x / W * 100 + "%", top: r.y / H * 100 + "%", width: r.w / W * 100 + "%", height: r.h / H * 100 + "%" }); if (r.rot) n.style.rotate = r.rot + "deg"; };
      const cq = (emu) => emu / W * 100 + "cqw";
      const phOf = (sp) => tags(sp, "ph")[0];
      function parents(sp) {
        const ph = phOf(sp), out = [];
        if (!ph) return out;
        const type = ph.getAttribute("type") ?? "body", idx = ph.getAttribute("idx"), same = (t) => t === type || (/title/i.test(t) && /title/i.test(type)) || (t === "body" && /obj|body|subTitle/.test(type));
        const inLayout = layout && tags(layout.doc, "sp").filter(phOf), a = inLayout?.find((s) => idx != null && phOf(s).getAttribute("idx") === idx) ?? inLayout?.find((s) => same(phOf(s).getAttribute("type") ?? "body"));
        if (a) out.push(a);
        const b = master && tags(master.doc, "sp").filter(phOf).find((s) => same(phOf(s).getAttribute("type") ?? "body"));
        if (b) out.push(b);
        return out;
      }
      function text(body, sp, ups, target, base, force) {
        const type = phOf(sp)?.getAttribute("type") ?? (phOf(sp) ? "body" : ""), styles = master && tags(master.doc, "txStyles")[0];
        const common = kid(styles, /title/i.test(type) ? "titleStyle" : type ? "bodyStyle" : "otherStyle"), bodies = [body, ...ups.map((u) => kid(u, "txBody"))], prs = bodies.map((b) => kid(b, "bodyPr")).filter(Boolean);
        const attr = (name) => prs.find((p) => p.hasAttribute(name))?.getAttribute(name), shrink = num(kid(kid(body, "bodyPr"), "normAutofit"), "fontScale", 100000) / 100000;
        const t = el("div", "tx"), counters = {};
        t.body = body;
        t.style.justifyContent = { ctr: "center", b: "flex-end" }[attr("anchor")] ?? "flex-start";
        t.style.padding = ["tIns", "rIns", "bIns", "lIns"].map((k, i) => cq(+(attr(k) ?? (i % 2 ? 91440 : 45720)))).join(" ");
        if (attr("wrap") === "none") t.style.whiteSpace = "pre";
        for (const p of kids(body).filter((x) => x.localName === "p")) {
          const own = kid(p, "pPr"), lvl = num(own, "lvl"), chain = [own, ...bodies.map((b) => kid(b, "lstStyle", `lvl${lvl + 1}pPr`)), kid(common, `lvl${lvl + 1}pPr`)].filter(Boolean);
          const pa = (a) => chain.find((c) => c.hasAttribute(a))?.getAttribute(a), pk = (...names) => { for (const c of chain) for (const k of kids(c)) if (names.includes(k.localName)) return k; };
          const line = el("p"), runs = kids(p).filter((r) => /^(r|br|fld)$/.test(r.localName));
          line.src = p;
          line.style.textAlign = { ctr: "center", r: "right", just: "justify" }[pa("algn")] ?? "left";
          const left = +(pa("marL") ?? 0), indent = +(pa("indent") ?? 0);
          if (left) line.style.paddingLeft = cq(left);
          const space = pk("spcBef"), sp1 = kid(space, "spcPts"), sp2 = kid(space, "spcPct");
          const rp = (r, a) => [kid(r, "rPr"), ...chain.map((c) => kid(c, "defRPr"))].filter(Boolean).find((c) => c.hasAttribute(a))?.getAttribute(a);
          const sizeOf = (r) => +(rp(r, "sz") ?? 1800) / 100 * shrink;
          const biggest = runs.length ? Math.max(...runs.map(sizeOf)) : num(kid(p, "endParaRPr"), "sz", 1800) / 100 * shrink;
          line.style.fontSize = cq(biggest * 12700);
          if (sp1) line.style.marginTop = cq(num(sp1, "val") * 127); else if (sp2 && t.childElementCount) line.style.marginTop = num(sp2, "val") / 100000 + "em";
          const bu = pk("buNone", "buChar", "buAutoNum");
          if (bu && bu.localName !== "buNone" && runs.length) {
            const n = counters[lvl] = (counters[lvl] ?? 0) + 1, b = el("span", "bu", bu.localName === "buChar" ? bu.getAttribute("char").replace(/[\uf000-\uf0ff]/g, "•") : n + ".");
            b.style.width = cq(Math.abs(indent) || 228600);
            b.style.marginLeft = cq(indent || -228600);
            line.append(b);
          }
          for (const r of runs) {
            if (r.localName === "br") { line.append(el("br")); continue; }
            const s = el("span", "", kid(r, "t")?.textContent ?? ""), props = [kid(r, "rPr"), ...chain.map((c) => kid(c, "defRPr"))].filter(Boolean);
            s.src = r;
            s.pt = sizeOf(r);
            s.style.fontSize = sizeOf(r) / biggest + "em";
            const c = (force ? color(kid(kid(r, "rPr"), "solidFill")) ?? base : null) ?? props.map((x) => color(kid(x, "solidFill"))).find(Boolean) ?? base;
            if (c) s.style.color = c;
            if (rp(r, "b") === "1") s.style.fontWeight = 700;
            if (rp(r, "i") === "1") s.style.fontStyle = "italic";
            if ((rp(r, "u") ?? "none") !== "none") s.style.textDecoration = "underline";
            let f = props.map((x) => kid(x, "latin")?.getAttribute("typeface")).find(Boolean) ?? "+mn-lt";
            f = f === "+mj-lt" ? font("major") : f === "+mn-lt" ? font("minor") : f;
            if (f) s.style.fontFamily = `"${f.replace(/["\\]/g, "")}", Carlito, system-ui, sans-serif`;
            line.append(s);
          }
          if (!runs.length) line.append(el("br"));
          t.append(line);
        }
        target.append(t);
      }
      async function shapes(tree, own, m, decor) {
        for (const s of kids(tree)) {
          if (s.localName === "grpSp") {
            const x = kid(s, "grpSpPr", "xfrm");
            if (!x) { await shapes(s, own, m, decor); continue; }
            const r = place(x, m), co = kid(x, "chOff"), ce = kid(x, "chExt");
            await shapes(s, own, { x: r.x, y: r.y, ox: num(co, "x"), oy: num(co, "y"), sx: r.w / (num(ce, "cx") || 1), sy: r.h / (num(ce, "cy") || 1) }, decor);
          }
          if (s.localName === "AlternateContent") await shapes(kid(s, "Fallback") ?? kid(s, "Choice"), own, m, decor);
          if (!/^(sp|pic|cxnSp|graphicFrame)$/.test(s.localName) || (decor && phOf(s))) continue;
          const ups = own === slide ? parents(s) : [], pr = kid(s, "spPr"), x = kid(s, "xfrm") ?? [s, ...ups].map((n) => kid(n, "spPr", "xfrm")).find(Boolean);
          if (!x) continue;
          const r = place(x, m), n = el("div", "shape");
          at(n, r);
          if (own === slide) { n.node = s; n.rect = r; n.free = m === root; n.box = x; }
          if (s.localName === "graphicFrame") {
            const table = tags(s, "tbl")[0];
            if (!table) { n.classList.add("stub"); n.textContent = tags(s, "chart").length ? "Диаграмма" : "Объект"; box.append(n); continue; }
            const grid = tags(table, "gridCol").map((c) => num(c, "w")), sum = grid.reduce((a, b) => a + b, 0) || 1, t = el("table"), cg = el("colgroup");
            for (const g of grid) { const c = el("col"); c.style.width = g / sum * 100 + "%"; cg.append(c); }
            t.append(cg);
            for (const [i, row] of kids(table).filter((c) => c.localName === "tr").entries()) {
              const tr = el("tr");
              tr.style.height = cq(num(row, "h"));
              for (const c of kids(row).filter((q) => q.localName === "tc")) {
                if (c.getAttribute("hMerge") === "1" || c.getAttribute("vMerge") === "1") continue;
                const td = el("td"), head = i === 0 && kid(table, "tblPr")?.getAttribute("firstRow") === "1", bg = await fill(kid(c, "tcPr"), own);
                td.colSpan = num(c, "gridSpan", 1);
                td.rowSpan = num(c, "rowSpan", 1);
                td.style.background = bg && bg !== "none" ? bg : head ? "#" + (colors.accent1 ?? "444") : i % 2 ? `color-mix(in srgb, #${colors.accent1 ?? "888888"} 14%, #fff)` : "transparent";
                text(kid(c, "txBody"), s, [], td, head && !bg ? "#fff" : null, head && !bg);
                tr.append(td);
              }
              t.append(tr);
            }
            n.append(t);
            box.append(n);
            continue;
          }
          if (s.localName === "pic") {
            const src = await image(own.rels[tags(s, "blip")[0]?.getAttributeNS(REL, "embed")]?.path ?? ""), cut = tags(s, "srcRect")[0];
            if (!src) continue;
            const i = el("img"), [l, t, rr, b] = ["l", "t", "r", "b"].map((k) => num(cut, k) / 100000), w = 1 - l - rr, h = 1 - t - b;
            i.src = src;
            i.alt = tags(s, "cNvPr")[0]?.getAttribute("descr") ?? "";
            Object.assign(i.style, { width: 100 / w + "%", height: 100 / h + "%", left: -l / w * 100 + "%", top: -t / h * 100 + "%" });
            n.append(i);
          }
          const st = kid(s, "style"), geom = kid(pr, "prstGeom")?.getAttribute("prst") ?? "rect";
          let bg = await fill(pr, own);
          for (const u of ups) bg ??= await fill(kid(u, "spPr"), own);
          if (bg == null && num(kid(st, "fillRef"), "idx") > 0) bg = color(kid(st, "fillRef"));
          const ln = kid(pr, "ln"), lc = kid(ln, "noFill") ? null : color(kid(ln, "solidFill"), hexOf(kid(st, "lnRef"))) ?? (num(kid(st, "lnRef"), "idx") > 0 ? color(kid(st, "lnRef")) : null), lw = num(ln, "w", 9525);
          if (s.localName === "cxnSp" || geom === "line") {
            const v = document.createElementNS("http://www.w3.org/2000/svg", "svg"), q = document.createElementNS("http://www.w3.org/2000/svg", "line");
            for (const [k, z] of Object.entries({ x1: "0", y1: r.flip.includes("Y") !== r.flip.includes("X") ? "100%" : "0", x2: "100%", y2: r.flip.includes("Y") !== r.flip.includes("X") ? "0" : "100%" })) q.setAttribute(k, z);
            q.style.stroke = lc ?? "#666";
            q.style.strokeWidth = cq(lw);
            v.append(q);
            n.append(v);
            box.append(n);
            continue;
          }
          const face = el("div", "face");
          if (bg && bg !== "none") face.style.background = bg;
          if (lc) face.style.border = `max(1px, ${cq(lw)}) solid ${lc}`;
          const adj = +(tags(pr ?? s, "gd")[0]?.getAttribute("fmla")?.split(" ")[1] ?? 16667) / 100000;
          if (geom === "ellipse") face.style.borderRadius = "50%";
          if (/^round/.test(geom)) face.style.borderRadius = cq(Math.min(r.w, r.h) * Math.min(.5, adj));
          const poly = { triangle: "50% 0,100% 100%,0 100%", rtTriangle: "0 0,100% 100%,0 100%", diamond: "50% 0,100% 50%,50% 100%,0 50%", rightArrow: "0 25%,65% 25%,65% 0,100% 50%,65% 100%,65% 75%,0 75%", leftArrow: "100% 25%,35% 25%,35% 0,0 50%,35% 100%,35% 75%,100% 75%", chevron: "0 0,75% 0,100% 50%,75% 100%,0 100%,25% 50%", homePlate: "0 0,80% 0,100% 50%,80% 100%,0 100%", hexagon: "25% 0,75% 0,100% 50%,75% 100%,25% 100%,0 50%", parallelogram: "25% 0,100% 0,75% 100%,0 100%" }[geom];
          if (poly) face.style.clipPath = `polygon(${poly})`;
          if (r.flip) face.style.transform = r.flip;
          n.prepend(face);
          const body = kid(s, "txBody");
          if (body && (body.textContent.trim() || edit)) text(body, s, ups, n, color(kid(st, "fontRef")));
          box.append(n);
        }
      }
      const root = { x: 0, y: 0, ox: 0, oy: 0, sx: 1, sy: 1 }, tree = (p) => tags(p.doc, "spTree")[0];
      if (slide.doc.documentElement.getAttribute("showMasterSp") !== "0") {
        if (master && layout.doc.documentElement.getAttribute("showMasterSp") !== "0") await shapes(tree(master), master, root, true);
        if (layout) await shapes(tree(layout), layout, root, true);
      }
      await shapes(tree(slide), slide, root, false);
      return box;
    }
  }
  return { open };
})();
