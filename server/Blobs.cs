/// <summary>
/// Где лежит зашифрованное содержимое файлов: в R2, если заданы ключи, иначе на диске сервера.
/// Если R2 подключили позже, прежние файлы читаются с диска, а новые уходят в R2.
/// </summary>
public sealed class Blobs(string dir, R2? r2)
{
    readonly string _dir = Directory.CreateDirectory(dir).FullName;
    // ключ всегда из 32 знаков 0-9a-f, поэтому выйти из папки через имя нельзя
    string At(string key) => key.Length == 32 && key.All(char.IsAsciiHexDigit) ? Path.Combine(_dir, key) : throw new ArgumentException("Неверный ключ");

    public static Blobs From(string data, Func<string, string?> env)
    {
        string?[] v = [env("R2_ENDPOINT"), env("R2_BUCKET"), env("R2_KEY_ID"), env("R2_SECRET")];
        var r2 = v.All(x => !string.IsNullOrEmpty(x)) ? new R2(new HttpClient { Timeout = TimeSpan.FromMinutes(10) }, v[0]!, v[1]!, v[2]!, v[3]!) : null;
        return new Blobs(Path.Combine(data, "files"), r2);
    }
    public string Place => r2 == null ? "диск сервера" : "R2";

    public async Task Put(string key, Stream body, long length, CancellationToken stop)
    {
        if (r2 != null) { await r2.Put(key, body, length, stop); return; }
        var temp = At(key) + ".tmp";
        try
        {
            await using (var f = new FileStream(temp, FileMode.CreateNew)) await body.CopyToAsync(f, stop);
            if (new FileInfo(temp).Length != length) throw new IOException("Файл пришёл не полностью.");
            File.Move(temp, At(key));
        }
        finally { File.Delete(temp); }
    }
    public async Task<HttpResponseMessage> Get(string key, CancellationToken stop)
    {
        if (!File.Exists(At(key))) return r2 != null ? await r2.Get(key, stop) : throw new HttpRequestException("Нет файла " + key);
        var f = new FileStream(At(key), FileMode.Open, FileAccess.Read, FileShare.Read | FileShare.Delete, 65536, true);
        return new HttpResponseMessage { Content = new StreamContent(f) { Headers = { ContentLength = f.Length } } };
    }
    public async Task Delete(string key)
    {
        if (File.Exists(At(key))) File.Delete(At(key));
        else if (r2 != null) await r2.Delete(key);
    }
}
