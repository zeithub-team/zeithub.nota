const THEMES = [["emerald", "Emerald"], ["ocean", "Ocean"], ["violet", "Violet"], ["amber", "Amber"], ["light", "Light"], ["dracula", "Dracula"], ["nord", "Nord"], ["tokyo", "Tokyo Night"], ["onedark", "One Dark"], ["gruvbox", "Gruvbox"], ["catppuccin", "Catppuccin"], ["solarized", "Solarized Dark"], ["solarized-light", "Solarized Light"]];
const tabs = [], dirtyChanged = () => tabs.some((t) => t.sheet?.dirty) && editor.changed(); // нужны редактору таблиц
const net = async (path, method, body) => { const r = await call("/api" + path, method, body); return r.status === 204 ? null : JSON.parse(await r.text() || "null"); };
const getFile = async (n) => new File([await (await call("/api/disk/file/" + n.id)).blob()], n.name);
for (const [id, name] of [["back", "arrow-left"], ["prev", "chevron-up"], ["next", "chevron-down"], ["endfind", "x"]]) $(id).append(icon(name, 22));

let turn = 0, current = null;
const disk = createDisk({
  root: $("disk"), site: location.origin, net, file: getFile,
  open: openNode,
  made(n) { if (current?.id === n.id || !$("viewer").hidden) current = n; },
  async download(n) {
    try { const a = el("a"); a.href = URL.createObjectURL(await getFile(n)); a.download = n.name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 60000); }
    catch (e) { disk.say(e.message, true); }
  },
  share: navigator.share && !matchMedia("(pointer: fine)").matches ? (d) => navigator.share(d).catch(() => {}) : null,
  go(url) { location.href = url; },
  signedOut, signOut: async () => { try { await net("/logout", "POST"); } catch { /* сеанс уже закрыт */ } signedOut(); },
});

async function openNode(n) {
  const me = ++turn;
  current = n;
  $("desk").hidden = true;
  $("viewer").hidden = false;
  document.body.classList.add("viewing");
  $("title").replaceChildren(el("b", "", n.name));
  $("stage").replaceChildren(el("div", "msg", "Открываю…"));
  if (history.state !== "file") history.pushState("file", "");
  let file;
  try { file = await getFile(n); }
  catch (e) { if (e.status === 401) return signedOut(); if (me === turn) $("stage").replaceChildren(el("div", "msg", e.message)); return; }
  if (me !== turn) return;
  await viewer.open(file, {
    action: { icon: "ellipsis-vertical", label: "Действия", run: () => disk.menu(disk.node(current.id) ?? current) },
    extra: (tab) => tab.file !== file ? [] : [
      editor.can(n.name) && { icon: "pencil", label: "Править", run: () => change(file) },
      { icon: "message-square", label: "Комментарии", run: () => disk.notes(current, chosenText()) },
      matchMedia("(pointer: fine)").matches && { icon: "printer", label: "Печать", run: () => print() },
    ].filter(Boolean),
  });
}
function change(file) {
  let saved = false;
  const save = disk.saver(disk.node(current.id) ?? current);
  editor.open({ name: current.name, file, say: disk.say, author: disk.me?.name, save: async (...a) => { const r = await save(...a); saved = true; return r; }, closed: () => { if (saved) openNode(current); } });
}
function closeFile() {
  turn++;
  current = null;
  viewer.close();
  document.body.classList.remove("viewing", "dark");
  $("viewer").hidden = true;
  $("desk").hidden = false;
  disk.refresh();
}
$("back").onclick = () => { if (!viewer.back()) history.back(); };
addEventListener("popstate", () => {
  if ($("viewer").hidden) return;
  if (editor.active) { editor.close(); if (editor.active) return history.pushState("file", ""); }
  closeFile();
});
addEventListener("beforeunload", (e) => { if (editor.dirty) e.preventDefault(); });

// ---- вход ----
function signedOut() {
  if (!$("viewer").hidden) closeFile();
  disk.stop();
  $("desk").hidden = true;
  $("gate").hidden = false;
}
function signedIn(user) {
  $("gate").hidden = true;
  $("desk").hidden = false;
  $("who").textContent = user.name[0];
  disk.start(user);
}
$("login").onsubmit = async (e) => {
  e.preventDefault();
  const err = $("login").querySelector(".err"), b = $("login").querySelector("button");
  err.textContent = "";
  b.disabled = true;
  try { const u = await net("/login", "POST", { email: $("email").value, password: $("password").value }); $("password").value = ""; signedIn(u); }
  catch (x) { err.textContent = x.message; }
  b.disabled = false;
};
$("who").onclick = () => disk.account(disk.line("palette", "Цвета", themes));

// ---- цвета ----
const paint = (t) => { document.documentElement.dataset.theme = t; document.querySelector("meta[name=theme-color]").content = getComputedStyle(document.body).getPropertyValue("--bg-primary").trim(); };
function themes() {
  const g = el("div", "themes d-scroll");
  g.append(...THEMES.map(([id, name]) => {
    const b = el("button", id === document.documentElement.dataset.theme ? "on" : ""), i = el("i");
    i.dataset.theme = id;
    b.append(i, el("span", "", name));
    b.onclick = () => { try { localStorage.setItem("theme", id); } catch { /* закрыто */ } paint(id); for (const x of g.children) x.classList.toggle("on", x === b); };
    return b;
  }));
  disk.sheet("Цвета", g);
}
let theme;
try { theme = localStorage.getItem("theme"); } catch { /* закрыто */ }
paint(THEMES.some(([id]) => id === theme) ? theme : "emerald");

// ---- перетаскивание ----
const loose = (e) => disk.me && $("viewer").hidden && !editor.active && e.dataTransfer.types.includes("Files");
addEventListener("dragover", (e) => { e.preventDefault(); if (loose(e)) $("drop").hidden = false; });
addEventListener("dragleave", (e) => { if (!e.relatedTarget) $("drop").hidden = true; });
addEventListener("drop", (e) => { e.preventDefault(); $("drop").hidden = true; if (loose(e)) disk.upload([...e.dataTransfer.files]); });

(async () => { try { signedIn(await net("/me")); } catch (e) { signedOut(); if (e.status !== 401) $("login").querySelector(".err").textContent = e.message; } })();
