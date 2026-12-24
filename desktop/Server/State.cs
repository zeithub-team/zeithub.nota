using System.Collections.Generic;

namespace Nota.Server;

public class State
{
	public List<string> Recent { get; set; } = new List<string>();

	public List<string> Starred { get; set; } = new List<string>();

	public List<string> Roots { get; set; } = new List<string>();

	public string Theme { get; set; } = "emerald";

	public string Layout { get; set; } = "studio";
}
