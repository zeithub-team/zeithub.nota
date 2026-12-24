using System;

namespace Nota.Server;

public class UserError : Exception
{
	public UserError(string text)
		: base(text)
	{
	}
}
