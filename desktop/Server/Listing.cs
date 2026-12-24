using System.Collections.Generic;

namespace Nota.Server;

public record Listing(List<Crumb> Crumbs, List<Item> Items, bool Cut);
