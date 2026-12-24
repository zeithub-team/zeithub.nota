// Таблицы: движок Univer показывает и считает, ExcelJS читает и пишет .xlsx.
// При сохранении меняем только то, что изменил пользователь; остальное в файле остаётся как было.
const sheets = (() => {
  const { read, parse, ref, argb, LINES, HA, VA } = xlsxRead;
  // ---- русские имена функций, как в русском Excel ----
  const RU = Object.fromEntries(`СУММ SUM|СУММЕСЛИ SUMIF|СУММЕСЛИМН SUMIFS|СУММПРОИЗВ SUMPRODUCT|СРЗНАЧ AVERAGE|СРЗНАЧЕСЛИ AVERAGEIF|СРЗНАЧЕСЛИМН AVERAGEIFS|СЧЁТ COUNT|СЧЕТ COUNT|СЧЁТЗ COUNTA|СЧЕТЗ COUNTA|СЧЁТЕСЛИ COUNTIF|СЧЕТЕСЛИ COUNTIF|СЧЁТЕСЛИМН COUNTIFS|СЧЕТЕСЛИМН COUNTIFS|СЧИТАТЬПУСТОТЫ COUNTBLANK|МИН MIN|МАКС MAX|МАКСЕСЛИ MAXIFS|МИНЕСЛИ MINIFS|НАИБОЛЬШИЙ LARGE|НАИМЕНЬШИЙ SMALL|МЕДИАНА MEDIAN|РАНГ RANK|ЕСЛИ IF|ЕСЛИМН IFS|ЕСЛИОШИБКА IFERROR|ЕСНД IFNA|И AND|ИЛИ OR|НЕ NOT|ИСТИНА TRUE|ЛОЖЬ FALSE|ПЕРЕКЛЮЧ SWITCH|ВПР VLOOKUP|ГПР HLOOKUP|ПРОСМОТР LOOKUP|ПРОСМОТРX XLOOKUP|ПОИСКПОЗ MATCH|ПОИСКПОЗX XMATCH|ИНДЕКС INDEX|ВЫБОР CHOOSE|СМЕЩ OFFSET|ДВССЫЛ INDIRECT|СТРОКА ROW|СТОЛБЕЦ COLUMN|ЧСТРОК ROWS|ЧИСЛСТОЛБ COLUMNS|АДРЕС ADDRESS|ТРАНСП TRANSPOSE|ФИЛЬТР FILTER|СОРТ SORT|СОРТПО SORTBY|УНИК UNIQUE|ОКРУГЛ ROUND|ОКРУГЛВВЕРХ ROUNDUP|ОКРУГЛВНИЗ ROUNDDOWN|ОКРУГЛТ MROUND|ЦЕЛОЕ INT|ОТБР TRUNC|ОСТАТ MOD|КОРЕНЬ SQRT|СТЕПЕНЬ POWER|ПРОИЗВЕД PRODUCT|ЧАСТНОЕ QUOTIENT|ФАКТР FACT|СЛЧИС RAND|СЛУЧМЕЖДУ RANDBETWEEN|ПРОМЕЖУТОЧНЫЕ.ИТОГИ SUBTOTAL|АГРЕГАТ AGGREGATE|СЕГОДНЯ TODAY|ТДАТА NOW|ДАТА DATE|ДЕНЬ DAY|МЕСЯЦ MONTH|ГОД YEAR|ЧАС HOUR|МИНУТЫ MINUTE|СЕКУНДЫ SECOND|ВРЕМЯ TIME|ДЕНЬНЕД WEEKDAY|НОМНЕДЕЛИ WEEKNUM|ДАТАМЕС EDATE|КОНМЕСЯЦА EOMONTH|РАЗНДАТ DATEDIF|РАБДЕНЬ WORKDAY|ЧИСТРАБДНИ NETWORKDAYS|ДНИ DAYS|ДАТАЗНАЧ DATEVALUE|ТЕКСТ TEXT|ЗНАЧЕН VALUE|СЦЕПИТЬ CONCATENATE|СЦЕП CONCAT|ОБЪЕДИНИТЬ TEXTJOIN|ЛЕВСИМВ LEFT|ПРАВСИМВ RIGHT|ПСТР MID|ДЛСТР LEN|НАЙТИ FIND|ПОИСК SEARCH|ПОДСТАВИТЬ SUBSTITUTE|ЗАМЕНИТЬ REPLACE|СЖПРОБЕЛЫ TRIM|ПРОПИСН UPPER|СТРОЧН LOWER|ПРОПНАЧ PROPER|ПОВТОР REPT|СИМВОЛ CHAR|КОДСИМВ CODE|СОВПАД EXACT|ЕПУСТО ISBLANK|ЕОШИБКА ISERROR|ЕНД ISNA|ЕЧИСЛО ISNUMBER|ЕТЕКСТ ISTEXT|ПЛТ PMT|ПС PV|БС FV|КПЕР NPER|СТАВКА RATE|ЧПС NPV|ВСД IRR|ПРПЛТ IPMT|ОСПЛТ PPMT|ГИПЕРССЫЛКА HYPERLINK|СТАНДОТКЛОН STDEV|ДИСП VAR|КОРРЕЛ CORREL|ПИ PI|LET LET|ПУСТЬ LET`
    .split("|").map((p) => p.split(" ")));
  // «=СУММ(A1;1,5)» → «=SUM(A1,1.5)». Текст в кавычках и имена листов не трогаем.
  function english(f) {
    const plain = f.replace(/"[^"]*"|'[^']*'/g, "");
    const russian = /[А-ЯЁа-яё.]+X?\s*\(/.test(plain) && plain.match(/[А-ЯЁа-яё][А-ЯЁа-яё.]*[XХ]?(?=\s*\()/g)?.some((n) => RU[n.toUpperCase()]);
    if (!russian && !plain.includes(";")) return f;
    return f.split(/("[^"]*"|'[^']*'|\{[^}]*\})/).map((part, i) => i % 2 ? part : part
      .replace(/(\d),(\d)/g, plain.includes(";") ? "$1.$2" : "$1,$2")
      .replace(/;/g, ",")
      .replace(/[А-ЯЁа-яё][А-ЯЁа-яё.]*X?(?=\s*\()/g, (n) => RU[n.toUpperCase()] ?? n)
      .replace(/(^|[^А-ЯЁа-яё\w])(ИСТИНА|ЛОЖЬ)(?![А-ЯЁа-яё\w])/gi, (_, a, n) => a + RU[n.toUpperCase()])).join("");
  }
  // новые функции Excel хранит с приставкой, иначе показывает #ИМЯ?
  const NEW = /(?<![\w.])(XLOOKUP|XMATCH|FILTER|SORT|SORTBY|UNIQUE|SEQUENCE|RANDARRAY|LET|LAMBDA|IFS|SWITCH|MAXIFS|MINIFS|TEXTJOIN|CONCAT|TEXTSPLIT|TEXTBEFORE|TEXTAFTER|VSTACK|HSTACK|TOCOL|TOROW|TAKE|DROP|CHOOSECOLS|CHOOSEROWS|DAYS|IFNA|XOR|NUMBERVALUE|FORMULATEXT|ISFORMULA)(?=\()/g;
  const outF = (f) => f.replace(/^=/, "").split(/("[^"]*")/).map((p, i) => i % 2 ? p : p.replace(NEW, (n) => (n === "FILTER" || n === "SORT" ? "_xlfn._xlws." : "_xlfn.") + n)).join("");

  function styleOut(cell, s) {
    s ??= {};
    cell.font = { name: s.ff ?? "Calibri", size: s.fs ?? 11, bold: !!s.bl, italic: !!s.it, underline: !!s.ul?.s, strike: !!s.st?.s, color: argb(s.cl?.rgb) ?? { theme: 1 } };
    const bg = argb(s.bg?.rgb);
    cell.fill = bg ? { type: "pattern", pattern: "solid", fgColor: bg } : { type: "pattern", pattern: "none" };
    cell.alignment = { ...cell.alignment, horizontal: HA[s.ht] || undefined, vertical: VA[s.vt] || undefined, wrapText: s.tb === 3 };
    const border = {};
    for (const [k, side] of [["t", "top"], ["r", "right"], ["b", "bottom"], ["l", "left"]]) if (s.bd?.[k]?.s) border[side] = { style: LINES[s.bd[k].s], color: argb(s.bd[k].cl?.rgb) };
    cell.border = border;
    cell.numFmt = s.n?.pattern ?? "General";
  }

  // ---- движок → .xlsx ----
  const flat = (o) => JSON.stringify(o, (k, v) => v && typeof v === "object" && !Array.isArray(v)
    ? Object.fromEntries(Object.keys(v).sort().filter((x) => v[x] != null && v[x] !== "").map((x) => [x, v[x]])) : v) ?? "";
  function write(wb, was, now) {
    const st = (snap, c) => typeof c?.s === "string" ? snap.styles[c.s] : c?.s;
    const plain = (s) => { const { n, ...rest } = s ?? {}; for (const k of ["bl", "it", "ht", "vt", "tb"]) if (!rest[k]) delete rest[k]; for (const k of ["ul", "st"]) if (!rest[k]?.s) delete rest[k]; else rest[k] = { s: 1 }; return flat({ ...rest, n: n?.pattern && n.pattern !== "General" ? n.pattern : null }); };
    const val = (c) => c?.f ? "f" + c.f : c?.v == null || c.v === "" ? "" : (c.t === 3 ? "b" : typeof c.v === "number" ? "n" : "s") + c.v;
    const at = (id) => wb.worksheets.find((w) => w.nid === id);
    for (const id of was.sheetOrder) if (!now.sheets[id] || !now.sheetOrder.includes(id)) wb.removeWorksheet(at(id).id);
    // сначала временные имена, чтобы листы могли обменяться названиями
    const made = {};
    for (const id of now.sheetOrder) { made[id] = at(id); if (made[id] && made[id].name !== now.sheets[id].name) made[id].name = "~" + id; }
    now.sheetOrder.forEach((id, order) => {
      const a = was.sheets[id] ?? { cellData: {}, rowData: {}, columnData: {}, mergeData: [] }, b = now.sheets[id];
      const ws = made[id] ?? wb.addWorksheet("~" + id);
      if (ws.name !== b.name) ws.name = b.name;
      ws.nid = id;
      ws.orderNo = order + 1;
      if (!!a.hidden !== !!b.hidden) ws.state = b.hidden ? "hidden" : "visible";
      const ma = a.mergeData.map(ref).sort().join(), mb = (b.mergeData ?? []).map(ref).sort().join();
      if (ma !== mb) for (const m of [...(ws.model.merges ?? [])]) ws.unMergeCells(m);
      for (const y of new Set([...Object.keys(a.cellData), ...Object.keys(b.cellData ?? {})])) {
        const la = a.cellData[y] ?? {}, lb = b.cellData?.[y] ?? {};
        for (const x of new Set([...Object.keys(la), ...Object.keys(lb)])) {
          const p = la[x], q = lb[x], sp = st(was, p), sq = st(now, q), v = val(q) !== val(p), s = plain(sp) !== plain(sq);
          if (!v && !s && !q?.f) continue;
          const cell = ws.getCell(+y + 1, +x + 1);
          if (cell.isMerged && cell.master !== cell) continue;
          if (v || q?.f) {
            const r = q?.t === 3 ? !!q.v : q?.v;
            if (q?.f) { if (v || cell.value?.result !== r) cell.value = { formula: v ? outF(q.f) : cell.formula, result: typeof r === "string" && /^#[A-Z/0!?]+$/.test(r) ? { error: r } : r ?? undefined }; }
            else cell.value = q?.v == null || q.v === "" ? null : r;
          }
          if (s) styleOut(cell, sq);
        }
      }
      if (ma !== mb) for (const m of b.mergeData ?? []) ws.mergeCells(ref(m));
      for (const y of new Set([...Object.keys(a.rowData), ...Object.keys(b.rowData ?? {})])) {
        const p = a.rowData[y] ?? {}, q = b.rowData?.[y] ?? {};
        if (q.h && q.h !== p.h && q.ia !== 1) ws.getRow(+y + 1).height = q.h * 0.75;
        if (!!p.hd !== !!q.hd) ws.getRow(+y + 1).hidden = !!q.hd;
      }
      for (const x of new Set([...Object.keys(a.columnData), ...Object.keys(b.columnData ?? {})])) {
        const p = a.columnData[x] ?? {}, q = b.columnData?.[x] ?? {};
        if (q.w && q.w !== p.w) ws.getColumn(+x + 1).width = (q.w - 5) / 7;
        if (!!p.hd !== !!q.hd) ws.getColumn(+x + 1).hidden = !!q.hd;
      }
      const fz = b.freeze ?? {}, old = a.freeze ?? {};
      if ((fz.xSplit || 0) !== (old.xSplit || 0) || (fz.ySplit || 0) !== (old.ySplit || 0))
        ws.views = [{ ...ws.views?.[0], ...(fz.xSplit || fz.ySplit ? { state: "frozen", xSplit: fz.xSplit, ySplit: fz.ySplit, topLeftCell: undefined } : { state: "normal", xSplit: undefined, ySplit: undefined }) }];
      const flt = (snap) => { try { return JSON.parse(snap.resources?.find((r) => r.name === "SHEET_FILTER_PLUGIN")?.data || "{}")[id]?.ref; } catch { return null; } };
      const fa = flt(was), fb = flt(now);
      if ((fa && ref(fa)) !== (fb && ref(fb))) ws.autoFilter = fb ? ref(fb) : null;
    });
    wb.calcProperties.fullCalcOnLoad = true;
  }

  // ---- файл ----
  const LOST = [["xl/charts/", "диаграммы"], ["xl/pivotTables/", "сводные таблицы"], ["vbaProject.bin", "макросы"], ["xl/slicers/", "срезы"], ["xl/externalLinks/", "связи с другими файлами"], ["xl/threadedComments/", "ветки комментариев"], ["xl/ctrlProps/", "кнопки и элементы форм"], ["xl/diagrams/", "схемы SmartArt"], ["xl/queryTables/", "запросы к данным"]];
  function losses(buffer, cut) {
    const names = new TextDecoder("latin1").decode(new Uint8Array(buffer).slice(-300000)); // оглавление zip в конце файла
    const found = LOST.filter(([p]) => names.includes(p)).map(([, t]) => t);
    return cut && !found.length ? ["рисунки"] : found;
  }
  const load = (src) => new Promise((ok, no) => { const s = el("script"); s.src = src; s.onload = ok; s.onerror = no; document.head.append(s); });
  let engine;
  const ready = () => engine ??= (async () => {
    const css = el("link");
    css.rel = "stylesheet";
    css.href = "/sheet/univer.css";
    document.head.prepend(css);
    await Promise.all([load("/sheet/univer.js"), load("/vendor/exceljs.min.js"), load("/vendor/jszip.min.js")]);
  })();

  /** Готовит таблицу во вкладке. buffer = null создаёт новую. */
  async function open(tab, buffer) {
    await ready();
    const wb = new ExcelJS.Workbook();
    const cut = buffer ? await parse(wb, buffer) : (wb.addWorksheet("Лист1"), false);
    const was = read(wb, tab.name);
    tab.sheet = { wb, was, now: structuredClone(was), lost: buffer ? losses(buffer, cut) : [], dirty: false };
    tab.zoomed = null;
    tab.view.className = "doc book";
  }

  let live = null; // одновременно работает один движок: иначе скрытые вкладки ловили бы клавиши
  function mount(tab) {
    if (live?.tab === tab) return;
    unmount();
    const host = el("div", "engine"), s = tab.sheet;
    tab.view.replaceChildren(host);
    host.id = "engine";
    // всегда светлая тема, как лист в Excel: в тёмной движок подменяет цвета ячеек
    const { univerAPI: api } = startUniver("engine", false);
    live = { tab, api, armed: false };
    const me = live, E = api.Event;
    api.addEvent(E.BeforeCommandExecute, ({ id, params }) => {
      if (!/set-range-values$/.test(id)) return;
      const seen = (o, depth) => { if (o && typeof o === "object") { if (typeof o.f === "string") o.f = english(o.f); if (depth) for (const k in o) seen(o[k], depth - 1); } };
      seen(params?.cellValue, 3);
      seen(params?.value, 3);
    });
    api.addEvent(E.CommandExecuted, ({ id, options }) => {
      if (me.armed && id.startsWith("sheet.mutation.") && !options?.fromFormula && !options?.applyFormulaCalculationResult && !s.dirty) { s.dirty = true; dirtyChanged(); }
    });
    api.createWorkbook(structuredClone(s.now));
    setTimeout(() => { me.armed = true; }, 800);
  }
  function snapshot(tab) {
    if (live?.tab === tab) tab.sheet.now = structuredClone(live.api.getActiveWorkbook().save());
    return tab.sheet.now;
  }
  function unmount() {
    if (!live) return;
    const { tab, api } = live;
    if (tabs.includes(tab)) snapshot(tab);
    live = null;
    api.dispose();
    tab.view.replaceChildren();
  }
  /** Байты .xlsx с правками. Оригинал в памяти остаётся прежним до успешной записи. */
  async function bytes(tab) {
    if (live?.tab === tab) { await live.api.getActiveWorkbook().endEditingAsync?.(true); await new Promise((r) => setTimeout(r, 150)); }
    const now = snapshot(tab), copy = new ExcelJS.Workbook();
    await copy.xlsx.load(await tab.sheet.wb.xlsx.writeBuffer());
    for (const w of tab.sheet.wb.worksheets) copy.getWorksheet(w.name).nid = w.nid;
    write(copy, tab.sheet.was, now);
    const data = await copy.xlsx.writeBuffer();
    return { data, done: () => { tab.sheet.wb = copy; tab.sheet.was = structuredClone(now); tab.sheet.dirty = false; dirtyChanged(); } };
  }
  return { open, mount, unmount, bytes, english };
})();
