using System.Collections.Generic;

namespace Nota.Server;

public class CloudState
{
	/// <summary>Адрес сервера, например https://nota.example.com</summary>
	public string Site { get; set; } = "";

	public string Token { get; set; } = "";

	public string Email { get; set; } = "";

	public string Name { get; set; } = "";

	public bool Fresh { get; set; }

	public bool Sync { get; set; } = true;

	public Dictionary<string, Tie> Ties { get; set; } = new Dictionary<string, Tie>();
}
