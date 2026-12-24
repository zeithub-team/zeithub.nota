// Чтение .xlsx: общее для редактора и просмотра.
const xlsxRead = (() => {
  const inF = (f) => "=" + f.replace(/_xlfn\.|_xlws\.|_xlpm\./g, "");
  // ---- цвета и стили ----
  const LINES = ["", "thin", "hair", "dotted", "dashed", "dashDot", "dashDotDot", "double", "medium", "mediumDashed", "mediumDashDot", "mediumDashDotDot", "slantDashDot", "thick"];
  const HA = ["", "left", "center", "right", "justify", "", "distributed"], VA = ["", "top", "middle", "bottom"];
  const INDEXED = "000000 FFFFFF FF0000 00FF00 0000FF FFFF00 FF00FF 00FFFF".split(" ");
  function palette(wb) {
    const xml = wb.model?.themes?.theme1 ?? "", get = (n) => xml.match(new RegExp(`<a:${n}>\\s*<a:(?:srgbClr val|sysClr[^>]*lastClr)="([0-9A-Fa-f]{6})"`))?.[1];
    const fall = { lt1: "FFFFFF", dk1: "000000", lt2: "E7E6E6", dk2: "44546A", accent1: "4472C4", accent2: "ED7D31", accent3: "A5A5A5", accent4: "FFC000", accent5: "5B9BD5", accent6: "70AD47", hlink: "0563C1", folHlink: "954F72" };
    return Object.keys(fall).map((n) => get(n) ?? fall[n]);
  }
  function rgb(c, themes) {
    if (!c) return null;
    let h = c.argb ? c.argb.slice(-6) : c.theme != null ? themes[c.theme] : c.indexed != null ? INDEXED[c.indexed % 8] : null;
    if (!h) return null;
    if (c.tint) h = h.match(/../g).map((x) => { const v = parseInt(x, 16); return Math.round(c.tint < 0 ? v * (1 + c.tint) : v + (255 - v) * c.tint).toString(16).padStart(2, "0"); }).join("");
    return "#" + h.toUpperCase();
  }
  const argb = (s) => {
    const m = s?.match(/^rgba?\((\d+)\D+(\d+)\D+(\d+)/);
    const h = m ? m.slice(1).map((x) => (+x).toString(16).padStart(2, "0")).join("") : s?.replace("#", "");
    return h && /^[0-9a-f]{6}$/i.test(h) ? { argb: "FF" + h.toUpperCase() } : undefined;
  };
  function styleIn(c, themes) {
    const s = {}, f = c.font, a = c.alignment, fill = c.fill, col = (x) => { const v = rgb(x, themes); return v ? { rgb: v } : null; };
    if (f) {
      if (f.name) s.ff = f.name;
      if (f.size) s.fs = f.size;
      if (f.bold) s.bl = 1;
      if (f.italic) s.it = 1;
      if (f.underline) s.ul = { s: 1 };
      if (f.strike) s.st = { s: 1 };
      const x = col(f.color);
      if (x && x.rgb !== "#000000") s.cl = x;
    }
    if (fill?.type === "pattern" && fill.pattern === "solid") { const x = col(fill.fgColor); if (x) s.bg = x; }
    if (a) {
      if (HA.indexOf(a.horizontal) > 0) s.ht = HA.indexOf(a.horizontal);
      if (a.horizontal === "centerContinuous") s.ht = 2;
      if (VA.indexOf(a.vertical) > 0) s.vt = VA.indexOf(a.vertical);
      if (a.wrapText) s.tb = 3;
    }
    for (const [k, side] of [["t", "top"], ["r", "right"], ["b", "bottom"], ["l", "left"]]) {
      const b = c.border?.[side];
      if (b?.style) (s.bd ??= {})[k] = { s: Math.max(1, LINES.indexOf(b.style)), cl: col(b.color) ?? { rgb: "#000000" } };
    }
    if (c.numFmt && c.numFmt !== "General") s.n = { pattern: c.numFmt === "mm-dd-yy" ? "dd.mm.yyyy" : c.numFmt };
    return s;
  }
  // ---- .xlsx → движок ----
  const serial = (d) => Math.round((d.getTime() / 86400000 + 25569) * 1e8) / 1e8;
  function valueIn(c) {
    let v = c.value, f;
    if (v == null) return {};
    if (typeof v === "object" && (v.formula || v.sharedFormula)) { f = inF(c.formula); v = v.result; }
    if (v instanceof Date) v = serial(v);
    if (v && typeof v === "object") v = v.error ?? v.text?.richText?.map((r) => r.text).join("") ?? v.text ?? v.richText?.map((r) => r.text).join("") ?? "";
    const out = typeof v === "boolean" ? { v: +v, t: 3 } : typeof v === "number" ? { v, t: 2 } : v == null ? {} : { v: String(v), t: 1 };
    // число, записанное текстом («007»), должно остаться текстом
    if (out.t === 1 && !f && out.v.trim() !== "" && !isNaN(out.v)) out.t = 4;
    if (f) out.f = f;
    return out;
  }
  function read(wb, name) {
    const themes = palette(wb), snap = { id: "w" + Math.random().toString(36).slice(2), name, sheetOrder: [], styles: {}, sheets: {}, resources: [] }, filters = {}, ids = new Map();
    for (const ws of [...wb.worksheets].sort((a, b) => a.orderNo - b.orderNo)) {
      const id = ws.nid = "s" + ws.id, cellData = {}, rowData = {}, columnData = {}, d = ws.properties;
      ws.eachRow({ includeEmpty: true }, (row, y) => {
        const line = {};
        row.eachCell({ includeEmpty: true }, (c, x) => {
          if (c.isMerged && c.master !== c) { const bd = styleIn(c, themes).bd; if (bd) line[x - 1] = { s: { bd } }; return; }
          const key = JSON.stringify(c.style);
          if (!ids.has(key)) { ids.set(key, "x" + ids.size); snap.styles[ids.get(key)] = styleIn(c, themes); }
          const v = valueIn(c), s = Object.keys(snap.styles[ids.get(key)]).length;
          if (s) v.s = ids.get(key);
          if (Object.keys(v).length) line[x - 1] = v;
        });
        if (Object.keys(line).length) cellData[y - 1] = line;
        if (row.height || row.hidden) rowData[y - 1] = { ...(row.height && { h: Math.round(row.height * 4 / 3), ia: 0 }), ...(row.hidden && { hd: 1 }) };
      });
      for (let x = 1; x <= ws.columnCount; x++) {
        const c = ws.getColumn(x);
        if (c.width || c.hidden) columnData[x - 1] = { ...(c.width && { w: Math.round(c.width * 7 + 5) }), ...(c.hidden && { hd: 1 }) };
      }
      const view = ws.views?.[0] ?? {}, xs = view.state === "frozen" ? view.xSplit ?? 0 : 0, ys = view.state === "frozen" ? view.ySplit ?? 0 : 0;
      const af = ws.autoFilter && box(typeof ws.autoFilter === "string" ? ws.autoFilter : null);
      if (af) filters[id] = { ref: af, filterColumns: [], cachedFilteredOut: [] };
      snap.sheetOrder.push(id);
      snap.sheets[id] = {
        id, name: ws.name, hidden: ws.state === "visible" ? 0 : 1, cellData, rowData, columnData,
        rowCount: Math.max(1000, ws.rowCount + 200), columnCount: Math.max(26, ws.columnCount + 10),
        defaultColumnWidth: d.defaultColWidth ? Math.round(d.defaultColWidth * 7 + 5) : 73, defaultRowHeight: Math.round((d.defaultRowHeight ?? 15) * 4 / 3),
        mergeData: (ws.model.merges ?? []).map(box), showGridlines: view.showGridLines === false ? 0 : 1,
        freeze: { xSplit: xs, ySplit: ys, startRow: ys || -1, startColumn: xs || -1 },
        tabColor: rgb(d.tabColor, themes) ?? "",
      };
    }
    if (Object.keys(filters).length) snap.resources.push({ name: "SHEET_FILTER_PLUGIN", data: JSON.stringify(filters) });
    return snap;
  }
  const colNo = (s) => [...s].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;
  const colName = (n) => { let s = ""; for (n++; n; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + (n - 1) % 26) + s; return s; };
  function box(ref) {
    const m = ref?.match(/^\$?([A-Z]+)\$?(\d+):\$?([A-Z]+)\$?(\d+)$/);
    return m && { startColumn: colNo(m[1]), startRow: m[2] - 1, endColumn: colNo(m[3]), endRow: m[4] - 1 };
  }
  const ref = (r) => `${colName(r.startColumn)}${r.startRow + 1}:${colName(r.endColumn)}${r.endRow + 1}`;

  /** Читает .xlsx. Если мешают диаграммы, открывает без рисунков и возвращает true. */
  async function parse(wb, buffer) {
    try { await wb.xlsx.load(buffer); return false; } catch (e) { if (!wb.model) throw e; }
    const zip = (await lib("jszip.min.js"), await JSZip.loadAsync(buffer));
    for (const f of zip.file(/^xl\/worksheets\/[^/]+\.xml$/)) zip.file(f.name, (await f.async("string")).replace(/<(drawing|legacyDrawing)\s[^>]*?(\/>|>\s*<\/\1>)/g, ""));
    for (const f of zip.file(/^xl\/(drawings|charts)\/|^xl\/worksheets\/_rels\//)) {
      if (!f.name.includes("_rels/sheet")) { zip.remove(f.name); continue; }
      zip.file(f.name, (await f.async("string")).replace(/<Relationship\s[^>]*\/(drawing|vmlDrawing)"[^>]*\/>/g, ""));
    }
    for (const id of wb.worksheets.map((w) => w.id)) wb.removeWorksheet(id);
    await wb.xlsx.load(await zip.generateAsync({ type: "arraybuffer" }));
    return true;
  }

  /** Значение так, как его показывает Excel. */
  function show(c, st) {
    if (c.t === 3) return c.v ? "ИСТИНА" : "ЛОЖЬ";
    if (typeof c.v !== "number") return String(c.v);
    const z = st.n?.pattern;
    if (!z || z === "@") return Number.isInteger(c.v) ? String(c.v) : String(+c.v.toPrecision(10)).replace(".", ",");
    try {
      let s = XLSX.SSF.format(z.replace(/([dmyh])\.(?=[dmyh])/gi, "$1\\."), c.v);
      if (!/[dmyhs]/i.test(z.replace(/"[^"]*"|\[[^\]]*\]/g, ""))) s = s.replace(/[.,]/g, (x) => x === "," ? "\u00a0" : ","); // 1,200.50 → 1 200,50
      return s;
    } catch { return String(c.v); }
  }
  async function open(buffer, name) {
    const wb = new ExcelJS.Workbook(), cut = await parse(wb, buffer);
    return { wb, cut, snap: read(wb, name) };
  }
  return { open, read, parse, show, colName, box, ref, argb, LINES, HA, VA };
})();
