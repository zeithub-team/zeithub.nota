// Облако в программе на компьютере. Ключ сеанса хранит сама программа, странице он не нужен.
const cloud = (() => {
  let state = { signed: false };
  // Ждём не вечно: зависшие запросы занимают соединения окна (их шесть), и тогда не открываются даже файлы с этого компьютера.
  const net = async (path, method = "GET", body, base = "/cloud/api", wait = base === "/cloud/api" && method === "GET" ? path.includes("/look") ? 45 : 20 : 0) => {
    const signal = wait ? AbortSignal.timeout(wait * 1000) : undefined;
    let r;
    try { r = await fetch(base + path, { method, signal, ...(body && !(body instanceof Blob) ? { body: JSON.stringify(body), headers: { "Content-Type": "application/json" } } : { body }) }); }
    catch { throw new Error(signal?.aborted ? "Облако не ответило. Попробуйте ещё раз." : "Программа не ответила."); }
    let text;
    try { text = r.status === 204 ? "" : await r.text(); } catch { throw new Error("Облако не ответило. Попробуйте ещё раз."); }
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { /* не наш ответ */ }
    if (!r.ok) throw Object.assign(new Error(data?.error ?? "Не получилось выполнить действие."), { status: r.status });
    return data;
  };
  const own = (path, method, body, wait) => net(path, method, body, "/cloud", wait);
  const disk = createDisk({
    root: $("disk"), get site() { return state.site; }, net, native: true,
    async open(n) { disk.say("Открываю " + n.name, false, true); try { const d = await own("/open/" + n.id, "POST", undefined, 600); disk.hush(); await openFresh(d); } catch (e) { if (e.status === 401) return signedOut(); disk.say(problem(e), true); } },
    async download(n) { try { if (await own(`/download/${n.id}?name=${encodeURIComponent(n.name)}`, "POST")) disk.say("Сохранено"); } catch (e) { disk.say(problem(e), true); } },
    made(n) { const t = tabs.find((x) => x.cloud === n.id); if (t && !t.sheet?.dirty) fill(t, t); },
    go(url) { window.open(url); disk.say("Вход откроется в браузере. Потом вернитесь сюда."); },
    signedOut, signOut: async () => { state = await own("/logout", "POST"); signedOut(); },
  });
  // вкладка с прежней версией показала бы старое
  async function openFresh(d) { const t = tabs.find((x) => x.id === d.id); if (t && !t.sheet?.dirty) { show(t); return reload(t); } return open(d); }
  function signedOut() { state.signed = false; disk.stop(); draw(); }
  function draw() {
    const f = $("enter");
    f.hidden = state.signed;
    $("disk").hidden = !state.signed;
    if (state.signed || f.firstChild) return;
    const site = el("input"), mail = el("input"), pass = el("input"), sync = el("input"), keep = el("label"), ok = el("button", "d-main", "Войти"), err = el("p", "bad");
    for (const [i, type, name, auto] of [[site, "text", "Адрес сервера, например nota.example.com", "url"], [mail, "email", "Почта", "username"], [pass, "password", "Пароль", "current-password"]]) { i.type = type; i.placeholder = name; i.setAttribute("aria-label", name); i.autocomplete = auto; i.required = true; }
    site.value = state.site ?? "";
    site.spellcheck = false;
    const how = el("a", "", "Облако ставится на свой сервер. Как это сделать");
    how.href = "https://github.com/zeithub-team/zeithub.nota#readme";
    how.target = "_blank";
    sync.type = "checkbox";
    sync.checked = true;
    keep.append(sync, el("span", "", "Файлы, которые открываю здесь, отправлять в облако, в папку «Компьютер»"));
    f.append(brand(40), el("p", "", "Одни и те же файлы здесь, в телефоне и на сайте"), site, mail, pass, keep, ok, err, how);
    f.onsubmit = async (e) => {
      e.preventDefault();
      ok.disabled = true;
      err.textContent = "";
      try { state = await own("/login", "POST", { site: site.value, email: mail.value, password: pass.value, sync: sync.checked }); pass.value = ""; draw(); disk.start(state.user); }
      catch (x) { err.textContent = x.message; }
      ok.disabled = false;
    };
  }
  function account() {
    disk.account(disk.line(state.sync ? "check" : "x", state.sync ? "Открытые файлы уходят в облако" : "Открытые файлы остаются только здесь", async () => { await own("/sync/" + !state.sync, "POST"); state.sync = !state.sync; account(); }));
  }

  /** Перед показом: нет ли в облаке версии новее. */
  async function newer(tab) {
    if (!state.signed) return;
    let i;
    try { i = await own("/of/" + tab.id, "GET", undefined, 4); } catch { return; }
    if (!i) return;
    tab.cloud = i.id;
    if (i.newer && (i.cached || await fm.ask({ title: "Обновить файл на компьютере?", text: `${i.by} изменил его ${new Date(i.time).toLocaleString("ru", { day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" })} на другом устройстве.`, ok: "Обновить" })))
      try { await own("/pull/" + tab.id, "POST", undefined, 20); } catch { fm.say("Облако не ответило, поэтому открыта прежняя версия файла.", true); }
  }
  /** Запись облака для вкладки; если файла там ещё нет, сначала отправляет его. */
  async function nodeOf(tab) {
    if (!state.signed) { showCloud(); fm.say("Сначала войдите в облако."); return null; }
    try { tab.cloud = (await own("/add/" + tab.id, "POST")).id; await disk.refresh(); return disk.node(tab.cloud); }
    catch (e) { if (e.status === 401) signedOut(); fm.say(problem(e), true); return null; }
  }
  /** Правка на весь экран. Текст программа пишет на диск сама; Word, презентации и PDF уходят в облако, а оттуда обновляют файл здесь. */
  function edit(tab) {
    let saved = false, save;
    const kind = editor.can(tab.name);
    (async () => {
      let after = async () => {};
      if (kind === "text") save = async (blob) => ({ text: (await net("/api/save/" + tab.id, "POST", blob, "")).note });
      else if (state.signed) {
        const n = await nodeOf(tab);
        if (!n) return;
        save = disk.saver(n);
        after = () => own("/pull/" + tab.id, "POST");
      } else save = async (blob, name) => {
        const r = await net("/api/save-as?name=" + encodeURIComponent(name), "POST", blob, "");
        return r && { text: "Сохранено в отдельный файл. Чтобы правки шли в тот же файл, войдите в облако." };
      };
      const r = await fetch("/file/" + tab.id);
      if (!r.ok) return fm.say("Файл перемещён или занят.", true);
      editor.open({ name: tab.name, file: new File([await r.blob()], tab.name), host: $("view"), author: state.user?.name, say: fm.say, mark: dirtyChanged,
        async save(...a) { const r = await save(...a); if (r !== null) saved = true; return r; },
        async closed() { if (!saved) return; try { await after(); } catch (e) { fm.say(problem(e), true); } reload(tab); } });
    })();
  }
  /** Кнопки справа для открытого файла. */
  function tools(tab) {
    if (inCloud && state.signed) return [["user", "Аккаунт", "Аккаунт и диски", account]];
    if (!tab?.id) return [];
    return [
      ...(!tab.sheet && !["sheet", null].includes(editor.can(tab.name)) ? [["pencil", "Править", "Изменить файл", () => edit(tab)]] : []),
      ["link", "Доступ", "Поделиться ссылкой", async () => { const n = await nodeOf(tab); if (n) disk.shareLink(n); }],
      ["message-square", "Обсудить", "Комментарии", async () => { const q = chosenText(), n = await nodeOf(tab); if (n) disk.notes(n, q); }],
    ];
  }
  return {
    disk, newer, tools, shown() { draw(); if (state.signed) disk.me ? disk.refresh() : disk.start(state.user); drawRail(); },
    async init() { try { state = await own("/state"); if (state.signed) disk.start(state.user); } catch { /* откроется без облака */ } },
  };
})();
cloud.init().then(start);
