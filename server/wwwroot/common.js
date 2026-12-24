const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};
const icon = (name, px = 20) => {
  const ns = "http://www.w3.org/2000/svg", s = document.createElementNS(ns, "svg"), u = document.createElementNS(ns, "use");
  s.setAttribute("width", px);
  s.setAttribute("height", px);
  s.setAttribute("aria-hidden", "true");
  s.style.fill = "none";
  u.setAttribute("href", "/icons.svg#" + name);
  s.append(u);
  return s;
};
const size = (n) => {
  const u = ["Б", "КБ", "МБ", "ГБ"];
  let i = 0;
  while (n >= 1024 && i < 3) { n /= 1024; i++; }
  return n.toLocaleString("ru", { maximumFractionDigits: n < 10 && i ? 1 : 0 }) + " " + u[i];
};
const day = (t) => new Date(t).toLocaleString("ru", { day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" });
async function call(path, method = "GET", body, headers = {}) {
  let r;
  try { r = await fetch(path, { method, ...(body && !(body instanceof Blob) ? { body: JSON.stringify(body), headers: { ...headers, "Content-Type": "application/json" } } : { body, headers }) }); }
  catch { throw new Error("Нет связи с сервером."); }
  if (r.ok) return r;
  let text;
  try { text = (await r.json()).error; } catch { /* не наш ответ */ }
  throw Object.assign(new Error(text ?? "Сервер ответил ошибкой " + r.status + "."), { status: r.status });
}
