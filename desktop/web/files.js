// Файловый менеджер. Пути страница не видит: сервер выдаёт id и сам следит за границами папок.
const fm = (() => {
  let dir = null, data = { crumbs: [], items: [] }, roots = [], query = "", busy = 0;
  let picked = new Set(), anchor = null, clip = null, sort = { by: "name", up: true }, grid = false;

  const say = (text, bad) => {
    const t = $("toast");
    t.textContent = text;
    t.className = bad ? "bad" : "";
    t.hidden = false;
    clearTimeout(say.timer);
    say.timer = setTimeout(() => { t.hidden = true; }, bad ? text.length > 90 ? 20000 : 6000 : 2500);
  };
  const run = async (work, done) => {
    try { await work(); if (done) say(done); }
    catch (e) { say(e.userText ?? "Не получилось выполнить действие.", true); }
    await refresh();
  };
  const chosen = () => data.items.filter((i) => picked.has(i.id));
  const size = (n) => {
    const u = ["Б", "КБ", "МБ", "ГБ", "ТБ"];
    let i = 0;
    while (n >= 1024 && i < 4) { n /= 1024; i++; }
    return n.toLocaleString("ru", { maximumFractionDigits: n < 10 && i ? 1 : 0 }) + " " + u[i];
  };
  const when = (t) => new Date(t).toLocaleString("ru", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
  const files = (n) => n + " " + (["объект", "объекта", "объектов"][n % 10 === 1 && n % 100 !== 11 ? 0 : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? 1 : 2]);

  // ---- загрузка ----
  async function refresh() {
    const turn = ++busy;
    let next = { crumbs: [], items: [] };
    try {
      if (dir) next = await api(query ? `/api/find/${dir}?q=${encodeURIComponent(query)}` : "/api/dir/" + dir, "GET");
      else roots = await api("/api/roots", "GET");
    } catch (e) {
      if (turn !== busy) return;
      dir = null;
      query = "";
      say(e.userText, true);
      return refresh();
    }
    if (turn !== busy) return; // уже открыли другую папку
    data = next;
    picked = new Set(data.items.filter((i) => picked.has(i.id)).map((i) => i.id));
    draw();
  }
  function enter(id) {
    dir = id;
    query = "";
    picked.clear();
    anchor = null;
    return refresh();
  }
  const up = () => enter(data.crumbs.at(-2)?.id ?? null);
  function openItem(i) {
    if (i.dir) return enter(i.id);
    return openRecent(i);
  }

  // ---- действия ----
  function ask({ title, text, value, ok, danger }) {
    return new Promise((resolve) => {
      const d = $("ask"), form = el("form"), input = el("input"), row = el("div", "buttons"), no = el("button", "", "Отмена"), yes = el("button", danger ? "danger" : "yes", ok);
      form.append(el("h3", "", title));
      if (text) form.append(el("p", "", text));
      if (value != null) { input.value = value; input.setAttribute("aria-label", title); form.append(input); }
      no.type = "button";
      no.onclick = () => d.close();
      row.append(no, yes);
      form.append(row);
      let answer = null;
      form.onsubmit = (e) => { e.preventDefault(); answer = value != null ? input.value : true; d.close(); };
      d.onclose = () => resolve(answer);
      d.replaceChildren(form);
      d.showModal();
      if (value != null) {
        input.focus();
        const dot = value.lastIndexOf(".");
        input.setSelectionRange(0, dot > 0 ? dot : value.length);
      }
    });
  }
  async function newFolder() {
    const name = await ask({ title: "Новая папка", value: "Новая папка", ok: "Создать" });
    if (name) run(async () => { picked = new Set([await api("/api/mkdir/" + dir, "POST", { name })]); });
  }
  async function rename(i) {
    const name = await ask({ title: "Переименовать", value: i.name, ok: "Сохранить" });
    if (name && name !== i.name) run(async () => { picked = new Set([await api("/api/rename/" + i.id, "POST", { name })]); });
  }
  async function trash() {
    const list = chosen();
    const yes = await ask({ title: "Переместить в корзину?", text: list.length === 1 ? list[0].name : files(list.length), ok: "В корзину", danger: true });
    if (yes) run(() => api("/api/trash", "POST", { ids: list.map((i) => i.id) }), "Перемещено в корзину");
  }
  function take(cut) {
    clip = { cut, ids: [...picked] };
    say((cut ? "Вырезано: " : "Скопировано: ") + files(clip.ids.length));
    draw();
  }
  function paste() {
    const { cut, ids } = clip, to = dir;
    if (cut) clip = null;
    run(async () => { picked = new Set(await api(cut ? "/api/move" : "/api/copy", "POST", { ids, to })); }, cut ? "Перемещено" : "Скопировано");
  }
  const addRoot = () => run(() => api("/api/roots"));
  const canPaste = () => dir && clip && !query;

  // ---- выбор ----
  function pick(i, e) {
    const list = ordered();
    if (e.shiftKey && anchor) {
      const a = list.findIndex((x) => x.id === anchor), b = list.indexOf(i);
      picked = new Set(list.slice(Math.min(a, b), Math.max(a, b) + 1).map((x) => x.id));
    } else {
      if (e.ctrlKey) picked.has(i.id) ? picked.delete(i.id) : picked.add(i.id);
      else picked = new Set([i.id]);
      anchor = i.id;
    }
    mark();
  }
  function mark() {
    for (const n of $("fm").querySelectorAll("[data-id]")) {
      n.classList.toggle("on", picked.has(n.dataset.id));
      n.setAttribute("aria-selected", picked.has(n.dataset.id));
    }
    status();
    preview();
  }
  function menu(e, i) {
    e.preventDefault();
    if (i && !picked.has(i.id)) pick(i, {});
    if (!i) { picked.clear(); mark(); }
    const m = $("menu"), one = picked.size === 1;
    const list = i ? [
      one && ["folder-open", "Открыть", () => openItem(i)],
      one && ["external-link", "Показать в папке", () => run(() => api("/api/reveal/" + i.id))],
      ["copy", "Копировать", () => take(false), "Ctrl+C"],
      ["scissors", "Вырезать", () => take(true), "Ctrl+X"],
      one && ["pencil", "Переименовать", () => rename(i), "F2"],
      ["trash-2", "В корзину", trash, "Delete"],
    ] : [
      ["folder-plus", "Новая папка", newFolder],
      canPaste() && ["clipboard", "Вставить", paste, "Ctrl+V"],
      ["refresh-cw", "Обновить", refresh, "F5"],
    ];
    m.replaceChildren(...list.filter(Boolean).map(([ic, label, fn, key]) => {
      const b = el("button");
      b.append(icon(ic, 15), el("span", "", label), el("kbd", "", key ?? ""));
      b.onclick = () => { m.hidden = true; fn(); };
      return b;
    }));
    m.hidden = false;
    m.style.left = Math.min(e.clientX, innerWidth - m.offsetWidth - 8) + "px";
    m.style.top = Math.min(e.clientY, innerHeight - m.offsetHeight - 8) + "px";
  }

  // ---- отрисовка ----
  function ordered() {
    const k = sort.up ? 1 : -1, ext = (n) => n.includes(".") ? n.split(".").pop().toLowerCase() : "";
    const by = { name: () => 0, size: (a, b) => a.size - b.size, time: (a, b) => a.time - b.time, type: (a, b) => ext(a.name).localeCompare(ext(b.name)) }[sort.by];
    return [...data.items].sort((a, b) => b.dir - a.dir || k * (by(a, b) || a.name.localeCompare(b.name, "ru", { numeric: true })));
  }
  const badge = (i, s) => { if (!i.dir) return kind(i.name); const f = el("span", "fold"); f.append(icon("folder", s ?? 18)); return f; };
  const button = (ic, title, fn, cls = "") => {
    const b = el("button", "square " + cls);
    b.append(icon(ic, 15));
    b.title = title;
    b.setAttribute("aria-label", title);
    b.onclick = fn;
    return b;
  };

  function draw() {
    const typing = document.activeElement?.id === "fm-find", box = $("fm"), top = $("fm-list")?.scrollTop ?? 0;
    const same = box.dataset.dir === dir + query;
    box.dataset.dir = dir + query;
    box.replaceChildren(...(dir ? drawDir() : drawRoots()));
    if (!dir) return;
    if (same) $("fm-list").scrollTop = top;
    if (typing) { const f = $("fm-find"); f.focus(); f.setSelectionRange(f.value.length, f.value.length); }
    mark();
  }

  function drawRoots() {
    const wrap = el("div", "wrap"), add = el("button", "bigdrop"), cards = el("div", "cards");
    wrap.append(el("h1", "", "Файлы"), el("p", "lead", "Добавьте папки, с которыми работаете. К остальным файлам на диске zeithub.nota не обращается."));
    for (const r of roots) {
      const c = el("div", "card place"), b = el("button", "go"), t = el("span", "text"), x = button("x", "Убрать из списка (файлы останутся)", () => run(() => api("/api/roots/" + r.id, "DELETE")));
      t.append(el("span", "", r.name), el("small", "", r.folder));
      b.append(badge(r, 22), t);
      b.onclick = () => enter(r.id);
      c.append(b, x);
      cards.append(c);
    }
    add.append(icon("folder-plus", 22), el("b", "", "Добавить папку"));
    add.onclick = addRoot;
    wrap.append(...(roots.length ? [cards] : []), add);
    return [wrap];
  }

  function drawDir() {
    const bar = el("div", "bar"), crumbs = el("div", "crumbs"), search = el("label", "search"), input = el("input");
    const all = [{ id: null, name: "Файлы" }, ...data.crumbs];
    all.forEach((c, n) => {
      const b = el("button", n === all.length - 1 ? "on" : "", c.name);
      b.onclick = () => enter(c.id);
      crumbs.append(...(n ? [el("span", "slash", "/")] : []), b);
    });
    input.id = "fm-find";
    input.placeholder = "Найти в папке";
    input.setAttribute("aria-label", "Найти в папке");
    input.value = query;
    input.oninput = () => { clearTimeout(input.timer); input.timer = setTimeout(() => { query = input.value.trim(); refresh(); }, 250); };
    search.append(icon("search", 14), input);
    bar.append(button("arrow-up", "Наверх (Backspace)", up), crumbs, search, button("folder-plus", "Новая папка", newFolder),
      ...(canPaste() ? [button("clipboard", "Вставить (Ctrl+V)", paste)] : []),
      button(grid ? "list" : "layout-grid", grid ? "Списком" : "Плиткой", () => { grid = !grid; draw(); }));

    const list = el("div", grid ? "tiles" : "list"), mid = el("div", "mid"), pv = el("aside"), foot = el("div", "foot");
    list.id = "fm-list";
    list.setAttribute("role", "listbox");
    list.setAttribute("aria-multiselectable", "true");
    pv.id = "fm-preview";
    foot.id = "fm-foot";
    list.oncontextmenu = (e) => menu(e, data.items.find((i) => i.id === e.target.closest("[data-id]")?.dataset.id));
    list.onclick = (e) => { if (!e.target.closest("[data-id], .cols")) { picked.clear(); mark(); } };
    if (!grid) {
      const cols = el("div", "cols");
      for (const [by, label] of [["name", "Имя"], ["type", "Тип"], ["size", "Размер"], ["time", "Изменён"]]) {
        const b = el("button", sort.by === by ? "on" : "", label);
        if (sort.by === by) b.append(icon(sort.up ? "chevron-up" : "chevron-down", 12));
        b.onclick = () => { sort = { by, up: sort.by === by ? !sort.up : true }; draw(); };
        cols.append(b);
      }
      list.append(cols);
    }
    for (const i of ordered()) {
      const r = el("div", (grid ? "tile" : "line") + (clip?.cut && clip.ids.includes(i.id) ? " cut" : "")), name = el("span", "nm");
      r.dataset.id = i.id;
      r.setAttribute("role", "option");
      r.title = query ? i.name + "\n" + i.folder : i.name;
      name.append(badge(i, grid ? 34 : 18), el("span", "", i.name));
      r.append(name);
      if (!grid) r.append(el("span", "", i.dir ? "Папка" : i.name.includes(".") ? i.name.split(".").pop().toUpperCase() : "Файл"), el("span", "", i.dir ? "" : size(i.size)), el("span", "", when(i.time)));
      r.onclick = (e) => pick(i, e);
      r.ondblclick = () => openItem(i);
      list.append(r);
    }
    if (!data.items.length) list.append(el("div", "msg", query ? "Ничего не найдено" : "Папка пустая"));
    mid.append(list, pv);
    return [bar, mid, foot];
  }

  function status() {
    const list = chosen(), sum = list.reduce((n, i) => n + i.size, 0);
    $("fm-foot").textContent = (list.length ? `Выбрано: ${files(list.length)}${sum ? ", " + size(sum) : ""}` : files(data.items.length)) +
      (data.cut ? `. Показаны первые ${data.items.length}, уточните поиск` : "");
  }

  let shown = null, wait;
  function preview() {
    const box = $("fm-preview"), i = picked.size === 1 ? chosen()[0] : null;
    if (box.dataset.id === (i?.id ?? "")) return;
    box.dataset.id = i?.id ?? "";
    box.hidden = !i;
    if (shown?.url) URL.revokeObjectURL(shown.url);
    shown = null;
    clearTimeout(wait);
    if (!i) return;
    const view = el("div", "peek"), facts = el("div", "facts"), go = el("button", "primary", i.dir ? "Открыть папку" : "Открыть");
    facts.append(el("b", "", i.name), el("span", "", (i.dir ? "Папка" : size(i.size)) + " · " + when(i.time)));
    go.onclick = () => openItem(i);
    facts.append(go);
    const plain = () => { const p = el("div", "plain"); p.append(badge(i, 56)); view.className = "peek"; view.replaceChildren(p); };
    plain();
    box.replaceChildren(view, facts);
    if (i.opens && i.size < 10 * 1024 * 1024) wait = setTimeout(async () => {
      const tab = shown = { view: el("div", "doc"), zoom: 1 };
      try { await render(tab, i); if (shown === tab) view.replaceChildren(tab.view); } catch { /* остаётся значок */ }
    }, 200);
  }

  // ---- клавиши ----
  function key(e) {
    if ($("ask").open || e.target.matches("input")) return false;
    if (e.key === "F5") { refresh(); return true; }
    if (!dir) return false;
    const list = ordered(), one = picked.size === 1 && chosen()[0];
    const go = (d) => {
      if (!list.length) return;
      const at = list.findIndex((i) => i.id === anchor), n = Math.min(list.length - 1, Math.max(0, at < 0 ? 0 : at + d));
      pick(list[n], {});
      $("fm").querySelector(`[data-id="${list[n].id}"]`).scrollIntoView({ block: "nearest" });
    };
    const act = e.ctrlKey ? {
      KeyA: () => { picked = new Set(list.map((i) => i.id)); mark(); },
      KeyC: picked.size && (() => take(false)), KeyX: picked.size && (() => take(true)), KeyV: canPaste() && paste,
      KeyF: () => $("fm-find").select(),
    }[e.code] : {
      ArrowDown: () => go(1), ArrowUp: () => go(-1), Backspace: up, F2: one && (() => rename(one)), Delete: picked.size && trash,
      Enter: one && !e.target.closest("button") && (() => openItem(one)),
    }[e.key];
    if (!act) return false;
    act();
    return true;
  }
  return { refresh, key, ask, say };
})();
