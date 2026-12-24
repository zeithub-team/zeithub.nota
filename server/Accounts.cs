using System.Collections.Concurrent;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

public class User
{
    public required string Id { get; init; }
    public required string Email { get; init; }
    public required string Name { get; init; }
    public required string Salt { get; set; }
    public required string Hash { get; set; }
    /// <summary>Меняется вместе с паролем: все прежние входы перестают действовать.</summary>
    public required string Stamp { get; set; }
    /// <summary>Пароль ещё тот, что выдал сервер.</summary>
    public bool Fresh { get; set; }
}

public class Session
{
    public required string UserId { get; init; }
    public required string Stamp { get; init; }
    public DateTimeOffset Seen { get; set; }
}

/// <summary>Входы. Регистрации нет: людей добавляет команда add-user на сервере.</summary>
public sealed class Accounts
{
    static readonly TimeSpan Life = TimeSpan.FromDays(90);
    readonly string _users, _sessions;
    readonly object _lock = new();
    readonly Dictionary<string, Session> _live;
    readonly ConcurrentDictionary<string, (long Window, int Count)> _misses = new();

    public Accounts(string dir)
    {
        Directory.CreateDirectory(dir);
        _users = Path.Combine(dir, "users.json");
        _sessions = Path.Combine(dir, "sessions.json");
        _live = Store.Read<Dictionary<string, Session>>(_sessions) ?? [];
    }

    static string Code(int bytes) => Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(bytes));
    static string Sha(string s) => Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(s)));

    // читаем с диска каждый раз: add-user работает отдельным процессом
    List<User> Users => Store.Read<List<User>>(_users) ?? [];
    public User? ById(string id) => Users.Find(u => u.Id == id);

    /// <summary>Создаёт вход или выдаёт новый пароль существующему.</summary>
    public string Add(string email)
    {
        // без похожих знаков (0/O, 1/l), примерно 93 бита
        const string abc = "abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";
        var password = string.Join("-", Enumerable.Range(0, 4).Select(_ => RandomNumberGenerator.GetString(abc, 4)));
        email = email.Trim().ToLowerInvariant();
        var salt = Passwords.Salt();
        lock (_lock)
        {
            var all = Users;
            var u = all.Find(x => x.Email == email);
            if (u == null)
            {
                var name = email.Split('@')[0];
                all.Add(u = new User { Id = Code(8), Email = email, Name = char.ToUpper(name[0]) + name[1..], Salt = "", Hash = "", Stamp = "" });
            }
            (u.Salt, u.Hash, u.Stamp, u.Fresh) = (salt, Passwords.Derive(password, salt), Code(8), true);
            Store.Write(_users, all);
        }
        return password;
    }

    bool Tired(string key, int limit, int minutes) =>
        _misses.TryGetValue(key, out var m) && m.Window == Environment.TickCount64 / 60000 / minutes && m.Count >= limit;
    void Miss(string key, int minutes)
    {
        if (_misses.Count > 20000) _misses.Clear();
        var now = Environment.TickCount64 / 60000 / minutes;
        _misses.AddOrUpdate(key, (now, 1), (_, m) => m.Window == now ? (now, m.Count + 1) : (now, 1));
    }

    /// <summary>null — неверно, "" — слишком много попыток, иначе ключ сеанса.</summary>
    public async Task<(string? Token, User? User)> Enter(string email, string password, string ip)
    {
        email = email.Trim().ToLowerInvariant();
        var here = email + "|" + ip;
        if (Tired(here, 10, 15) || Tired(email, 60, 60) || password.Length > 200) return ("", null);
        var u = Users.Find(x => x.Email == email);
        if (!await Passwords.Right(password, u?.Salt, u?.Hash) || u == null)
        {
            Miss(here, 15);
            Miss(email, 60);
            return (null, null);
        }
        _misses.TryRemove(here, out _);
        return (Open(u), u);
    }

    string Open(User u)
    {
        var token = Code(32);
        lock (_lock)
        {
            foreach (var old in _live.Where(s => s.Value.Seen + Life < DateTimeOffset.UtcNow).Select(s => s.Key).ToList()) _live.Remove(old);
            _live[Sha(token)] = new Session { UserId = u.Id, Stamp = u.Stamp, Seen = DateTimeOffset.UtcNow };
            Store.Write(_sessions, _live);
        }
        return token;
    }

    public User? Who(string token)
    {
        if (token.Length != 64) return null;
        lock (_lock)
        {
            if (!_live.TryGetValue(Sha(token), out var s) || s.Seen + Life < DateTimeOffset.UtcNow) return null;
            if (ById(s.UserId) is not { } u || u.Stamp != s.Stamp) return null;
            if (DateTimeOffset.UtcNow - s.Seen > TimeSpan.FromDays(1)) { s.Seen = DateTimeOffset.UtcNow; Store.Write(_sessions, _live); }
            return u;
        }
    }

    public void Leave(string token)
    {
        lock (_lock) if (_live.Remove(Sha(token))) Store.Write(_sessions, _live);
    }

    /// <summary>Новый ключ сеанса; остальные устройства выйдут.</summary>
    public async Task<string?> Change(User who, string old, string password, string ip)
    {
        if ((await Enter(who.Email, old, ip)).Token is not { Length: > 0 }) return null;
        var salt = Passwords.Salt();
        lock (_lock)
        {
            var all = Users;
            var u = all.First(x => x.Id == who.Id);
            (u.Salt, u.Hash, u.Stamp, u.Fresh) = (salt, Passwords.Derive(password, salt), Code(8), false);
            Store.Write(_users, all);
            return Open(u);
        }
    }
}

public static class Store
{
    public static T? Read<T>(string path) => File.Exists(path) ? JsonSerializer.Deserialize<T>(File.ReadAllText(path)) : default;
    public static void Write<T>(string path, T value)
    {
        var temp = path + "." + Guid.NewGuid().ToString("N")[..8] + ".tmp";
        File.WriteAllText(temp, JsonSerializer.Serialize(value));
        File.Move(temp, path, true);
    }
}
