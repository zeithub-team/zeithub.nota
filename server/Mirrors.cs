using System.Collections.Concurrent;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;

/// <summary>Подключённый Google Диск или Яндекс Диск. Их может быть несколько у одного человека.</summary>
public class Mirror
{
    public required string Id { get; init; }
    public required string User { get; init; }
    public required string Kind { get; init; }
    public string Name { get; set; } = "";
    /// <summary>Долгий ключ доступа, зашифрован ключом сервера.</summary>
    public string Secret { get; set; } = "";
    public bool Auto { get; set; } = true;
    public string Error { get; set; } = "";
    public DateTimeOffset? Synced { get; set; }
    /// <summary>Папки: путь у нас → id там (нужно только Google).</summary>
    public Dictionary<string, string> Folders { get; set; } = [];
    public Dictionary<string, Copy> Files { get; set; } = [];
    /// <summary>Разрешено ли смотреть остальные файлы.</summary>
    public bool Reads { get; set; }
    /// <summary>Взятое оттуда: адрес там → копия у нас.</summary>
    public Dictionary<string, Taken> Took { get; set; } = [];
}
/// <summary>Копия файла с диска: наша запись, её версия и время изменения там.</summary>
public record Taken(string Node, int Rev, string Stamp);
/// <summary>Строка в списке чужого диска.</summary>
public record Item(string Id, string Name, bool Dir, long Size, string? Time);
/// <summary>Что и куда уже отправлено.</summary>
public record Copy(string Remote, string Path, int Rev);

/// <summary>
/// Копирует файлы в папку zeithub.nota в Google Диске и Яндекс Диске. Остальное там только читает: показывает папки
/// и берёт к себе копию выбранного файла. Удаление у нас копию там не трогает.
/// </summary>
public sealed class Mirrors(string path, byte[] key, HttpClient http, IConfiguration env, string origin)
{
    const string Root = "zeithub.nota", Reading = "https://www.googleapis.com/auth/drive.readonly", GoogleDir = "application/vnd.google-apps.folder";
    readonly object _lock = new();
    readonly List<Mirror> _all = Store.Read<List<Mirror>>(path) ?? [];
    readonly ConcurrentDictionary<string, (string User, string Kind, DateTimeOffset Until)> _states = new();
    readonly ConcurrentDictionary<string, (string Token, DateTimeOffset Until)> _access = new();

    // адреса можно подменить только для проверки
    string Url(string name, string real) => env["NOTA_TEST_CLOUDS"] is { Length: > 0 } t ? t + "/" + name : real;
    string Auth(string kind) => kind == "google" ? "https://accounts.google.com/o/oauth2/v2/auth" : "https://oauth.yandex.ru/authorize";
    string TokenUrl(string kind) => kind == "google" ? Url("gtoken", "https://oauth2.googleapis.com/token") : Url("ytoken", "https://oauth.yandex.ru/token");
    string Drive => Url("google", "https://www.googleapis.com");
    string Yandex => Url("yandex", "https://cloud-api.yandex.net/v1/disk");
    (string Id, string Secret)? App(string kind) => env[$"NOTA_{kind.ToUpperInvariant()}_ID"] is { Length: > 0 } id && env[$"NOTA_{kind.ToUpperInvariant()}_SECRET"] is { Length: > 0 } s ? (id, s) : null;
    public string[] Ready => new[] { "google", "yandex" }.Where(k => App(k) != null).ToArray();

    void Save() { lock (_lock) Store.Write(path, _all); }
    public List<Mirror> Of(string user) { lock (_lock) return _all.Where(m => m.User == user).ToList(); }
    public List<Mirror> All { get { lock (_lock) return [.. _all]; } }
    Mirror Mine(User u, string id) => Of(u.Id).Find(m => m.Id == id) ?? throw new UserError("Этот диск уже отключён.", 404);
    public void SetAuto(User u, string id, bool on) { Mine(u, id).Auto = on; Save(); }
    public void Remove(User u, string id) { var m = Mine(u, id); lock (_lock) _all.Remove(m); _access.TryRemove(m.Id, out _); Save(); }

    // ---- подключение ----
    public string Connect(User u, string kind)
    {
        if (kind is not ("google" or "yandex") || App(kind) is not { } app) throw new UserError("Этот диск ещё не настроен на сервере.");
        foreach (var old in _states.Where(s => s.Value.Until < DateTimeOffset.UtcNow)) _states.TryRemove(old.Key, out _);
        var state = Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(24));
        _states[state] = (u.Id, kind, DateTimeOffset.UtcNow.AddMinutes(10));
        var q = new Dictionary<string, string>
        {
            ["response_type"] = "code", ["client_id"] = app.Id, ["redirect_uri"] = $"{origin}/oauth/{kind}", ["state"] = state,
            ["scope"] = "https://www.googleapis.com/auth/drive.file " + Reading,
        };
        if (kind == "yandex") q.Remove("scope"); // Яндекс тогда даёт всё, что разрешено приложению в его настройках
        if (kind == "google") { q["access_type"] = "offline"; q["prompt"] = "consent select_account"; } else q["force_confirm"] = "yes";
        return Auth(kind) + "?" + string.Join("&", q.Select(p => $"{p.Key}={Uri.EscapeDataString(p.Value)}"));
    }

    public async Task Finish(string kind, string state, string code)
    {
        if (!_states.TryRemove(state, out var s) || s.Kind != kind || s.Until < DateTimeOffset.UtcNow) throw new UserError("Время на подключение вышло. Начните ещё раз в zeithub.nota.");
        var t = await Exchange(kind, new() { ["grant_type"] = "authorization_code", ["code"] = code, ["redirect_uri"] = $"{origin}/oauth/{kind}" });
        var refresh = (string?)t["refresh_token"] ?? throw new UserError("Диск не дал постоянный доступ. Попробуйте ещё раз.");
        var token = (string)t["access_token"]!;
        bool reads;
        if (kind == "google") reads = ((string?)t["scope"] ?? "").Split(' ').Contains(Reading); // галочку на странице входа можно снять
        else using (var look = await Ask(HttpMethod.Get, $"{Yandex}/resources?path=disk%3A%2F&limit=1", kind, token)) reads = look.IsSuccessStatusCode;
        var about = await Call(HttpMethod.Get, kind == "google" ? Drive + "/drive/v3/about?fields=user" : Yandex + "/", kind, token);
        var name = (string?)(kind == "google" ? about["user"]?["emailAddress"] : about["user"]?["login"]) ?? "";
        lock (_lock)
        {
            var m = _all.Find(x => x.User == s.User && x.Kind == kind && x.Name == name);
            if (m == null) _all.Add(m = new Mirror { Id = Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(8)), User = s.User, Kind = kind, Name = name });
            m.Secret = Hide(refresh);
            m.Error = "";
            m.Reads = reads;
            _access.TryRemove(m.Id, out _);
            Save();
        }
    }

    string Hide(string text)
    {
        var (n, data, tag) = (RandomNumberGenerator.GetBytes(12), Encoding.UTF8.GetBytes(text), new byte[16]);
        var to = new byte[data.Length];
        using var aes = new AesGcm(key, 16);
        aes.Encrypt(n, data, to, tag);
        return Convert.ToBase64String([.. n, .. tag, .. to]);
    }
    string Reveal(string text)
    {
        var b = Convert.FromBase64String(text);
        var to = new byte[b.Length - 28];
        using var aes = new AesGcm(key, 16);
        aes.Decrypt(b.AsSpan(0, 12), b.AsSpan(28), b.AsSpan(12, 16), to);
        return Encoding.UTF8.GetString(to);
    }

    async Task<JsonNode> Exchange(string kind, Dictionary<string, string> form)
    {
        var app = App(kind) ?? throw new UserError("Этот диск ещё не настроен на сервере.");
        form["client_id"] = app.Id;
        form["client_secret"] = app.Secret;
        using var res = await http.PostAsync(TokenUrl(kind), new FormUrlEncodedContent(form));
        if (!res.IsSuccessStatusCode) throw new UserError((int)res.StatusCode < 500 ? "Доступ отозван. Подключите диск заново." : "Диск не отвечает.", 502);
        return (await res.Content.ReadFromJsonAsync<JsonNode>())!;
    }
    async Task<string> Access(Mirror m)
    {
        if (_access.TryGetValue(m.Id, out var a) && a.Until > DateTimeOffset.UtcNow) return a.Token;
        var t = await Exchange(m.Kind, new() { ["grant_type"] = "refresh_token", ["refresh_token"] = Reveal(m.Secret) });
        if ((string?)t["refresh_token"] is { Length: > 0 } fresh) { m.Secret = Hide(fresh); Save(); }
        var token = (string)t["access_token"]!;
        _access[m.Id] = (token, DateTimeOffset.UtcNow.AddSeconds(Math.Max(60, (int?)t["expires_in"] ?? 3600) - 60));
        return token;
    }

    async Task<HttpResponseMessage> Ask(HttpMethod method, string url, string kind, string? token, HttpContent? body = null)
    {
        using var req = new HttpRequestMessage(method, url) { Content = body };
        if (token != null) req.Headers.Authorization = new AuthenticationHeaderValue(kind == "google" ? "Bearer" : "OAuth", token);
        return await http.SendAsync(req);
    }
    async Task<JsonNode> Call(HttpMethod method, string url, string kind, string token, HttpContent? body = null)
    {
        using var res = await Ask(method, url, kind, token, body);
        if (!res.IsSuccessStatusCode) throw new Remote((int)res.StatusCode);
        return JsonNode.Parse(await res.Content.ReadAsStringAsync() is { Length: > 0 } s ? s : "{}")!;
    }
    public sealed class Remote(int code) : Exception("код " + code) { public int Code => code; }

    // ---- отправка ----
    /// <summary>Отправляет один файл. folder — путь внутри zeithub.nota, например «Мои/Договоры».</summary>
    public async Task Push(Mirror m, Node n, string folder, Func<Task<(Stream Body, long Size)>> open)
    {
        var where = folder + "/" + n.Name;
        var was = m.Files.GetValueOrDefault(n.Id);
        if (was != null && was.Rev == n.Rev && was.Path == where) return;
        if (was == null && m.Took.Values.Any(t => t.Node == n.Id && t.Rev == n.Rev)) return; // взято отсюда и не менялось: второй экземпляр не нужен
        var token = await Access(m);
        var remote = m.Kind == "google" ? await ToGoogle(m, n, folder, was, token, open) : await ToYandex(m, n, folder, was, token, open);
        lock (_lock) m.Files[n.Id] = new Copy(remote, where, n.Rev);
        Save();
    }

    async Task<string> GoogleFolder(Mirror m, string folder, string token)
    {
        if (m.Folders.TryGetValue(folder, out var id))
        {
            using var there = await Ask(HttpMethod.Get, $"{Drive}/drive/v3/files/{id}?fields=id,trashed", "google", token);
            if (there.IsSuccessStatusCode && (bool?)(await there.Content.ReadFromJsonAsync<JsonNode>())!["trashed"] != true) return id;
            if (!there.IsSuccessStatusCode && there.StatusCode != System.Net.HttpStatusCode.NotFound) throw new Remote((int)there.StatusCode);
        }
        var cut = folder.LastIndexOf('/');
        var body = new JsonObject { ["name"] = folder == "" ? Root : folder[(cut + 1)..], ["mimeType"] = "application/vnd.google-apps.folder" };
        if (folder != "") body["parents"] = new JsonArray(await GoogleFolder(m, cut < 0 ? "" : folder[..cut], token));
        id = (string)(await Call(HttpMethod.Post, Drive + "/drive/v3/files?fields=id", "google", token, JsonContent.Create(body)))["id"]!;
        lock (_lock) m.Folders[folder] = id;
        Save();
        return id;
    }
    async Task<string> ToGoogle(Mirror m, Node n, string folder, Copy? was, string token, Func<Task<(Stream, long)>> open)
    {
        var parent = await GoogleFolder(m, folder, token);
        if (was != null)
        {
            using var there = await Ask(HttpMethod.Get, $"{Drive}/drive/v3/files/{was.Remote}?fields=parents,trashed", "google", token);
            var info = there.IsSuccessStatusCode ? await there.Content.ReadFromJsonAsync<JsonNode>() : null;
            if (!there.IsSuccessStatusCode && there.StatusCode != System.Net.HttpStatusCode.NotFound) throw new Remote((int)there.StatusCode);
            if (info == null || (bool?)info["trashed"] == true) was = null; // копию там удалили: положим новую
            else if (was.Path != folder + "/" + n.Name)
            {
                var old = string.Join(",", info["parents"]?.AsArray().Select(p => (string)p!) ?? []);
                var move = old == parent ? "" : $"&addParents={parent}&removeParents={old}";
                await Call(HttpMethod.Patch, $"{Drive}/drive/v3/files/{was.Remote}?fields=id{move}", "google", token, JsonContent.Create(new JsonObject { ["name"] = n.Name }));
                if (was.Rev == n.Rev) return was.Remote;
            }
        }
        var meta = new JsonObject { ["name"] = n.Name };
        if (was == null) meta["parents"] = new JsonArray(parent);
        using var start = await Ask(was == null ? HttpMethod.Post : HttpMethod.Patch, $"{Drive}/upload/drive/v3/files{(was == null ? "" : "/" + was.Remote)}?uploadType=resumable&fields=id", "google", token, JsonContent.Create(meta));
        if (!start.IsSuccessStatusCode || start.Headers.Location is not { } to) throw new Remote((int)start.StatusCode);
        using var done = await Ask(HttpMethod.Put, to.ToString(), "google", null, await Body(open));
        if (!done.IsSuccessStatusCode) throw new Remote((int)done.StatusCode);
        return (string)(await done.Content.ReadFromJsonAsync<JsonNode>())!["id"]!;
    }

    // у Яндекса папку приложения (Приложения/zeithub.nota) создаёт сам Диск, адрес app:/
    async Task<string> ToYandex(Mirror m, Node n, string folder, Copy? was, string token, Func<Task<(Stream, long)>> open)
    {
        static string P(string p) => Uri.EscapeDataString("app:/" + p);
        var at = "";
        foreach (var part in folder.Split('/'))
        {
            at += (at == "" ? "" : "/") + part;
            using var made = await Ask(HttpMethod.Put, $"{Yandex}/resources?path={P(at)}", "yandex", token);
            if (!made.IsSuccessStatusCode && made.StatusCode != System.Net.HttpStatusCode.Conflict) throw new Remote((int)made.StatusCode); // 409 — уже есть
        }
        var where = folder + "/" + n.Name;
        if (was != null && was.Path != where)
        {
            using var moved = await Ask(HttpMethod.Post, $"{Yandex}/resources/move?from={P(was.Path)}&path={P(where)}&overwrite=false", "yandex", token);
            if (moved.IsSuccessStatusCode && was.Rev == n.Rev) return where;
        }
        var href = (string)(await Call(HttpMethod.Get, $"{Yandex}/resources/upload?path={P(where)}&overwrite=true", "yandex", token))["href"]!;
        using var res = await Ask(HttpMethod.Put, href, "yandex", null, await Body(open));
        if (!res.IsSuccessStatusCode) throw new Remote((int)res.StatusCode);
        return where;
    }
    static async Task<HttpContent> Body(Func<Task<(Stream, long)>> open)
    {
        var (s, size) = await open();
        var c = new StreamContent(s);
        c.Headers.ContentLength = size;
        c.Headers.ContentType = new MediaTypeHeaderValue("application/octet-stream");
        return c;
    }

    // ---- просмотр ----
    /// <summary>Документы Google файлами не являются: берём их в формате Office.</summary>
    static readonly Dictionary<string, (string Ext, string Mime)> Office = new()
    {
        ["application/vnd.google-apps.document"] = (".docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"),
        ["application/vnd.google-apps.spreadsheet"] = (".xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"),
        ["application/vnd.google-apps.presentation"] = (".pptx", "application/vnd.openxmlformats-officedocument.presentationml.presentation"),
        ["application/vnd.google-apps.drawing"] = (".pdf", "application/pdf"),
    };
    static string GoogleId(string id) => id.Length is > 0 and < 200 && id.All(c => char.IsAsciiLetterOrDigit(c) || c is '-' or '_') ? id : throw new UserError("Неверный адрес файла.");
    static string YandexPath(string p) => p.StartsWith("disk:/") && p.Length < 4000 ? Uri.EscapeDataString(p) : throw new UserError("Неверный адрес файла.");
    Mirror Open(User u, string id) => Mine(u, id) is { Reads: true } m ? m : throw new UserError("Подключите этот диск заново и разрешите просмотр файлов.");
    static UserError Plain(Remote e) => new(e.Code == 404 ? "На диске этого уже нет." : Words(e), e.Code == 404 ? 404 : 502);

    /// <summary>Содержимое папки. Пустой адрес — корень, shared — доступное мне в Google.</summary>
    public async Task<List<Item>> Look(User u, string id, string at)
    {
        var m = Open(u, id);
        var list = new List<Item>();
        try
        {
            var token = await Access(m);
            if (m.Kind == "google")
            {
                var q = Uri.EscapeDataString((at == "shared" ? "sharedWithMe" : $"'{(at == "" ? "root" : GoogleId(at))}' in parents") + " and trashed=false");
                for (var next = ""; next != null && list.Count < 3000;)
                {
                    var r = await Call(HttpMethod.Get, $"{Drive}/drive/v3/files?q={q}&orderBy=folder,name_natural&pageSize=500&fields=nextPageToken,files(id,name,mimeType,size,modifiedTime)&supportsAllDrives=true&includeItemsFromAllDrives=true" + (next == "" ? "" : "&pageToken=" + Uri.EscapeDataString(next)), m.Kind, token);
                    foreach (var f in r["files"]?.AsArray() ?? [])
                    {
                        var (mime, name) = ((string?)f!["mimeType"] ?? "", (string?)f["name"] ?? "");
                        if (mime.StartsWith("application/vnd.google-apps.") && mime != GoogleDir && !Office.ContainsKey(mime)) continue; // формы, карты, ярлыки открыть нечем
                        list.Add(new((string)f["id"]!, name + (Office.TryGetValue(mime, out var o) ? o.Ext : ""), mime == GoogleDir, long.TryParse((string?)f["size"], out var s) ? s : 0, (string?)f["modifiedTime"]));
                    }
                    next = (string?)r["nextPageToken"];
                }
                if (at == "") list.Insert(0, new("shared", "Доступные мне", true, 0, null));
            }
            else
            {
                var path = YandexPath(at == "" ? "disk:/" : at);
                for (int from = 0, total = 1; from < total && list.Count < 3000; from += 500)
                {
                    var r = (await Call(HttpMethod.Get, $"{Yandex}/resources?path={path}&limit=500&offset={from}&sort=name&fields=_embedded.total,_embedded.items.name,_embedded.items.path,_embedded.items.type,_embedded.items.size,_embedded.items.modified", m.Kind, token))["_embedded"];
                    total = (int?)r?["total"] ?? 0;
                    foreach (var f in r?["items"]?.AsArray() ?? []) list.Add(new((string)f!["path"]!, (string)f["name"]!, (string?)f["type"] == "dir", (long?)f["size"] ?? 0, (string?)f["modified"]));
                }
            }
            return [.. list.OrderByDescending(x => x.Dir)];
        }
        catch (Remote e) { throw Plain(e); }
    }

    /// <summary>Файл с диска: имя, время изменения там и способ скачать.</summary>
    public async Task<(string Name, string Stamp, Taken? Was, Func<Task<HttpResponseMessage>> Load)> Find(User u, string id, string file)
    {
        var m = Open(u, id);
        try
        {
            var token = await Access(m);
            string name, stamp, url;
            if (m.Kind == "google")
            {
                var f = await Call(HttpMethod.Get, $"{Drive}/drive/v3/files/{GoogleId(file)}?fields=name,mimeType,modifiedTime&supportsAllDrives=true", m.Kind, token);
                (name, stamp, url) = ((string)f["name"]!, (string?)f["modifiedTime"] ?? "", $"{Drive}/drive/v3/files/{file}?alt=media&supportsAllDrives=true");
                if (Office.TryGetValue((string?)f["mimeType"] ?? "", out var o)) (name, url) = (name + o.Ext, $"{Drive}/drive/v3/files/{file}/export?mimeType={Uri.EscapeDataString(o.Mime)}");
            }
            else
            {
                var f = await Call(HttpMethod.Get, $"{Yandex}/resources?path={YandexPath(file)}&limit=0&fields=name,modified", m.Kind, token);
                (name, stamp) = ((string)f["name"]!, (string?)f["modified"] ?? "");
                url = (string)(await Call(HttpMethod.Get, $"{Yandex}/resources/download?path={YandexPath(file)}", m.Kind, token))["href"]!;
            }
            foreach (var c in "\\/:*?\"<>|\t\r\n") name = name.Replace(c, '_');
            name = name.Trim().TrimEnd('.');
            if (name.Length > 200) name = name[..150] + Path.GetExtension(name);
            Taken? was;
            lock (_lock) was = m.Took.GetValueOrDefault(file);
            return (name == "" ? "Файл" : name, stamp, was, async () =>
            {
                using var req = new HttpRequestMessage(HttpMethod.Get, url);
                if (m.Kind == "google") req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
                var res = await http.SendAsync(req, HttpCompletionOption.ResponseHeadersRead);
                if (res.IsSuccessStatusCode) return res;
                res.Dispose();
                throw new UserError(url.Contains("/export?") ? "Документ Google слишком большой, чтобы взять его файлом." : "Диск не отдал файл. Попробуйте ещё раз.", 502);
            });
        }
        catch (Remote e) { throw Plain(e); }
    }
    public void Took(User u, string id, string file, Taken t) { var m = Mine(u, id); lock (_lock) m.Took[file] = t; Save(); }

    public void Note(Mirror m, string error) { m.Error = error; if (error == "") m.Synced = DateTimeOffset.UtcNow; Save(); }
    public static string Words(Exception e) => e switch
    {
        UserError u => u.Message,
        Remote { Code: 401 or 403 } => "Диск не пускает или на нём нет места. Подключите его заново.",
        Remote { Code: 507 or 413 } => "На диске закончилось место.",
        _ => "Диск не ответил, попробую ещё раз.",
    };
}

/// <summary>Раз в полминуты отправляет новое и изменённое в подключённые диски.</summary>
sealed class MirrorWorker(Mirrors mirrors, Accounts accounts, Disk disk, Blobs blobs, Vault vault, ILogger<MirrorWorker> log) : BackgroundService
{
    readonly Dictionary<string, (int Fails, DateTimeOffset Next)> _wait = [];

    protected override async Task ExecuteAsync(CancellationToken stop)
    {
        using var timer = new PeriodicTimer(TimeSpan.FromSeconds(30));
        do
        {
            foreach (var m in mirrors.All.Where(m => m.Auto))
            {
                if (_wait.TryGetValue(m.Id, out var w) && w.Next > DateTimeOffset.UtcNow || accounts.ById(m.User) is not { } user) continue;
                try
                {
                    Exception? bad = null;
                    foreach (var (node, folder) in disk.Tree(user))
                        try { await Send(m, node, folder, stop); }
                        // один неудачный файл не должен задерживать остальные; без доступа или места продолжать незачем
                        catch (Mirrors.Remote e) when (e.Code is not (401 or 403 or 429 or 507)) { bad ??= e; }
                    if (bad != null) throw bad;
                    if (m.Error != "" || m.Synced == null) mirrors.Note(m, "");
                    _wait.Remove(m.Id);
                }
                catch (OperationCanceledException) when (stop.IsCancellationRequested) { return; }
                catch (Exception e)
                {
                    log.LogWarning("{Kind}: {Error}", m.Kind, e.Message);
                    mirrors.Note(m, Mirrors.Words(e));
                    var fails = w.Fails + 1;
                    _wait[m.Id] = (fails, DateTimeOffset.UtcNow.AddMinutes(Math.Min(60, 1 << Math.Min(fails, 6))));
                }
            }
        } while (await timer.WaitForNextTickAsync(stop));
    }
    Task Send(Mirror m, Node n, string folder, CancellationToken stop) => mirrors.Push(m, n, folder, async () =>
    {
        var res = await blobs.Get(n.Key, stop);
        return (vault.Open(n.Key, await res.Content.ReadAsStreamAsync(stop), n.Size), n.Size);
    });
}
