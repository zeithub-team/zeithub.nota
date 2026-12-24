namespace Nota.Server;

public record Item(string Id, string Name, bool Dir, long Size, long Time, bool Opens, string Folder);
