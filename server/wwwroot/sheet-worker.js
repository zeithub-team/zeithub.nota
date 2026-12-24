// Таблицы разбираются в отдельном потоке: повреждённый файл не подвесит окно.
importScripts("vendor/xlsx.full.min.js");
const MAX_ROWS = 5000, MAX_COLS = 200;

onmessage = ({ data: { buffer, csv, convert } }) => {
  try {
    if (convert) { // .xls и .csv для редактора
      const book = csv ? XLSX.read(decode(buffer), { type: "string", raw: true }) : XLSX.read(buffer, { type: "array", cellNF: true });
      // в .csv всё приходит текстом: обычные числа делаем числами, «007» и телефоны не трогаем
      if (csv) for (const ws of Object.values(book.Sheets)) for (const k in ws) {
        const c = ws[k];
        if (k[0] !== "!" && c.t === "s" && /^-?(0|[1-9]\d{0,14})([.,]\d+)?$/.test(c.v)) { c.t = "n"; c.v = +c.v.replace(",", "."); delete c.w; }
      }
      const out = XLSX.write(book, { type: "array", bookType: "xlsx" });
      return postMessage({ sheets: out }, [out]);
    }
    const opts = { sheetRows: MAX_ROWS + 1, cellFormula: false, cellHTML: false, cellNF: true };
    const wb = csv
      ? XLSX.read(decode(buffer), { ...opts, type: "string", raw: true })
      : XLSX.read(buffer, { ...opts, type: "array" });
    const visible = wb.SheetNames.filter((_, i) => !wb.Workbook?.Sheets?.[i]?.Hidden);
    postMessage({ sheets: visible.map((name) => read(name, wb.Sheets[name])) });
  } catch (e) {
    postMessage({ error: /password|encrypt/i.test(String(e)) ? "Файл защищён паролем." : "Не удалось прочитать таблицу." });
  }
};

function decode(buffer) {
  try { return new TextDecoder("utf-8", { fatal: true }).decode(buffer); }
  catch { return new TextDecoder("windows-1251").decode(buffer); }
}

// Краткую дату библиотека всегда показывает по-американски, а формат вида дд.мм.гггг не
// понимает из-за точек. Поэтому первую заменяем, а точки во втором экранируем.
function text(cell) {
  if (cell.t === "n" && typeof cell.z === "string") {
    const z = cell.z === "m/d/yy" ? "dd.mm.yyyy" : cell.z;
    const fixed = z.replace(/([dmyh])\.(?=[dmyh])/gi, "$1\\.");
    if (fixed !== cell.z) try { return XLSX.SSF.format(fixed, cell.v); } catch { /* ниже запасной вид */ }
  }
  return cell.w ?? String(cell.v ?? "");
}

function read(name, ws) {
  if (!ws?.["!ref"]) return { name, cols: [], rows: [] };
  const full = XLSX.utils.decode_range(ws["!fullref"] || ws["!ref"]);
  const r = XLSX.utils.decode_range(ws["!ref"]);
  const lastRow = Math.min(r.e.r, MAX_ROWS - 1), lastCol = Math.min(r.e.c, MAX_COLS - 1);
  const cols = Array.from({ length: lastCol + 1 }, (_, c) => XLSX.utils.encode_col(c));
  const rows = [];
  for (let y = 0; y <= lastRow; y++) {
    rows.push(cols.map((c) => {
      const cell = ws[c + (y + 1)];
      return cell ? [text(cell), cell.t === "n"] : null;
    }));
  }
  // объединённые ячейки: первая получает размер, остальные пропускаются (0)
  for (const { s, e } of ws["!merges"] ?? []) {
    if (s.r > lastRow || s.c > lastCol) continue;
    const y1 = Math.min(e.r, lastRow), x1 = Math.min(e.c, lastCol);
    for (let y = s.r; y <= y1; y++) for (let x = s.c; x <= x1; x++) if (y !== s.r || x !== s.c) rows[y][x] = 0;
    rows[s.r][s.c] = [...(rows[s.r][s.c] || ["", false]).slice(0, 2), [x1 - s.c + 1, y1 - s.r + 1]];
  }
  return { name, cols, rows, cut: full.e.r >= MAX_ROWS || full.e.c >= MAX_COLS };
}
