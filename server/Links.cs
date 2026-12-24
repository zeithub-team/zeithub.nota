using System.Collections.Concurrent;
using System.Globalization;
using System.Security.Cryptography;
using System.Text;

/// <summary>Доступ к одному файлу диска для человека без входа. Пароль и срок обязательны.</summary>
public class Link
{
    public required string Id { get; init; }
    public required string Owner { get; init; }
    public required string Node { get; init; }
    /// <summary>view — смотреть, note — ещё и комментировать, edit — ещё и менять.</summary>
    public required string Mode { get; init; }
    public required string Salt { get; init; }
    public required string Hash { get; init; }
    public DateTimeOffset Created { get; init; }
    public DateTimeOffset Expires { get; init; }
    /// <summary>0 — без ограничения.</summary>
    public int MaxOpens { get; init; }
    public int Opens { get; set; }

    public bool InTime => DateTimeOffset.UtcNow < Expires;
    public bool Spent => MaxOpens > 0 && Opens >= MaxOpens;
}

/// <summary>Ссылки: по одному файлу JSON. Сам пароль не хранится.</summary>
public sealed class Links
{
    public static readonly string[] Modes = ["view", "note", "edit"];
    readonly string _dir;
    readonly byte[] _key;
    readonly ConcurrentDictionary<string, Link> _all = new();
    readonly ConcurrentDictionary<string, (long Minute, int Count)> _misses = new();

    public Links(string dir, byte[] key)
    {
        _dir = Directory.CreateDirectory(dir).FullName;
        _key = key;
        foreach (var f in Directory.EnumerateFiles(_dir, "*.json"))
            if (Store.Read<Link>(f) is { } l) _all[l.Id] = l;
    }

    public IEnumerable<Link> All => _all.Values;
    public Link? Find(string id) => _all.TryGetValue(id, out var l) && l.InTime ? l : null;
    public void Save(Link l) { Store.Write(Path.Combine(_dir, l.Id + ".json"), l); _all[l.Id] = l; }
    public void Forget(string id)
    {
        if (!_all.TryRemove(id, out _)) return;
        File.Delete(Path.Combine(_dir, id + ".json"));
        _misses.TryRemove(id, out _);
    }

    public bool Tired(string id) => _misses.TryGetValue(id, out var m) && m.Minute == Environment.TickCount64 / 60000 && m.Count >= 10;
    void Miss(string id)
    {
        var now = Environment.TickCount64 / 60000;
        _misses.AddOrUpdate(id, (now, 1), (_, m) => m.Minute == now ? (now, m.Count + 1) : (now, 1));
    }

    /// <summary>Пропуск на 12 часов после верного пароля; каждое открытие засчитывается.</summary>
    public async Task<string?> Enter(Link l, string password)
    {
        if (!await Passwords.Right(password, l.Salt, l.Hash)) { Miss(l.Id); return null; }
        lock (l)
        {
            if (l.Spent) return null;
            l.Opens++;
            Save(l);
        }
        var until = DateTimeOffset.UtcNow.AddHours(12).ToUnixTimeSeconds().ToString(CultureInfo.InvariantCulture);
        return until + "." + Sign(l, until);
    }
    string Sign(Link l, string until) => Convert.ToHexStringLower(HMACSHA256.HashData(_key, Encoding.UTF8.GetBytes($"{l.Id}|{l.Hash}|{until}")));

    public Link? Check(string id, string pass)
    {
        if (Find(id) is not { } l || pass.Split('.') is not [var until, var sign] || !long.TryParse(until, out var t)) return null;
        return CryptographicOperations.FixedTimeEquals(Encoding.ASCII.GetBytes(sign), Encoding.ASCII.GetBytes(Sign(l, until))) && DateTimeOffset.UtcNow.ToUnixTimeSeconds() < t ? l : null;
    }
}

public static class Passwords
{
    const int Rounds = 600_000;
    static readonly SemaphoreSlim Hashing = new(2); // подбор паролей не должен занять весь процессор
    public static string Salt() => Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(16));
    public static string Derive(string password, string salt) =>
        Convert.ToHexStringLower(Rfc2898DeriveBytes.Pbkdf2(password.Normalize(), Convert.FromHexString(salt), Rounds, HashAlgorithmName.SHA256, 32));
    /// <summary>Без человека или ссылки занимает столько же времени.</summary>
    public static async Task<bool> Right(string password, string? salt, string? hash)
    {
        if (password.Length > 200) return false;
        await Hashing.WaitAsync();
        try
        {
            var got = await Task.Run(() => Derive(password, salt ?? new string('0', 32)));
            return hash != null && CryptographicOperations.FixedTimeEquals(Encoding.ASCII.GetBytes(got), Encoding.ASCII.GetBytes(hash));
        }
        finally { Hashing.Release(); }
    }
}
