// Экран просмотра для сайта и телефона: шапка, кнопки снизу, поиск, содержание, страницы.
const viewer = (() => {
  let tab = null, stack = [], hits = [], hit = -1;
  const h = () => $("tools"), scroller = () => tab?.zoomed?.classList.contains("grid") ? tab.zoomed : tab?.view;

  /** opts: { action: { icon, label, run }, close() } */
  async function open(file, opts, meta) {
    const me = { view: el("div", "doc"), file, opts, zoom: 1, name: file.name };
    me.inside = (f) => { stack.push(tab); open(f, opts); };
    show(me);
    me.view.append(el("div", "msg", "Открываю…"));
    try { await render(me, { file, name: file.name }); }
    catch (e) {
      if (!e.userText) console.error(e);
      me.view.className = "doc";
      me.zoomed = me.toc = me.pages = null;
      me.tools = [];
      const m = el("div", "msg");
      m.append(el("b", "", file.name), el("p", "", e.userText ?? "Не удалось открыть файл. Возможно, он повреждён или защищён паролем."));
      me.view.replaceChildren(m);
    }
    pinch(me);
    if (tab === me) draw();
  }
  function show(me) {
    if (tab && tab !== me && !stack.includes(tab)) drop(tab);
    tab = me;
    $("stage").replaceChildren(me.view);
    $("title").replaceChildren(el("b", "", me.name), el("span", "", [me.name.includes(".") && me.name.split(".").pop().toUpperCase(), me.file && bytesText(me.file.size)].filter(Boolean).join(" · ")));
    closeFind();
    draw();
    me.view.addEventListener("scroll", moved, { capture: true, passive: true });
  }
  const drop = (t) => { if (t.url) URL.revokeObjectURL(t.url); };
  /** true, если закрыли что-то внутри экрана */
  function back() {
    if ($("panel").open) { $("panel").close(); return true; }
    if (!$("find").hidden) { closeFind(); return true; }
    if (stack.length) { const p = stack.pop(); show(p); return true; }
    return false;
  }
  function close() {
    if (tab) drop(tab);
    stack.forEach(drop);
    stack = [];
    tab = null;
    closeFind();
    $("stage").replaceChildren();
    h().hidden = $("counter").hidden = true;
  }

  // ---- кнопки снизу ----
  function draw() {
    document.body.classList.toggle("dark", !!tab?.dark);
    const list = [], textual = tab.zoomed && !tab.pages, a = tab.opts.action;
    $("act").hidden = !a;
    if (a) {
      $("act").replaceChildren(icon(a.icon, 22));
      $("act").setAttribute("aria-label", a.label);
      $("act").onclick = () => a.run(tab);
    }
    for (const x of tab.opts.extra?.(tab) ?? []) list.push([x.icon, x.label, x.run]);
    if (tab.toc) list.push(["table-of-contents", "Содержание", contentsPanel]);
    if (textual) list.push(["search", "Найти", openFind]);
    for (const t of tab.tools ?? []) list.push([t.icon, t.label, async () => { await t.run(); draw(); }, t.on]);
    if (tab.zoomed && !tab.zoomed.classList.contains("files")) list.push(["minus", "Мельче", () => zoom(-1)], ["plus", "Крупнее", () => zoom(1)]);
    h().replaceChildren(...list.map(([ic, label, run, on]) => {
      const b = el("button", on ? "on" : "");
      b.append(icon(ic, 21));
      b.title = label;
      b.setAttribute("aria-label", label);
      if (on != null) b.setAttribute("aria-pressed", on);
      b.onclick = run;
      return b;
    }));
    h().hidden = !list.length;
    h().classList.remove("away");
    tab.view.style.setProperty("--under", list.length ? "84px" : "0");
    h().classList.toggle("high", !!tab.view.querySelector(".sheets:not([hidden])"));
    count();
  }
  const zoom = (d) => { applyZoom(tab, Math.round((tab.zoom * (d > 0 ? 1.15 : 1 / 1.15)) * 100) / 100); tab.crisp?.(); };
  let was = 0;
  function moved(e) {
    const s = e.target;
    if (s !== scroller()) return;
    const y = s.scrollTop, end = y + s.clientHeight > s.scrollHeight - 40;
    if (Math.abs(y - was) > 6) { h().classList.toggle("away", y > was && y > 60 && !end); was = y; }
    count();
  }

  // ---- номер страницы ----
  function count() {
    const c = $("counter"), p = tab?.pages;
    c.hidden = !p || p.count < 2;
    if (c.hidden) return;
    const mid = tab.view.getBoundingClientRect().top + tab.view.clientHeight / 4, i = [...p.items()].findIndex((n) => n.getBoundingClientRect().bottom > mid);
    c.textContent = `${i < 0 ? p.count : i + 1} из ${p.count}`;
  }
  $("counter").onclick = () => {
    const p = tab.pages, word = p.word ?? "Страница";
    panel(word === "Слайд" ? "Слайды" : "Страницы", [...p.items()].map((n, i) => ({ text: `${word} ${i + 1}`, go: () => n.scrollIntoView({ block: "start" }) })), $("counter").textContent.split(" ")[0] - 1);
  };
  const contentsPanel = () => panel("Содержание", tab.toc);
  function panel(title, items, now = -1) {
    const d = $("panel"), box = el("div", "items");
    items.forEach((t, i) => {
      const b = el("button", i === now ? "on" : "", t.text);
      b.style.paddingLeft = 16 + (t.deep ?? 0) * 18 + "px";
      b.onclick = () => { d.close(); t.go(); };
      box.append(b);
    });
    d.replaceChildren(el("h2", "", title), box);
    d.showModal();
    box.querySelector(".on")?.scrollIntoView({ block: "center" });
  }
  $("panel").onclick = (e) => { if (e.target === $("panel")) $("panel").close(); };

  // ---- поиск ----
  function openFind() { $("find").hidden = false; h().hidden = true; $("q").focus(); $("q").select(); search(); }
  function search() {
    hits = [];
    hit = -1;
    CSS.highlights?.clear();
    const q = $("q").value.toLowerCase();
    if (q && CSS.highlights) {
      const walk = document.createTreeWalker(tab.zoomed, NodeFilter.SHOW_TEXT);
      while (walk.nextNode() && hits.length < 3000) {
        const text = walk.currentNode.data.toLowerCase();
        for (let i = text.indexOf(q); i >= 0; i = text.indexOf(q, i + q.length)) { const r = new Range(); r.setStart(walk.currentNode, i); r.setEnd(walk.currentNode, i + q.length); hits.push(r); }
      }
      CSS.highlights.set("found", new Highlight(...hits));
    }
    step(1);
  }
  function step(d) {
    $("hits").textContent = $("q").value ? "нет" : "";
    if (!hits.length) return;
    hit = (hit + d + hits.length) % hits.length;
    const now = new Highlight(hits[hit]);
    now.priority = 1;
    CSS.highlights.set("current", now);
    hits[hit].startContainer.parentElement.scrollIntoView({ block: "center", inline: "nearest" });
    $("hits").textContent = `${hit + 1}/${hits.length}`;
  }
  $("q").oninput = search;
  $("find").onsubmit = (e) => { e.preventDefault(); step(1); };
  $("prev").onclick = () => step(-1);
  $("endfind").onclick = () => closeFind();
  return { open, close, back, get tab() { return tab; }, endFind() { hits = []; CSS.highlights?.clear(); $("find").hidden = true; if (tab?.tools || tab?.zoomed) h().hidden = false; } };
})();
function closeFind() { if (typeof viewer !== "undefined") viewer.endFind(); }
