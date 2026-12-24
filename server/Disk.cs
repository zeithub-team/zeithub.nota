/// <summary>Файл или папка на диске. Содержимое файла лежит в R2 под Key.</summary>
public class Node
{
    public required string Id { get; init; }
    public required string Parent { get; set; }
    public required string Name { get; set; }
    public bool Dir { get; init; }
    public string Key { get; set; } = "";
    public long Size { get; set; }
    public DateTimeOffset Time { get; set; }
    public string By { get; set; } = "";
    /// <summary>Растёт при каждой замене содержимого: так видно, что файл изменили с другого устройства.</summary>
    public int Rev { get; set; } = 1;
    public DateTimeOffset? Trashed { get; set; }
    /// <summary>Прежнее содержимое, новое впереди.</summary>
    public List<Old> Olds { get; set; } = [];
    public List<Note> Notes { get; set; } = [];
}
public record Old(string Key, long Size, DateTimeOffset Time, string By, int Rev);
/// <summary>Комментарий; Quote — выделенное место, если его выбрали.</summary>
public record Note(string Id, string By, string Text, string Quote, DateTimeOffset Time);

public record View(string Id, string Space, string Parent, string Name, bool Dir, long Size, DateTimeOffset Time, string By, int Rev, DateTimeOffset? Trashed, int Notes, int Olds);

/// <summary>Ошибка, текст которой можно показать.</summary>
public class UserError(string text, int code = 400) : Exception(text) { public int Code => code; }

/// <summary>Диск: у каждого своё место и одно общее. Список хранится в JSON, по файлу на место.</summary>
public sealed class Disk
{
    public const string Shared = "shared";
    const int MaxOlds = 10, MaxNotes = 500;
    static readonly TimeSpan Keep = TimeSpan.FromDays(30);
    static readonly char[] Bad = [.. "\\/:*?\"<>|", .. Enumerable.Range(0, 32).Select(i => (char)i)];
    readonly string _dir;
    readonly object _lock = new();
    readonly Dictionary<string, Dictionary<string, Node>> _spaces = [];
    readonly Dictionary<string, long> _tags = [];

    public Disk(string dir)
    {
        _dir = Directory.CreateDirectory(dir).FullName;
        foreach (var f in Directory.EnumerateFiles(_dir, "*.json"))
            _spaces[Path.GetFileNameWithoutExtension(f)] = (Store.Read<List<Node>>(f) ?? []).ToDictionary(n => n.Id);
    }

    public long Used { get { lock (_lock) return _spaces.Values.Sum(s => s.Values.Sum(n => n.Size + n.Olds.Sum(o => o.Size))); } }

    Dictionary<string, Node> Space(string id)
    {
        if (!_spaces.TryGetValue(id, out var s)) _spaces[id] = s = [];
        _tags.TryAdd(id, DateTimeOffset.UtcNow.Ticks);
        return s;
    }
    void Save(string id)
    {
        Store.Write(Path.Combine(_dir, id + ".json"), Space(id).Values.ToList());
        _tags[id]++;
    }
    static string Real(User u, string space) => space switch { "my" => u.Id, "shared" => Shared, _ => throw new UserError("Нет такого раздела.") };
    static View Show(User u, string space, Node n) => new(n.Id, space == u.Id ? "my" : "shared", n.Parent, n.Name, n.Dir, n.Size, n.Time, n.By, n.Rev, n.Trashed, n.Notes.Count, n.Olds.Count);

    /// <summary>Всё, что видит человек, или null, если с прошлого раза ничего не изменилось.</summary>
    public (string Tag, List<View> Items)? List(User u, string? tag)
    {
        lock (_lock)
        {
            string[] mine = [u.Id, Shared];
            var all = mine.SelectMany(s => Space(s).Values.Select(n => Show(u, s, n))).ToList();
            var now = $"{_tags[u.Id]:x}-{_tags[Shared]:x}";
            return tag == now ? null : (now, all);
        }
    }

    (string Space, Node Node) Find(User u, string id)
    {
        foreach (var s in new[] { u.Id, Shared }) if (Space(s).TryGetValue(id, out var n)) return (s, n);
        throw new UserError("Файл не найден: его удалили или переместили.", 404);
    }
    public Node File(User u, string id)
    {
        lock (_lock) return Find(u, id).Node is { Dir: false } n ? n : throw new UserError("Это папка.");
    }

    public View? Seen(User u, string id)
    {
        lock (_lock) return Linked(u, id) == null ? null : Show(u, Find(u, id).Space, Find(u, id).Node);
    }

    static string Clean(string name)
    {
        name = name.Trim().Normalize();
        if (name.Length is 0 or > 200) throw new UserError("Введите имя до 200 символов.");
        if (name.IndexOfAny(Bad) >= 0) throw new UserError("В имени нельзя использовать \\ / : * ? \" < > |");
        if (name.EndsWith('.')) throw new UserError("Имя не может заканчиваться точкой.");
        return name;
    }
    Node? Same(string space, string parent, string name, string except = "") => Space(space).Values.FirstOrDefault(n =>
        n.Parent == parent && n.Trashed == null && n.Id != except && n.Name.Equals(name, StringComparison.OrdinalIgnoreCase));
    void Folder(string space, string id)
    {
        if (id != "" && !(Space(space).TryGetValue(id, out var p) && p.Dir)) throw new UserError("Папка не найдена: её удалили или переместили.", 404);
    }
    /// <summary>Свободное имя: «Отчёт (2).docx».</summary>
    string Free(string space, string parent, string name, bool dir, string except = "")
    {
        var ext = dir ? "" : Path.GetExtension(name);
        var stem = name[..^ext.Length];
        for (var n = 2; Same(space, parent, name, except) != null; n++) name = $"{stem} ({n}){ext}";
        return name;
    }

    public View MakeDir(User u, string at, string parent, string name, bool reuse)
    {
        lock (_lock)
        {
            var space = Real(u, at);
            Folder(space, parent);
            name = Clean(name);
            if (Same(space, parent, name) is { } old) return reuse && old.Dir ? Show(u, space, old) : throw new UserError("Такое имя уже есть.");
            var n = new Node { Id = Guid.NewGuid().ToString("N"), Parent = parent, Name = name, Dir = true, Time = DateTimeOffset.UtcNow, By = u.Name };
            Space(space)[n.Id] = n;
            Save(space);
            return Show(u, space, n);
        }
    }

    /// <summary>Проверка до загрузки, чтобы не гонять файл зря.</summary>
    public void CanAdd(User u, string at, string parent, string name) { lock (_lock) { Folder(Real(u, at), parent); Clean(name); } }

    public View Add(User u, string at, string parent, string name, string key, long size)
    {
        lock (_lock)
        {
            var space = Real(u, at);
            Folder(space, parent);
            var n = new Node { Id = Guid.NewGuid().ToString("N"), Parent = parent, Name = Free(space, parent, Clean(name), false), Key = key, Size = size, Time = DateTimeOffset.UtcNow, By = u.Name };
            Space(space)[n.Id] = n;
            Save(space);
            return Show(u, space, n);
        }
    }

    /// <summary>Файл, на который ведёт ссылка. В корзине он недоступен.</summary>
    public Node? Linked(User owner, string id)
    {
        lock (_lock)
        {
            foreach (var s in new[] { owner.Id, Shared })
                if (Space(s).TryGetValue(id, out var n) && !n.Dir)
                {
                    for (var p = n; ; p = Space(s)[p.Parent])
                    {
                        if (p.Trashed != null) return null;
                        if (p.Parent == "" || !Space(s).ContainsKey(p.Parent)) return n;
                    }
                }
            return null;
        }
    }

    public void CanReplace(User u, string id, int rev)
    {
        if (File(u, id).Rev != rev) throw new UserError("Файл уже изменили в другом месте.", 409);
    }

    /// <summary>Меняет содержимое, прежнее остаётся в версиях. Возвращает ключи, которые больше не нужны.</summary>
    public (View View, List<string> Gone) Replace(User u, string id, int rev, string key, long size, string by)
    {
        lock (_lock)
        {
            CanReplace(u, id, rev);
            var (space, n) = Find(u, id);
            n.Olds.Insert(0, new Old(n.Key, n.Size, n.Time, n.By, n.Rev));
            (n.Key, n.Size, n.Time, n.By, n.Rev) = (key, size, DateTimeOffset.UtcNow, by, n.Rev + 1);
            var gone = n.Olds.Skip(MaxOlds).Select(o => o.Key).ToList();
            n.Olds = n.Olds.Take(MaxOlds).ToList();
            Save(space);
            return (Show(u, space, n), gone);
        }
    }

    /// <summary>Возвращает прежнюю версию; нынешняя сама становится прежней.</summary>
    public View Restore(User u, string id, int rev)
    {
        lock (_lock)
        {
            var (space, n) = Find(u, id);
            var o = n.Olds.Find(x => x.Rev == rev) ?? throw new UserError("Этой версии уже нет.", 404);
            n.Olds.Remove(o);
            n.Olds.Insert(0, new Old(n.Key, n.Size, n.Time, n.By, n.Rev));
            (n.Key, n.Size, n.Time, n.By, n.Rev) = (o.Key, o.Size, DateTimeOffset.UtcNow, u.Name, n.Rev + 1);
            Save(space);
            return Show(u, space, n);
        }
    }

    public List<Note> Notes(User u, string id) { lock (_lock) return [.. File(u, id).Notes]; }
    public List<Note> Say(User u, string id, string by, string? text, string? quote)
    {
        text = (text ?? "").Trim();
        if (text.Length is 0 or > 2000) throw new UserError("Комментарий: от 1 до 2000 символов.");
        lock (_lock)
        {
            var (space, n) = Find(u, id);
            if (n.Dir) throw new UserError("Это папка.");
            if (n.Notes.Count >= MaxNotes) throw new UserError("Слишком много комментариев. Удалите старые.");
            quote = (quote ?? "").Trim();
            n.Notes.Add(new Note(Guid.NewGuid().ToString("N"), by, text, quote.Length > 300 ? quote[..300] : quote, DateTimeOffset.UtcNow));
            Save(space);
            return [.. n.Notes];
        }
    }
    public List<Note> Unsay(User u, string id, string note)
    {
        lock (_lock)
        {
            var (space, n) = Find(u, id);
            n.Notes.RemoveAll(x => x.Id == note);
            Save(space);
            return [.. n.Notes];
        }
    }

    List<Node> Tree(string space, Node top)
    {
        var all = new List<Node> { top };
        for (var i = 0; i < all.Count; i++) all.AddRange(Space(space).Values.Where(n => n.Parent == all[i].Id));
        return all;
    }

    /// <summary>Имя, место или корзина. Меняется только то, что передано.</summary>
    public View Edit(User u, string id, string? name, string? at, string? parent, bool? trashed)
    {
        lock (_lock)
        {
            var (space, n) = Find(u, id);
            if (name != null)
            {
                name = Clean(name);
                if (Same(space, n.Parent, name, n.Id) != null) throw new UserError("Такое имя уже есть.");
                n.Name = name;
            }
            if (at != null)
            {
                var to = Real(u, at);
                Folder(to, parent ??= "");
                var tree = Tree(space, n);
                if (tree.Any(x => x.Id == parent)) throw new UserError("Нельзя поместить папку в неё саму.");
                n.Name = Free(to, parent, n.Name, n.Dir, n.Id);
                n.Parent = parent;
                if (to != space)
                {
                    // сначала в новом месте, потом в старом: при сбое файл окажется в двух списках, но не пропадёт
                    foreach (var x in tree) Space(to)[x.Id] = x;
                    Save(to);
                    foreach (var x in tree) Space(space).Remove(x.Id);
                    Save(space);
                    space = to;
                }
            }
            if (trashed == true) n.Trashed = DateTimeOffset.UtcNow;
            if (trashed == false && n.Trashed != null)
            {
                // папку, где лежал файл, могли удалить: тогда возвращаем в корень
                for (var p = n.Parent; p != "";)
                {
                    if (!Space(space).TryGetValue(p, out var up) || up.Trashed != null) { n.Parent = ""; break; }
                    p = up.Parent;
                }
                n.Trashed = null;
                n.Name = Free(space, n.Parent, n.Name, n.Dir, n.Id);
            }
            Save(space);
            return Show(u, space, n);
        }
    }

    /// <summary>Удаляет насовсем то, что уже в корзине. Возвращает ключи содержимого.</summary>
    public List<string> Purge(User u, string id)
    {
        lock (_lock)
        {
            var (space, n) = Find(u, id);
            if (n.Trashed == null) throw new UserError("Сначала переместите в корзину.");
            return Drop(space, n);
        }
    }
    List<string> Drop(string space, Node n)
    {
        var tree = Tree(space, n);
        foreach (var x in tree) Space(space).Remove(x.Id);
        Save(space);
        return tree.Where(x => x.Key != "").SelectMany(x => x.Olds.Select(o => o.Key).Prepend(x.Key)).ToList();
    }
    /// <summary>Все живые файлы человека с путём папки: «Мои/Договоры».</summary>
    public List<(Node Node, string Folder)> Tree(User u)
    {
        lock (_lock)
        {
            var all = new List<(Node, string)>();
            void Walk(string space, string parent, string path)
            {
                foreach (var n in Space(space).Values.Where(n => n.Parent == parent && n.Trashed == null).ToList())
                    if (n.Dir) Walk(space, n.Id, path + "/" + n.Name);
                    else all.Add((new Node { Id = n.Id, Parent = parent, Name = n.Name, Key = n.Key, Size = n.Size, Rev = n.Rev }, path)); // снимок: отправка идёт вне замка
            }
            Walk(u.Id, "", "Мои");
            Walk(Shared, "", "Общие");
            return all;
        }
    }
    public List<string> Expired()
    {
        lock (_lock)
        {
            var keys = new List<string>();
            foreach (var s in _spaces.Keys.ToList())
                foreach (var n in _spaces[s].Values.Where(n => n.Trashed + Keep < DateTimeOffset.UtcNow).ToList())
                    if (_spaces[s].ContainsKey(n.Id)) keys.AddRange(Drop(s, n));
            return keys;
        }
    }
}
