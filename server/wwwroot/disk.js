// Облако: один экран для сайта, телефона и программы на компьютере.
// host: { root, native, site, net(path, method, body), file(node), open(node), made(node), download(node), share({title, url}), link(url), send(node), signedOut(), signOut() }
/** Текст ошибки для человека. Если сломалась сама программа, добавляет место поломки: по снимку экрана его сразу видно. */
function problem(e) {
  if (!(e instanceof TypeError || e instanceof ReferenceError || e instanceof RangeError)) return e.message || "Не получилось выполнить действие.";
  console.error(e);
  const where = [...(e.stack ?? "").matchAll(/([\w.-]+\.js)[^\s:]*:(\d+:\d+)/g)].slice(0, 4).map((m) => m[1] + ":" + m[2]).join(" ← ");
  return "Сбой в программе: " + e.message + (where && ". Место: " + where);
}
const createDisk = (host) => {
  const { root, net } = host;
  const TABS = [["recent", "Недавние", "clock"], ["my", "Мои", "folder"], ["shared", "Общие", "users"], ["disks", "Диски", "cloud"], ["links", "Ссылки", "link"], ["trash", "Корзина", "trash-2"]];
  const MAX = 90 * 1024 * 1024;
  let items = new Map(), links = [], tab = "recent", folder = "", query = "", tag = "", room = { used: 0, quota: 1 }, me = null, live = false, loaded = false;
  let far = null, farAt = 0, way = [], inside = null; // подключённые диски, путь внутри одного из них и содержимое папки

  const when = (t) => {
    const d = new Date(t), now = new Date(), days = Math.round((new Date(now.getFullYear(), now.getMonth(), now.getDate()) - new Date(d.getFullYear(), d.getMonth(), d.getDate())) / 864e5);
    const time = d.toLocaleTimeString("ru", { hour: "2-digit", minute: "2-digit" });
    return days <= 0 ? "сегодня, " + time : days === 1 ? "вчера, " + time : d.toLocaleDateString("ru", { day: "numeric", month: "short", ...(d.getFullYear() !== now.getFullYear() && { year: "numeric" }) });
  };

  const { dlg, sheet, shut, ask, say, hush, button, line } = popups();
  const run = async (work, done) => {
    try { const r = await work(); if (done) say(done); await refresh(); return r; }
    catch (e) { oops(e); refresh(); }
  };
  function oops(e) {
    if (e.status === 401) return host.signedOut();
    say(problem(e), true);
  }

  // ---- данные ----
  let busy = null, again = false;
  /** Одновременно идёт только один запрос списка; просьбы, пришедшие за это время, выполнит ещё один после него. */
  function refresh() {
    if (busy) { again = true; return busy; }
    return busy = (async () => { try { do { again = false; await load(); } while (again && live); } finally { busy = null; } })();
  }
  async function load() {
    if (!me) return;
    try {
      const d = await net("/disk" + (tag ? "?tag=" + tag : ""));
      if (d) { tag = d.tag; items = new Map(d.items.map((n) => [n.id, n])); room = d; }
      if (tab === "links") links = await net("/links");
      // диски видны и в списке слева, поэтому нужны не только на своей вкладке; их сбой остальному не мешает
      if (tab === "disks" || Date.now() - farAt > 30000) try { far = await net("/mirrors"); farAt = Date.now(); } catch (e) { if (e.status === 401 || tab === "disks") throw e; }
      live = loaded = true;
    } catch (e) {
      if (e.status === 401) return host.signedOut();
      live = false;
    }
    if (folder && !shown(items.get(folder))) folder = "";
    draw();
  }
  /** Не в корзине ни сам, ни папка, где он лежит. */
  const shown = (n) => { for (let i = 0; n && i < 100; i++) { if (n.trashed) return false; if (!n.parent) return true; n = items.get(n.parent); } return false; };
  const crumbs = () => { const out = []; for (let n = items.get(folder); n; n = items.get(n.parent)) out.unshift(n); return out; };
  const order = (a, b) => b.dir - a.dir || a.name.localeCompare(b.name, "ru", { numeric: true });
  function listed() {
    const all = [...items.values()], q = query.toLowerCase();
    if (tab === "trash") return all.filter((n) => n.trashed && n.name.toLowerCase().includes(q)).sort((a, b) => b.trashed.localeCompare(a.trashed));
    if (tab === "recent") return all.filter((n) => !n.dir && n.name.toLowerCase().includes(q) && shown(n)).sort((a, b) => b.time.localeCompare(a.time)).slice(0, 100);
    if (q) return all.filter((n) => n.space === tab && n.name.toLowerCase().includes(q) && shown(n)).sort(order);
    return all.filter((n) => n.space === tab && n.parent === folder && !n.trashed).sort(order);
  }

  // ---- отрисовка ----
  const EMPTY = {
    recent: ["Здесь будут ваши файлы", "Всё, что добавлено с компьютера, телефона или сайта."],
    my: ["Пока пусто", "Личные файлы. Их видите только вы."],
    shared: ["Пока пусто", "Общие файлы. Их видите вы вдвоём."],
    trash: ["Корзина пуста", "Удалённое хранится здесь 30 дней."],
    links: ["Ссылок пока нет", "Откройте меню файла и нажмите «Поделиться ссылкой». Пароль и срок будут всегда."],
  };
  function build() {
    const top = el("div", "d-top"), tabs = el("nav", "d-tabs"), find = el("label", "d-find"), input = el("input");
    input.placeholder = "Найти файл";
    input.setAttribute("aria-label", "Найти файл");
    input.enterKeyHint = "search";
    input.oninput = () => { query = input.value.trim(); draw(); };
    find.append(icon("search", 17), input);
    for (const [id, name, ic] of TABS) { const b = button("", ic, name, () => go(id)); b.dataset.tab = id; tabs.append(b); }
    top.append(find, button("d-add", "plus", "Добавить", add));
    root.replaceChildren(tabs, top, el("div", "d-path"), el("div", "d-list"), el("div", "d-room"));
  }
  const at = (cls) => root.querySelector(".d-" + cls);
  function go(id) { tab = id; folder = ""; way = []; clearFind(); draw(); refresh(); at("list").scrollTop = 0; }
  function clearFind() { query = ""; at("find").querySelector("input").value = ""; }
  function enter(id) { folder = id; clearFind(); draw(); at("list").scrollTop = 0; }

  function draw() {
    if (!me || !root.firstChild) return;
    drawDisks();
    for (const b of at("tabs").querySelectorAll("[data-tab]")) { const on = b.dataset.tab === tab && !(tab === "disks" && way.length && at("tabs").querySelector(".d-disk.on")); b.classList.toggle("on", on); b.setAttribute("aria-current", on ? "page" : "false"); }
    at("find").hidden = tab === "links" || tab === "disks" && !way.length;
    const path = at("path"), steps = tab === "disks" ? way.map((p, i) => [p.name, () => step(i + 1)]) : folder ? crumbs().map((n) => [n.name, () => enter(n.id)]) : [];
    path.hidden = !steps.length;
    path.replaceChildren(...steps.length ? [button("", "arrow-left", "", up), button("", "", TABS.find((t) => t[0] === tab)[1], () => tab === "disks" ? step(0) : enter("")), ...steps.map(([name, run]) => button("", "", name, run))] : []);
    if (steps.length) path.firstChild.setAttribute("aria-label", "Назад");
    const rows = tab === "links" ? links.map(linkRow) : tab === "disks" ? farRows() : listed().map(row);
    if (!live) rows.unshift(note(loaded ? "Нет связи с облаком. Показан последний список." : "Нет связи с облаком."));
    if (!rows.length) { const [a, b] = query ? ["Ничего не найдено", ""] : folder || way.length ? ["Папка пуста", ""] : EMPTY[tab]; const e = el("div", "d-empty"); e.append(el("b", "", a), el("span", "", b)); rows.push(e); }
    at("list").replaceChildren(...rows);
    at("room").replaceChildren(el("span", "", `Занято ${bytesText(room.used)} из ${bytesText(room.quota)}`), el("i"));
    at("room").lastChild.style.setProperty("--part", Math.min(100, room.used / room.quota * 100) + "%");
  }
  /** Подключённые диски под строкой «Диски»: открываются одним нажатием. */
  function drawDisks() {
    const list = far?.list ?? [], key = JSON.stringify(list.map((m) => [m.id, m.kind, m.name, m.error, m.reads])), nav = at("tabs");
    if (nav.dataset.disks !== key) {
      nav.dataset.disks = key;
      nav.querySelectorAll(".d-disk").forEach((b) => b.remove());
      nav.querySelector('[data-tab="disks"]').after(...list.map((m) => {
        const b = el("button", "d-disk" + (m.error ? " bad" : ""));
        b.type = "button";
        b.dataset.disk = m.id;
        b.title = m.error || (m.reads ? m.name : m.name + ". Нажмите, чтобы разрешить просмотр файлов");
        b.append(twoLines(CLOUDS[m.kind], m.name));
        b.onclick = () => openDisk(m);
        b.oncontextmenu = (e) => { e.preventDefault(); farMenu(m); };
        return b;
      }));
    }
    for (const b of nav.querySelectorAll(".d-disk")) { const on = tab === "disks" && way[0]?.disk === b.dataset.disk; b.classList.toggle("on", on); b.setAttribute("aria-current", on ? "page" : "false"); }
  }
  function openDisk(m) {
    if (!m.reads) return connect(m.kind);
    tab = "disks";
    folder = "";
    step(0, { id: "", name: CLOUDS[m.kind], disk: m.id });
  }
  const note = (text) => { const n = el("div", "d-note"); n.append(icon("cloud-off", 17), el("span", "", text)); return n; };
  function badge(n) { if (!n.dir) return typeTile(n.name); const f = el("span", "d-folder"); f.append(icon("folder", 22)); return f; }
  function row(n) {
    const r = el("div", "d-row"), b = el("button", "d-name"), t = el("span", "d-text");
    const place = tab === "recent" ? (n.space === "shared" ? "общий" : items.get(n.parent)?.name) : null;
    t.append(el("b", "", n.name), el("span", "", [!n.dir && bytesText(n.size), n.trashed ? "удалён " + when(n.trashed) : when(n.time), (n.space === "shared" || n.by !== me.name) && n.by, place, n.notes && "комментариев: " + n.notes].filter(Boolean).join(" · ")));
    b.type = "button";
    b.append(badge(n), t);
    b.onclick = () => tab === "trash" ? menu(n) : n.dir ? enter(n.id) : host.open(n);
    r.oncontextmenu = (e) => { e.preventDefault(); menu(n); };
    const m = button("d-more", "ellipsis-vertical", "", () => menu(n));
    m.setAttribute("aria-label", "Действия: " + n.name);
    r.append(b, m);
    return r;
  }

  // ---- меню файла ----
  function menu(n) {
    if (n.trashed) return sheet(n.name,
      line("rotate-ccw", "Вернуть", () => run(() => edit(n, { trashed: false }), "Возвращено")),
      line("trash-2", "Удалить насовсем", async () => { if (await ask({ title: "Удалить насовсем?", text: n.name + ": вернуть будет нельзя.", ok: "Удалить", danger: true })) run(() => net("/disk/node/" + n.id, "DELETE"), "Удалено"); }, "bad"));
    sheet(n.name, ...[
      !n.dir && line("folder-open", "Открыть", () => host.open(n)),
      !n.dir && line("link", "Поделиться ссылкой", () => shareLink(n)),
      !n.dir && line("message-square", "Комментарии" + (n.notes ? ": " + n.notes : ""), () => notes(n)),
      !n.dir && line("download", "Скачать", () => host.download(n)),
      !n.dir && host.send && line("cloud", "Отправить в Google или Яндекс", () => host.send(n)),
      !n.dir && line("upload", "Загрузить новую версию", () => replace(n)),
      !n.dir && n.olds > 0 && line("clock", "Прежние версии: " + n.olds, () => versions(n)),
      line("pencil", "Переименовать", () => rename(n)),
      line("folder-input", "Переместить", () => move(n)),
      line("trash-2", "В корзину", () => run(() => edit(n, { trashed: true }), "Перемещено в корзину"), "bad"),
    ].filter(Boolean));
  }
  const edit = (n, change) => net("/disk/node/" + n.id, "POST", change);
  async function rename(n) {
    const name = await ask({ title: "Переименовать", value: n.name, ok: "Сохранить" });
    if (name && name !== n.name) run(() => edit(n, { name }));
  }
  function move(n) {
    const box = el("div", "d-scroll"), inside = (id) => { for (let p = items.get(id); p; p = items.get(p.parent)) if (p.id === n.id) return true; return false; };
    const spot = (space, parent, name, deep, ic) => {
      const b = line(ic, name, () => run(() => edit(n, { space, parent }), "Перемещено"));
      b.style.paddingLeft = 14 + deep * 20 + "px";
      b.disabled = n.space === space && n.parent === parent;
      box.append(b);
      for (const f of [...items.values()].filter((x) => x.dir && x.space === space && x.parent === parent && !x.trashed && !inside(x.id)).sort(order)) spot(space, f.id, f.name, deep + 1, "folder");
    };
    spot("my", "", "Мои", 0, "user");
    spot("shared", "", "Общие", 0, "users");
    sheet("Куда переместить", box);
  }

  // ---- добавить ----
  /** Куда класть новое: открытая папка, иначе корень «Моих» или «Общих». */
  const target = () => ({ space: tab === "shared" ? "shared" : "my", parent: tab === "my" || tab === "shared" ? folder : "" });
  const put = (name, blob, to = target()) => net("/disk/file?" + new URLSearchParams({ ...to, name }), "POST", blob);
  function add() {
    const here = tab === "shared" ? "Общие: увидите вы оба" : "Мои: увидите только вы", pick = el("input");
    pick.type = "file";
    pick.multiple = true;
    pick.onchange = () => upload([...pick.files]);
    sheet("Добавить", el("p", "d-hint", here),
      line("upload", "Загрузить файлы", () => pick.click()),
      el("h3", "", "Создать"),
      ...NEW_FILES.map(([ic, label, sample]) => line(ic, label, () => fresh(sample))),
      line("folder-plus", "Папка", newFolder));
  }
  async function newFolder() {
    const name = await ask({ title: "Новая папка", value: "Новая папка", ok: "Создать" });
    if (!name) return;
    if (tab !== "my" && tab !== "shared") tab = "my";
    run(() => net("/disk/folder", "POST", { ...target(), name }));
  }
  async function fresh(sample) {
    const to = target(), name = await ask({ title: sample.replace(/\.\w+$/, ""), value: sample, ok: "Создать" });
    if (!name) return;
    const ext = sample.slice(sample.lastIndexOf("."));
    const full = name.toLowerCase().endsWith(ext) || ext === ".txt" && /\.\w+$/.test(name) ? name : name + ext;
    if (host.native) { // программа сама открывает новый файл в окне
      try { const n = await put(full, await emptyFile(ext), to); refresh(); host.open(n); } catch (e) { oops(e); }
      return;
    }
    editor.open({ name: full, file: null, say, author: me.name, save: saver(null, to), closed: refresh });
  }
  /** Пустой файл нужного вида. */
  async function emptyFile(ext) {
    if (ext === ".xlsx") return blankBook();
    if (ext === ".docx" || ext === ".pptx") return (await fetch("/office/blank" + ext)).blob();
    if (ext !== ".pdf") return new Blob([]);
    await lib("../office/pdf-lib.js");
    const d = await PDFLib.PDFDocument.create();
    d.addPage([595.28, 841.89]);
    return new Blob([await d.save()]);
  }
  async function blankBook() {
    await lib("exceljs.min.js");
    const wb = new ExcelJS.Workbook();
    wb.addWorksheet("Лист1");
    return new Blob([await wb.xlsx.writeBuffer()]);
  }
  async function upload(files, to = target()) {
    let n = 0, bad = 0;
    for (const f of files) {
      n++;
      if (f.size > MAX) { bad++; say(f.name + ": больше 90 МБ, не загружен.", true); continue; }
      say(files.length > 1 ? `Загружаю ${n} из ${files.length}: ${f.name}` : "Загружаю: " + f.name, false, true);
      try { await put(f.name, f, to); } catch (e) { bad++; oops(e); if (e.status === 401) return; }
    }
    if (!bad) say(files.length > 1 ? "Загружено файлов: " + files.length : "Загружено");
    refresh();
  }

  /** Сохранение из редактора. Если файл успели изменить в другом месте, правки идут в копию. */
  function saver(node, to) {
    let now = node && { ...node };
    return async (blob, name, copy) => {
      const base = (n) => ({ space: n.space, parent: n.parent });
      if (!now) now = await put(name, blob, to);
      else if (copy) now = await put(name.replace(/(\.\w+)?$/, " (правка)$1"), blob, base(now));
      else try { now = await net(`/disk/file/${now.id}?rev=${now.rev}`, "PUT", blob); }
      catch (e) {
        if (e.status !== 409) throw e;
        now = await put(name.replace(/(\.\w+)?$/, " (моя правка)$1"), blob, base(now));
        host.made?.(now);
        refresh();
        return { name: now.name, text: "Файл изменили на другом устройстве, поэтому ваши правки сохранены рядом: " + now.name };
      }
      host.made?.(now);
      refresh();
      return { name: now.name };
    };
  }

  // ---- ссылки ----
  const MODES = { view: ["Просмотр", "Только смотреть"], note: ["Комментарии", "Смотреть и оставлять комментарии"], edit: ["Правка", "Менять файл и комментировать. Прежние версии сохранятся"] };
  async function copy(text, b) {
    const s = b.querySelector("span"), was = s.textContent;
    try { await navigator.clipboard.writeText(text); }
    catch { const t = el("textarea"); t.value = text; (dlg.open ? dlg : document.body).append(t); t.select(); document.execCommand("copy"); t.remove(); }
    s.textContent = "Скопировано";
    setTimeout(() => { s.textContent = was; }, 1500);
  }
  function password() {
    const abc = "abcdefghijkmnpqrstuvwxyz23456789", r = crypto.getRandomValues(new Uint8Array(12));
    return [...r].map((x, i) => (i && i % 4 === 0 ? "-" : "") + abc[x % 32]).join("");
  }
  const field = (name, input) => { const l = el("label", "d-field"); l.append(el("span", "", name), input); return l; };
  const select = (list) => { const s = el("select"); s.append(...list.map(([v, t]) => { const o = el("option", "", t); o.value = v; return o; })); return s; };
  function shareLink(n) {
    const f = el("form", "d-form"), days = select([[1, "1 день"], [3, "3 дня"], [7, "7 дней"], [30, "30 дней"]]), opens = select([[0, "Без лимита"], [1, "1 раз"], [5, "5 раз"], [20, "20 раз"]]), pass = el("input"), ok = el("button", "d-main", "Создать ссылку"), two = el("div", "d-two"), seg = el("div", "d-modes"), about = el("p", "d-about");
    let mode = "view";
    const choose = (m) => { mode = m; about.textContent = MODES[m][1]; for (const b of seg.children) b.setAttribute("aria-pressed", b.dataset.mode === m); };
    for (const m in MODES) { const b = button("", "", MODES[m][0], () => choose(m)); b.dataset.mode = m; seg.append(b); }
    choose("view");
    days.value = 7;
    pass.value = password();
    pass.required = true;
    pass.minLength = 6;
    pass.autocomplete = "off";
    two.append(field("Срок", days), field("Открытий", opens));
    f.append(seg, about, two, field("Пароль", pass), ok);
    f.onsubmit = async (e) => {
      e.preventDefault();
      ok.disabled = true;
      try {
        const { url } = await net("/links", "POST", { node: n.id, mode, password: pass.value, days: +days.value, opens: +opens.value });
        ready(n.name, url, pass.value);
        if (tab === "links") refresh();
      } catch (x) { ok.disabled = false; oops(x); }
    };
    sheet("Поделиться: " + n.name, f);
  }
  function ready(name, url, pass) {
    const u = el("input", "d-url"), p = el("input", "d-url"), box = el("div", "d-form"), c1 = button("d-soft", "copy", "Ссылка", () => copy(url, c1)), c2 = button("d-soft", "copy", "Пароль", () => copy(pass, c2)), two = el("div", "d-two");
    for (const [i, v] of [[u, url], [p, pass]]) { i.value = v; i.readOnly = true; i.onfocus = () => i.select(); }
    two.append(c1, c2);
    box.append(field("Ссылка", u), field("Пароль", p), two);
    if (host.share) box.append(button("d-main", "share-2", "Отправить ссылку", () => host.share({ title: name, url })));
    box.append(el("p", "d-about", "Пароль отправьте отдельным сообщением. Потом посмотреть его нельзя."));
    sheet("Ссылка готова", box);
  }
  function linkRow(l) {
    const r = el("div", "d-row"), t = el("span", "d-text"), b = el("button", "d-name"), url = host.site + "/f/" + l.id;
    t.append(el("b", "", l.name), el("span", "", [MODES[l.mode][0].toLowerCase(), "до " + new Date(l.expires).toLocaleDateString("ru", { day: "numeric", month: "long" }), "открыли: " + l.opens + (l.maxOpens ? " из " + l.maxOpens : "")].join(" · ")));
    const act = () => sheet(l.name,
      line("copy", "Скопировать ссылку", async () => { try { await navigator.clipboard.writeText(url); say("Скопировано"); } catch { ask({ title: "Ссылка", value: url, ok: "Готово" }); } }),
      line("x", "Отключить", async () => { if (await ask({ title: "Отключить ссылку?", text: "Она сразу перестанет открываться.", ok: "Отключить", danger: true })) run(() => net("/links/" + l.id, "DELETE"), "Отключена"); }, "bad"));
    b.type = "button";
    b.append(typeTile(l.name), t);
    b.onclick = act;
    const more = button("d-more", "ellipsis-vertical", "", act);
    more.setAttribute("aria-label", "Действия со ссылкой: " + l.name);
    r.append(b, more);
    return r;
  }

  // ---- комментарии и версии ----
  const notes = (n, quote) => notesPanel({ sheet, say, quote, list: () => net("/disk/notes/" + n.id), add: (b) => net("/disk/notes/" + n.id, "POST", b), remove: (id) => net(`/disk/notes/${n.id}/${id}`, "DELETE"), closed: refresh });
  async function versions(n) {
    let list;
    try { list = await net("/disk/versions/" + n.id); } catch (e) { return oops(e); }
    const box = el("div", "d-scroll");
    box.append(...list.map((v) => {
      const b = line("clock", "", async () => { if (await ask({ title: "Вернуть эту версию?", text: `${when(v.time)}, ${v.by}. Нынешняя останется в прежних версиях.`, ok: "Вернуть" })) run(() => net(`/disk/restore/${n.id}?rev=${v.rev}`, "POST"), "Версия возвращена"); });
      b.append(twoLines(when(v.time), v.by + " · " + bytesText(v.size)));
      return b;
    }));
    if (!list.length) box.append(el("p", "d-hint", "Файл ещё не меняли."));
    sheet("Прежние версии", box);
  }
  function replace(n) {
    const pick = el("input");
    pick.type = "file";
    pick.onchange = () => { const f = pick.files[0]; if (!f) return; say("Загружаю: " + f.name, false, true); run(async () => host.made?.(await net(`/disk/file/${n.id}?rev=${n.rev}`, "PUT", f)), "Файл обновлён"); };
    pick.click();
  }
  const twoLines = (a, b) => { const t = el("span", "d-text"); t.append(el("b", "", a), el("span", "", b)); return t; };

  // ---- Google Диск и Яндекс Диск ----
  const CLOUDS = { google: "Google Диск", yandex: "Яндекс Диск" };
  const connect = async (kind) => { try { host.go((await net("/mirrors/connect/" + kind, "POST")).url); } catch (e) { oops(e); } };
  function farRow(tile, title, sub, open, more) {
    const r = el("div", "d-row"), b = el("button", "d-name");
    b.type = "button";
    b.append(tile, twoLines(title, sub));
    b.onclick = open;
    r.append(b);
    if (more) { const m = button("d-more", "ellipsis-vertical", "", more); m.setAttribute("aria-label", "Действия: " + title); r.append(m); }
    return r;
  }
  const tile = (ic) => { const t = el("span", "d-folder"); t.append(icon(ic, 22)); return t; };
  function farRows() {
    if (!far) return live ? [el("p", "d-hint", "Открываю…")] : [];
    if (way.length) {
      if (!inside) return [el("p", "d-hint", "Открываю…")];
      if (inside.error) return [el("p", "d-hint", inside.error)];
      const q = query.toLowerCase();
      return inside.filter((f) => f.name.toLowerCase().includes(q)).map((f) => farRow(f.dir ? tile("folder") : typeTile(f.name), f.name, [!f.dir && f.size > 0 && bytesText(f.size), f.time && when(f.time)].filter(Boolean).join(" · "),
        () => f.dir ? step(way.length, f) : fetchFar(f)));
    }
    return [
      ...far.list.map((m) => farRow(tile("cloud"), CLOUDS[m.kind] + " · " + m.name, m.error || (m.reads ? "Открыть файлы" : "Нажмите, чтобы разрешить просмотр файлов"), () => openDisk(m), () => farMenu(m))),
      ...Object.keys(CLOUDS).map((k) => { const r = farRow(tile("plus"), "Подключить " + CLOUDS[k], far.ready?.includes(k) ? "Откроется страница входа" : "Сначала нужны ключи на сервере", () => connect(k)); r.firstChild.disabled = !far.ready?.includes(k); return r; }),
      el("p", "d-hint", "Копии ваших файлов сами складываются в папку zeithub.nota на подключённом диске."),
    ];
  }
  /** Оставляет в пути n шагов и, если надо, заходит глубже. */
  async function step(n, to) {
    way = [...way.slice(0, n), ...(to ? [to] : [])];
    inside = null;
    clearFind();
    draw();
    at("list").scrollTop = 0;
    if (!way.length) return refresh();
    const here = way;
    let got;
    try { got = await net(`/mirrors/${way[0].disk}/look?at=${encodeURIComponent(way.at(-1).id)}`); }
    catch (e) { if (e.status === 401) return host.signedOut(); got = { error: e.message }; }
    if (here === way) { inside = got; draw(); }
  }
  async function fetchFar(f) {
    say("Беру файл с диска: " + f.name, false, true);
    try { const n = await net(`/mirrors/${way[0].disk}/take`, "POST", { file: f.id }); await refresh(); say("Копия лежит в «Моих»"); host.open(n); }
    catch (e) { oops(e); }
  }
  function farMenu(m) {
    sheet(CLOUDS[m.kind], el("p", "d-hint", `${m.name}. ${!m.auto ? "Отправка копий остановлена" : m.synced ? `Отправлено копий: ${m.files}, проверено ${when(m.synced)}` : "Отправляю копии…"}`),
      line(m.auto ? "x" : "refresh-cw", m.auto ? "Не отправлять копии" : "Отправлять копии", () => run(() => net(`/mirrors/${m.id}/${!m.auto}`, "POST"))),
      line("rotate-ccw", "Подключить заново", () => connect(m.kind)),
      line("trash-2", "Отключить", async () => { if (await ask({ title: "Отключить диск?", text: "Файлы на нём останутся.", ok: "Отключить", danger: true })) run(() => net("/mirrors/" + m.id, "DELETE"), "Диск отключён"); }, "bad"));
  }

  // ---- аккаунт ----
  function account(...extra) {
    sheet(me.name, el("p", "d-hint", me.email), line("cloud", "Google Диск и Яндекс Диск", () => go("disks")), ...extra, line("lock", "Сменить пароль", () => changePassword()), line("log-out", "Выйти", host.signOut, "bad"));
  }
  function changePassword(first) {
    const f = el("form", "d-form"), ok = el("button", "d-main", "Сохранить"), [old, a, b] = [["Текущий пароль", "current-password"], ["Новый, от 10 символов", "new-password"], ["Новый ещё раз", "new-password"]].map(([l, auto]) => {
      const i = el("input"); i.type = "password"; i.autocomplete = auto; i.required = true; f.append(field(l, i)); return i;
    });
    a.minLength = 10;
    if (first) f.prepend(el("p", "", "Этот пароль выдал сервер. Лучше сразу поставить свой."));
    f.append(ok);
    f.onsubmit = async (e) => {
      e.preventDefault();
      if (a.value !== b.value) return say("Новые пароли не совпали.", true);
      ok.disabled = true;
      try { await net("/password", "POST", { old: old.value, new: a.value }); me.fresh = false; shut(); say("Пароль изменён. На других устройствах войдите заново."); }
      catch (x) { ok.disabled = false; oops(x); }
    };
    sheet("Сменить пароль", f);
  }

  const up = () => { if (tab === "disks") return step(way.length - 1); const n = items.get(folder); enter(n?.parent ?? ""); };
  setInterval(() => { if (me && !document.hidden && root.offsetParent) refresh(); }, 15000);
  document.addEventListener("visibilitychange", () => { if (!document.hidden && root.offsetParent) refresh(); });
  return {
    start(user) { me = user; tag = ""; items = new Map(); loaded = false; build(); draw(); refresh(); if (user.fresh) changePassword(true); },
    stop() { me = null; tag = ""; items = new Map(); links = []; far = null; farAt = 0; way = []; shut(); root.replaceChildren(); },
    back() { if (dlg.open) { shut(); return true; } if (query) { clearFind(); draw(); return true; } if (folder || way.length) { up(); return true; } return false; },
    refresh, upload, fresh, menu, account, shareLink, saver, notes, say, hush, sheet, line, ask, node: (id) => items.get(id), get me() { return me; },
  };
};

/** Что можно создать: значок, название, имя нового файла. */
const NEW_FILES = [["file-text", "Документ Word", "Документ.docx"], ["table", "Таблица Excel", "Таблица.xlsx"], ["presentation", "Презентация PowerPoint", "Презентация.pptx"], ["file", "PDF", "Документ.pdf"], ["hash", "Markdown", "Документ.md"], ["file-pen", "Заметка", "Заметка.txt"]];

/** Окна снизу, вопросы и всплывающие сообщения. */
function popups() {
  const button = (cls, ic, text, run) => {
    const b = el("button", cls);
    b.type = "button";
    if (ic) b.append(icon(ic, 19));
    if (text) b.append(el("span", "", text));
    b.onclick = run;
    return b;
  };
  const dlg = el("dialog", "d-dlg");
  document.body.append(dlg);
  dlg.addEventListener("click", (e) => { if (e.target === dlg) dlg.close(); });
  function sheet(title, ...parts) {
    dlg.onclose = null;
    dlg.replaceChildren(el("h2", "", title), ...parts);
    if (!dlg.open) dlg.showModal();
  }
  const shut = () => { if (dlg.open) dlg.close(); };
  const line = (ic, text, run, cls = "") => button("d-line " + cls, ic, text, () => { shut(); run(); });
  /** Поле или подтверждение: вернёт текст, true или null. */
  function ask({ title, text, value, ok, danger }) {
    return new Promise((resolve) => {
      const f = el("form", "d-form"), i = el("input"), row = el("div", "d-buttons"), yes = el("button", danger ? "d-danger" : "d-main", ok);
      let answer = null;
      if (text) f.append(el("p", "", text));
      if (value != null) { i.value = value; i.setAttribute("aria-label", title); f.append(i); }
      row.append(button("d-soft", "", "Отмена", shut), yes);
      f.append(row);
      f.onsubmit = (e) => { e.preventDefault(); answer = value != null ? i.value.trim() : true; shut(); };
      sheet(title, f);
      dlg.onclose = () => { if (!dlg.open) resolve(answer); }; // событие от прошлого окна может прийти, когда это уже открыто
      if (value != null) { i.focus(); const dot = value.lastIndexOf("."); i.setSelectionRange(0, dot > 0 ? dot : value.length); }
    });
  }
  const bar = el("div", "d-toast");
  bar.setAttribute("role", "status");
  bar.hidden = true;
  document.body.append(bar);
  function say(text, bad, stay) {
    // открытое окно выше всего остального, поэтому сообщение кладём внутрь него
    (dlg.open ? dlg : document.body).append(bar);
    bar.textContent = text;
    bar.classList.toggle("bad", !!bad);
    bar.hidden = false;
    clearTimeout(say.timer);
    if (!stay) say.timer = setTimeout(() => { bar.hidden = true; }, bad ? text.length > 90 ? 20000 : 6000 : 2600);
  }
  return { dlg, sheet, shut, ask, say, hush() { bar.hidden = true; }, button, line };
}

/** Комментарии к файлу: и для своих, и для получателя ссылки. */
async function notesPanel({ sheet, say, list, add, remove, quote, ask, closed }) {
  const box = el("div", "d-notes"), f = el("form", "d-form"), t = el("textarea"), ok = el("button", "d-main", "Отправить"), q = el("blockquote", "", quote);
  t.placeholder = "Комментарий";
  t.setAttribute("aria-label", "Комментарий");
  t.maxLength = 2000;
  t.rows = 2;
  if (quote) f.append(q);
  f.append(...(ask ? [ask] : []), t, ok);
  const draw = (all) => {
    box.replaceChildren(...(all.length ? all : [null]).map((n) => {
      if (!n) return el("p", "d-hint", "Комментариев пока нет.");
      const c = el("article"), h = el("header");
      h.append(el("b", "", n.by), el("span", "", new Date(n.time).toLocaleString("ru", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })));
      if (remove) { const x = el("button"); x.type = "button"; x.append(icon("x", 16)); x.setAttribute("aria-label", "Удалить комментарий"); x.onclick = async () => { try { draw(await remove(n.id)); } catch (e) { say(e.message, true); } }; h.append(x); }
      c.append(h, ...(n.quote ? [el("blockquote", "", n.quote)] : []), el("p", "", n.text));
      return c;
    }));
    box.scrollTop = box.scrollHeight;
  };
  f.onsubmit = async (e) => {
    e.preventDefault();
    if (!t.value.trim()) return;
    ok.disabled = true;
    try { draw(await add({ text: t.value, quote: quote ?? "" })); t.value = ""; q.remove(); quote = ""; closed?.(); }
    catch (x) { say(problem(x), true); }
    ok.disabled = false;
  };
  sheet("Комментарии", box, f);
  box.append(el("p", "d-hint", "Загружаю…"));
  try { draw(await list()); } catch (e) { box.replaceChildren(el("p", "d-hint", e.message)); }
}
/** Выделенный в документе текст: к нему можно оставить комментарий. */
const chosenText = () => String(getSelection() ?? "").trim().replace(/\s+/g, " ").slice(0, 300);
