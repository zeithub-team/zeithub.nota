using System;

namespace Nota.Server;

public record CloudNode(string Id, string Name, bool Dir, int Rev, string By, DateTimeOffset Time, DateTimeOffset? Trashed);
