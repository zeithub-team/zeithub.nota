using System.Net.Http.Headers;
using System.Security.Cryptography;

const long MaxFile = 95L * 1024 * 1024; // Cloudflare пропускает запросы до 100 МБ
const string App = "Bearer ";

var data = Environment.GetEnvironmentVariable("NOTA_DATA") ?? "/data";
if (args is ["add-user", .. var emails])
{
    if (emails.Length == 0 || emails.Any(e => !System.Net.Mail.MailAddress.TryCreate(e, out var _))) { Console.Error.WriteLine("Укажите почту: add-user name@example.com"); return 1; }
    foreach (var e in emails) Console.WriteLine($"{e}   {new Accounts(data).Add(e)}");
    return 0;
}

if (args is ["check"])
{
    // записать, прочитать и удалить пробный объект: сразу видно, подошли ли ключи R2
    try
    {
        var store = Blobs.From(data, Environment.GetEnvironmentVariable);
        var probe = NewKey();
        await store.Put(probe, new MemoryStream([1, 2, 3]), 3, default);
        using (var got = await store.Get(probe, default)) if ((await got.Content.ReadAsByteArrayAsync()).Length != 3) throw new IOException("прочиталось не то, что записали");
        await store.Delete(probe);
        Console.WriteLine($"Хранилище работает: {store.Place}.");
        return 0;
    }
    catch (Exception e) { Console.Error.WriteLine("Хранилище не приняло ключи: " + e.Message); return 1; }
}

var builder = WebApplication.CreateSlimBuilder(args);
var env = builder.Configuration;
string Need(string name) => env[name] is { Length: > 0 } v ? v : throw new InvalidOperationException($"Не задана переменная {name}");

var origin = Need("NOTA_URL").TrimEnd('/');
var quota = (long)(double.Parse(env["NOTA_QUOTA_GB"] ?? "8", System.Globalization.CultureInfo.InvariantCulture) * 1024 * 1024 * 1024);
var secure = origin.StartsWith("https://");
var cookie = secure ? "__Host-nota" : "nota";

builder.WebHost.ConfigureKestrel(k => k.Limits.MaxRequestBodySize = MaxFile);
Directory.CreateDirectory(data);
var vault = new Vault(Path.Combine(data, "vault.key"));
builder.Services.AddSingleton(new Links(Path.Combine(data, "links"), vault.KeyFor("links")));
builder.Services.AddSingleton(new Accounts(data));
builder.Services.AddSingleton(new Disk(Path.Combine(data, "disk")));
builder.Services.AddSingleton(Blobs.From(data, n => env[n]));
builder.Services.AddSingleton(vault);
builder.Services.AddSingleton(new Mirrors(Path.Combine(data, "mirrors.json"), vault.KeyFor("mirrors"), new HttpClient { Timeout = TimeSpan.FromMinutes(10) }, env, origin));
builder.Services.AddHostedService<Cleaner>();
builder.Services.AddHostedService<MirrorWorker>();
var app = builder.Build();
var links = app.Services.GetRequiredService<Links>();
var accounts = app.Services.GetRequiredService<Accounts>();
var disk = app.Services.GetRequiredService<Disk>();
var mirrors = app.Services.GetRequiredService<Mirrors>();
var blobs = app.Services.GetRequiredService<Blobs>();
long reserved = 0; // место под загрузки, которые ещё идут
var taking = new SemaphoreSlim(2); // с чужих дисков берём не больше двух файлов сразу

static string NewKey() => Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(16));
static IResult Fail(int code, string text) => Results.Json(new { error = text }, statusCode: code);
// заголовку верим, только если владелец сервера назвал его сам: иначе ограничение попыток входа обходится подделкой
var ipHeader = env["NOTA_IP_HEADER"] ?? "";
string Ip(HttpContext c) => (ipHeader != "" ? c.Request.Headers[ipHeader].LastOrDefault()?.Split(',')[^1].Trim() : null) is { Length: > 0 } ip ? ip : c.Connection.RemoteIpAddress?.ToString() ?? "";
// у сайта ключ сеанса в cookie, у программ — в заголовке
string Token(HttpRequest r) => r.Headers.Authorization.ToString() is var a && a.StartsWith(App) ? a[App.Length..] : r.Cookies[cookie] ?? "";
void Remember(HttpContext c, string token) =>
    c.Response.Cookies.Append(cookie, token, new CookieOptions { HttpOnly = true, Secure = secure, SameSite = SameSiteMode.Strict, Path = "/", MaxAge = TimeSpan.FromDays(90) });
static object Profile(User u) => new { u.Email, u.Name, u.Fresh };

app.Use(async (ctx, next) =>
{
    var (req, h) = (ctx.Request, ctx.Response.Headers);
    h["Content-Security-Policy"] = "default-src 'none'; script-src 'self'; worker-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; " +
                                   "connect-src 'self'; media-src blob:; frame-src blob:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
    h["X-Content-Type-Options"] = "nosniff";
    h["Referrer-Policy"] = "no-referrer";
    h["X-Robots-Tag"] = "noindex, nofollow";
    h["Cache-Control"] = req.Path.StartsWithSegments("/vendor") || req.Path.StartsWithSegments("/sheet") || req.Path.StartsWithSegments("/office") ? "public, max-age=86400" : "no-store";
    if (secure) h["Strict-Transport-Security"] = "max-age=31536000";
    // Соседние поддомены для cookie «свои», поэтому изменения принимаем только со своей страницы.
    // Программы Origin не присылают и входят по заголовку, а чужая страница поставить его не может.
    var from = req.Headers.Origin.ToString();
    var program = from == "" && (req.Headers.Authorization.ToString().StartsWith(App) || req.Path == "/api/login");
    if (!HttpMethods.IsGet(req.Method) && !HttpMethods.IsHead(req.Method) && from != origin && !program)
    {
        ctx.Response.StatusCode = 403;
        return;
    }
    try { await next(); }
    catch (UserError e) when (!ctx.Response.HasStarted) { await Fail(e.Code, e.Message).ExecuteAsync(ctx); }
    catch (HttpRequestException e) when (!ctx.Response.HasStarted)
    {
        app.Logger.LogError(e, "Хранилище не ответило");
        await Fail(502, "Хранилище не ответило. Попробуйте ещё раз.").ExecuteAsync(ctx);
    }
    catch (IOException e) when (!ctx.Response.HasStarted && !ctx.RequestAborted.IsCancellationRequested)
    {
        app.Logger.LogError(e, "Диск сервера");
        await Fail(507, "Не получилось записать файл на сервере.").ExecuteAsync(ctx);
    }
    catch (OperationCanceledException) when (ctx.RequestAborted.IsCancellationRequested) { /* связь оборвалась */ }
});
app.UseDefaultFiles();
app.UseStaticFiles();

app.MapGet("/health", () => "ok");
app.MapGet("/f/{id}", (IWebHostEnvironment e) => Results.File(Path.Combine(e.WebRootPath, "open.html"), "text/html; charset=utf-8"));

// ---- вход ----
app.MapPost("/api/login", async (HttpContext ctx, LoginBody b) =>
{
    var (token, user) = await accounts.Enter(b.Email ?? "", b.Password ?? "", Ip(ctx));
    if (token == "") return Fail(429, "Слишком много попыток. Подождите 15 минут.");
    if (token == null || user == null) return Fail(403, "Почта или пароль не подошли.");
    if (b.App) return Results.Ok(new { token, user = Profile(user) });
    Remember(ctx, token);
    return Results.Ok(Profile(user));
});
app.MapPost("/api/logout", (HttpContext ctx) =>
{
    accounts.Leave(Token(ctx.Request));
    ctx.Response.Cookies.Delete(cookie, new CookieOptions { Secure = secure, Path = "/" });
});

// ---- только для вошедших ----
var own = app.MapGroup("/api").AddEndpointFilter(async (c, next) =>
{
    if (accounts.Who(Token(c.HttpContext.Request)) is not { } u) return Fail(401, "Войдите.");
    c.HttpContext.Items["user"] = u;
    return await next(c);
});
static User Me(HttpContext c) => (User)c.Items["user"]!;

own.MapGet("/me", (HttpContext c) => Profile(Me(c)));
own.MapPost("/password", async (HttpContext c, PasswordBody b) =>
{
    if (b.New is not { Length: >= 10 and <= 200 }) return Fail(400, "Новый пароль должен быть от 10 символов.");
    if (await accounts.Change(Me(c), b.Old ?? "", b.New, Ip(c)) is not { } token) return Fail(403, "Текущий пароль не подошёл.");
    if (c.Request.Headers.Authorization.Count > 0) return Results.Ok(new { token });
    Remember(c, token);
    return Results.Ok(new { });
});

/// Шифрует тело запроса, кладёт в R2 и отдаёт ключ; место на это время занято.
async Task<IResult> Upload(HttpContext c, Func<string, long, Task<object>> done)
{
    if (c.Request.ContentLength is not { } size || size > MaxFile) return Fail(400, "Файл больше 90 МБ.");
    return Results.Ok(await Keep(c.Request.Body, size, done, c.RequestAborted));
}
async Task<object> Keep(Stream body, long size, Func<string, long, Task<object>> done, CancellationToken stop)
{
    try
    {
        if (disk.Used + Interlocked.Add(ref reserved, size) > quota) throw new UserError("Место закончилось. Очистите корзину.", 507);
        var key = NewKey();
        await blobs.Put(key, vault.Seal(key, body, size), Vault.SealedLength(size), stop);
        try { return await done(key, size); }
        catch { await Forget([key]); throw; }
    }
    finally { Interlocked.Add(ref reserved, -size); }
}
async Task<IResult> Send(HttpContext c, string key, long size, string name, int rev)
{
    var res = await blobs.Get(key, c.RequestAborted);
    c.Response.RegisterForDispose(res);
    c.Response.ContentLength = size;
    // сам по себе файл страницей не откроется: только скачивание
    c.Response.Headers.ContentDisposition = new ContentDispositionHeaderValue("attachment") { FileNameStar = name }.ToString();
    c.Response.Headers["X-Rev"] = rev.ToString();
    return Results.Stream(vault.Open(key, await res.Content.ReadAsStreamAsync(c.RequestAborted), size), "application/octet-stream");
}
async Task Forget(IEnumerable<string> keys)
{
    foreach (var k in keys)
        try { await blobs.Delete(k); }
        catch (Exception e) when (e is HttpRequestException or TaskCanceledException or IOException) { app.Logger.LogWarning(e, "В хранилище остался лишний объект {Key}", k); }
}

// ---- диск ----
own.MapGet("/disk", (HttpContext c, string? tag) => disk.List(Me(c), tag) is { } l
    ? Results.Ok(new { l.Tag, l.Items, used = disk.Used, quota }) : Results.NoContent());
own.MapPost("/disk/folder", (HttpContext c, FolderBody b) => disk.MakeDir(Me(c), b.Space ?? "", b.Parent ?? "", b.Name ?? "", b.Reuse));
own.MapPost("/disk/file", (HttpContext c, string space, string? parent, string name) =>
{
    disk.CanAdd(Me(c), space, parent ?? "", name);
    return Upload(c, (key, size) => Task.FromResult<object>(disk.Add(Me(c), space, parent ?? "", name, key, size)));
});
own.MapPut("/disk/file/{id}", (HttpContext c, string id, int rev) =>
{
    disk.CanReplace(Me(c), id, rev);
    return Upload(c, async (key, size) =>
    {
        var (view, old) = disk.Replace(Me(c), id, rev, key, size, Me(c).Name);
        await Forget(old);
        return view;
    });
});
own.MapGet("/disk/file/{id}", (HttpContext c, string id, int? rev) =>
{
    var n = disk.File(Me(c), id);
    if (rev is null || rev == n.Rev) return Send(c, n.Key, n.Size, n.Name, n.Rev);
    var o = n.Olds.Find(x => x.Rev == rev) ?? throw new UserError("Этой версии уже нет.", 404);
    return Send(c, o.Key, o.Size, n.Name, o.Rev);
});
own.MapGet("/disk/versions/{id}", (HttpContext c, string id) => disk.File(Me(c), id).Olds.Select(o => new { o.Rev, o.Size, o.Time, o.By }));
own.MapPost("/disk/restore/{id}", (HttpContext c, string id, int rev) => disk.Restore(Me(c), id, rev));
own.MapGet("/disk/notes/{id}", (HttpContext c, string id) => disk.Notes(Me(c), id));
own.MapPost("/disk/notes/{id}", (HttpContext c, string id, NoteBody b) => disk.Say(Me(c), id, Me(c).Name, b.Text, b.Quote));
own.MapDelete("/disk/notes/{id}/{note}", (HttpContext c, string id, string note) => disk.Unsay(Me(c), id, note));
own.MapPost("/disk/node/{id}", (HttpContext c, string id, EditBody b) => disk.Edit(Me(c), id, b.Name, b.Space, b.Parent, b.Trashed));
own.MapDelete("/disk/node/{id}", async (HttpContext c, string id) => { await Forget(disk.Purge(Me(c), id)); return Results.Ok(new { }); });

// ---- ссылки ----
own.MapGet("/links", (HttpContext c) => links.All.Where(l => l.InTime && !l.Spent && l.Owner == Me(c).Id).OrderByDescending(l => l.Created)
    .Select(l => (l, n: disk.Linked(Me(c), l.Node))).Where(x => x.n != null)
    .Select(x => new { x.l.Id, x.l.Node, x.n!.Name, x.l.Mode, x.l.Expires, x.l.MaxOpens, x.l.Opens }));
own.MapPost("/links", (HttpContext c, LinkBody b) =>
{
    if (b.Password is not { Length: >= 6 and <= 200 }) return Fail(400, "Нужен пароль от 6 символов.");
    if (b.Days is < 1 or > 30 || b.Opens is < 0 or > 1000 || !Links.Modes.Contains(b.Mode)) return Fail(400, "Неверные параметры ссылки.");
    if (disk.Linked(Me(c), b.Node ?? "") == null) return Fail(404, "Файл не найден.");
    var (now, salt) = (DateTimeOffset.UtcNow, Passwords.Salt());
    var l = new Link { Id = NewKey(), Owner = Me(c).Id, Node = b.Node!, Mode = b.Mode!, Salt = salt, Hash = Passwords.Derive(b.Password, salt), Created = now, Expires = now.AddDays(b.Days), MaxOpens = b.Opens };
    links.Save(l);
    return Results.Ok(new { l.Id, url = $"{origin}/f/{l.Id}" });
});
own.MapDelete("/links/{id}", (HttpContext c, string id) =>
{
    if (links.All.Any(l => l.Id == id && l.Owner == Me(c).Id)) links.Forget(id);
});

// ---- Google Диск и Яндекс Диск ----
own.MapGet("/mirrors", (HttpContext c) => new { ready = mirrors.Ready, list = mirrors.Of(Me(c).Id).Select(m => new { m.Id, m.Kind, m.Name, m.Auto, m.Error, m.Synced, m.Reads, files = m.Files.Count }) });
own.MapPost("/mirrors/connect/{kind}", (HttpContext c, string kind) => new { url = mirrors.Connect(Me(c), kind) });
own.MapPost("/mirrors/{id}/{on:bool}", (HttpContext c, string id, bool on) => mirrors.SetAuto(Me(c), id, on));
own.MapDelete("/mirrors/{id}", (HttpContext c, string id) => mirrors.Remove(Me(c), id));
own.MapGet("/mirrors/{id}/look", (HttpContext c, string id, string? at) => mirrors.Look(Me(c), id, at ?? ""));
// берёт файл с диска к себе в папку «Google Диск» или «Яндекс Диск»; второй раз отдаёт ту же копию, если там ничего не меняли
own.MapPost("/mirrors/{id}/take", async (HttpContext c, string id, TakeBody b) =>
{
    var (me, file) = (Me(c), b.File ?? "");
    await taking.WaitAsync(c.RequestAborted);
    try
    {
        var (name, stamp, was, load) = await mirrors.Find(me, id, file);
        var have = was == null ? null : disk.Seen(me, was.Node);
        if (have != null && was!.Stamp == stamp) return Results.Ok(have);
        using var res = await load();
        var body = await res.Content.ReadAsStreamAsync(c.RequestAborted);
        if (res.Content.Headers.ContentLength is not { } size)
        {
            // документы Google приходят без размера, но не больше 10 МБ
            var all = new MemoryStream();
            var part = new byte[81920];
            for (int n; (n = await body.ReadAsync(part, c.RequestAborted)) > 0;) { all.Write(part, 0, n); if (all.Length > 32 * 1024 * 1024) return Fail(400, "Файл слишком большой."); }
            all.Position = 0;
            (body, size) = (all, all.Length);
        }
        if (size > MaxFile) return Fail(400, "Файл больше 90 МБ. Откройте его на самом диске.");
        var kind = mirrors.Of(me.Id).Find(m => m.Id == id)?.Kind == "google" ? "Google Диск" : "Яндекс Диск";
        var view = (View)await Keep(body, size, async (key, s) =>
        {
            // там новая версия, а нашу копию не трогали: обновляем её, прежняя останется в версиях
            if (have != null && have.Rev == was!.Rev) { var (v, old) = disk.Replace(me, have.Id, have.Rev, key, s, me.Name); await Forget(old); return v; }
            return disk.Add(me, "my", disk.MakeDir(me, "my", "", kind, true).Id, name, key, s);
        }, c.RequestAborted);
        mirrors.Took(me, id, file, new(view.Id, view.Rev, stamp));
        return Results.Ok(view);
    }
    finally { taking.Release(); }
});
app.MapGet("/oauth/{kind}", async (string kind, string? state, string? code) =>
{
    string title = "Диск подключён", text = "Его файлы теперь в разделе «Диски». Эту страницу можно закрыть.";
    if (string.IsNullOrEmpty(code)) (title, text) = ("Диск не подключён", "Вы отменили вход. Можно попробовать ещё раз в zeithub.nota.");
    else try { await mirrors.Finish(kind, state ?? "", code); }
        catch (Exception e) when (e is UserError or HttpRequestException or Mirrors.Remote) { (title, text) = ("Диск не подключён", e is UserError ? e.Message : "Диск не ответил. Попробуйте ещё раз."); }
    return Results.Content($"<!doctype html><html lang=ru><meta charset=utf-8><meta name=viewport content='width=device-width'><title>{title}</title><link rel=stylesheet href=/themes.css><link rel=stylesheet href=/server.css><body><main class=gate><form><img src=/icon.svg alt='' width=72 height=72><h1>{title}</h1><p>{text}</p><a class='button main' href=/>Открыть zeithub.nota</a></form></main>", "text/html; charset=utf-8");
});

// ---- получатель ссылки ----
const string Gone = "Ссылка не работает: срок истёк, лимит исчерпан или её отключили.";
app.MapGet("/api/open/{id}", (string id) => links.Find(id) is { Spent: false } l ? Results.Ok(new { l.Expires }) : Fail(404, Gone));
app.MapPost("/api/open/{id}", async (string id, OpenBody b) =>
{
    if (links.Find(id) is not { Spent: false } l || accounts.ById(l.Owner) is not { } owner || disk.Linked(owner, l.Node) is not { } n) return Fail(404, Gone);
    if (links.Tired(id)) return Fail(429, "Слишком много попыток. Подождите минуту.");
    if (await links.Enter(l, b.Password ?? "") is not { } pass) return Fail(403, "Неверный пароль.");
    return Results.Ok(new { pass, n.Name, n.Size, n.Rev, l.Mode, l.Expires, from = owner.Name });
});
// дальше страница показывает пропуск в заголовке
var guest = app.MapGroup("/api/open/{id}").AddEndpointFilter(async (c, next) =>
{
    var http = c.HttpContext;
    if (links.Check((string)http.Request.RouteValues["id"]!, http.Request.Headers["X-Pass"].ToString()) is not { } l
        || accounts.ById(l.Owner) is not { } owner || disk.Linked(owner, l.Node) is null) return Fail(410, Gone);
    http.Items["user"] = owner;
    http.Items["link"] = l;
    return await next(c);
});
static Link At(HttpContext c, params string[] modes) => (Link)c.Items["link"]! is var l && (modes.Length == 0 || modes.Contains(l.Mode)) ? l : throw new UserError("По этой ссылке так нельзя.", 403);
static string Guest(string? name) => (name ?? "").Trim() is { Length: > 0 } n ? (n.Length > 40 ? n[..40] : n) + " (по ссылке)" : "Гость (по ссылке)";
guest.MapGet("/file", (HttpContext c, string id) => { var n = disk.File(Me(c), At(c).Node); return Send(c, n.Key, n.Size, n.Name, n.Rev); });
guest.MapPut("/file", (HttpContext c, int rev, string? name) =>
{
    var id = At(c, "edit").Node;
    disk.CanReplace(Me(c), id, rev);
    return Upload(c, async (key, size) =>
    {
        var (view, old) = disk.Replace(Me(c), id, rev, key, size, Guest(name));
        await Forget(old);
        return new { view.Rev, view.Name };
    });
});
guest.MapGet("/notes", (HttpContext c) => disk.Notes(Me(c), At(c, "note", "edit").Node));
guest.MapPost("/notes", (HttpContext c, NoteBody b) => disk.Say(Me(c), At(c, "note", "edit").Node, Guest(b.Name), b.Text, b.Quote));
app.Run();
return 0;

record LoginBody(string? Email, string? Password, bool App);
record PasswordBody(string? Old, string? New);
record FolderBody(string? Space, string? Parent, string? Name, bool Reuse);
record EditBody(string? Name, string? Space, string? Parent, bool? Trashed);
record NoteBody(string? Text, string? Quote, string? Name);
record TakeBody(string? File);
record LinkBody(string? Node, string? Mode, string? Password, int Days, int Opens);
record OpenBody(string? Password);

/// <summary>Раз в 10 минут убирает просроченные ссылки и то, что пролежало в корзине 30 дней.</summary>
sealed class Cleaner(Links links, Disk disk, Blobs blobs, ILogger<Cleaner> log) : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken stop)
    {
        using var timer = new PeriodicTimer(TimeSpan.FromMinutes(10));
        do
        {
            foreach (var l in links.All.Where(l => !l.InTime).ToList()) links.Forget(l.Id);
            foreach (var key in disk.Expired())
                try { await blobs.Delete(key); }
                catch (Exception e) when (e is HttpRequestException or TaskCanceledException or IOException) { log.LogWarning(e, "В хранилище остался лишний объект {Key}", key); }
        } while (await timer.WaitForNextTickAsync(stop));
    }
}
