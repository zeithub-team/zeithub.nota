// Страница получателя: пароль, просмотр и, если разрешили, комментарии и правка.
const id = location.pathname.split("/").pop(), err = document.querySelector(".err");
const tabs = [], dirtyChanged = () => tabs.some((t) => t.sheet?.dirty) && editor.changed();
let info, pass, file;
const guest = (path, method, body) => call(`/api/open/${id}${path}`, method, body, { "X-Pass": pass });
const json = async (...a) => JSON.parse(await (await guest(...a)).text() || "null");

(async () => {
  try { const i = await (await call("/api/open/" + id)).json(); $("about").textContent = `Доступен до ${day(i.expires)}. Введите пароль, который вам прислали.`; }
  catch (e) { $("about").textContent = ""; err.textContent = e.message; return; }
  $("password").hidden = $("go").hidden = false;
  $("password").focus();
})();

$("ask").onsubmit = async (e) => {
  e.preventDefault();
  err.textContent = "";
  $("go").disabled = true;
  $("go").textContent = "Открываю…";
  try {
    info = await (await call("/api/open/" + id, "POST", { password: $("password").value })).json();
    pass = info.pass;
    $("password").value = "";
    await load();
    $("gate").hidden = true;
    $("viewer").hidden = false;
    document.title = info.name + " · zeithub.nota";
    await show();
  } catch (x) { err.textContent = x.message; }
  $("go").disabled = false;
  $("go").textContent = "Открыть";
};
async function load() { const r = await guest("/file"); info.rev = +r.headers.get("X-Rev"); file = new File([await r.blob()], info.name); }

const ui = popups();
const show = () => viewer.open(file, {
  action: info.mode === "view" ? null : { icon: "download", label: "Скачать", run: download },
  extra: (t) => t.file !== file ? [] : [
    info.mode === "edit" && editor.can(info.name) && { icon: "pencil", label: "Править", run: change },
    info.mode === "edit" && { icon: "upload", label: "Загрузить новую версию", run: replace },
    info.mode !== "view" && { icon: "message-square", label: "Комментарии", run: () => notes(chosenText()) },
  ].filter(Boolean),
});
function download() { const a = el("a"); a.href = URL.createObjectURL(file); a.download = info.name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 60000); }

// имя получатель вводит один раз
const saved = { get() { try { return localStorage.getItem("nota-guest") ?? ""; } catch { return ""; } }, set(v) { try { localStorage.setItem("nota-guest", v); } catch { /* закрыто */ } } };
async function store(blob) {
  let r;
  try { r = await json(`/file?rev=${info.rev}&name=${encodeURIComponent(saved.get())}`, "PUT", blob); }
  catch (e) { if (e.status === 409) e.message = "Файл уже изменил кто-то другой. Скопируйте свои правки, закройте и откройте файл заново."; throw e; }
  info.rev = r.rev;
  file = new File([blob], info.name);
}
async function name() {
  if (saved.get()) return true;
  const v = await ui.ask({ title: "Как вас зовут?", text: "Имя увидит владелец файла.", value: "", ok: "Продолжить" });
  if (!v) return false;
  saved.set(v);
  return true;
}
async function change() {
  if (!await name()) return;
  let changed = false;
  editor.open({ name: info.name, file, say: ui.say, author: saved.get(), closed: () => { if (changed) show(); }, save: async (blob, _, copy) => {
    if (copy) throw Object.assign(new Error("В файле есть то, что здесь сохранить нельзя. Скачайте его, исправьте в Excel и загрузите новую версию."), { status: 1 });
    await store(blob);
    changed = true;
  } });
}
async function replace() {
  if (!await name()) return;
  const p = el("input");
  p.type = "file";
  p.accept = info.name.includes(".") ? info.name.slice(info.name.lastIndexOf(".")) : "";
  p.onchange = async () => { if (!p.files[0]) return; ui.say("Загружаю…", false, true); try { await store(p.files[0]); ui.say("Новая версия загружена"); show(); } catch (e) { ui.say(e.message, true); } };
  p.click();
}
async function notes(quote) {
  if (!await name()) return;
  notesPanel({ sheet: ui.sheet, say: ui.say, quote, list: () => json("/notes"), add: (b) => json("/notes", "POST", { ...b, name: saved.get() }) });
}

for (const [i, n] of [["prev", "chevron-up"], ["next", "chevron-down"], ["endfind", "x"], ["back", "arrow-left"]]) $(i).append(icon(n, 22));
$("back").onclick = () => { if (!viewer.back()) { viewer.close(); $("viewer").hidden = true; $("gate").hidden = false; $("password").hidden = $("go").hidden = false; } };
addEventListener("beforeunload", (e) => { if (editor.dirty) e.preventDefault(); });
