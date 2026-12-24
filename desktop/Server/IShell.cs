using System.Collections.Generic;
using System.Threading.Tasks;

namespace Nota.Server;

public interface IShell
{
	Task<IReadOnlyList<string>> PickFiles();

	Task<string?> PickFolder();

	Task<string?> PickSave(string name);

	void Window(string action);

	void Reveal(string path);

	void Trash(string path);
}
