using System;
using System.Runtime.InteropServices;
using System.Text;

namespace Nota.Server;

internal static class Secret
{
	private struct Blob
	{
		public int Size;

		public nint Data;
	}

	[DllImport("crypt32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
	private static extern bool CryptProtectData(ref Blob input, string? about, nint entropy, nint reserved, nint prompt, int flags, out Blob output);

	[DllImport("crypt32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
	private static extern bool CryptUnprotectData(ref Blob input, nint about, nint entropy, nint reserved, nint prompt, int flags, out Blob output);

	[DllImport("kernel32.dll")]
	private static extern nint LocalFree(nint p);

	public static string Hide(string s)
	{
		return Convert.ToBase64String(Run(Encoding.UTF8.GetBytes(s), hide: true));
	}

	public static string Reveal(string s)
	{
		if (!(s == ""))
		{
			return Encoding.UTF8.GetString(Run(Convert.FromBase64String(s), hide: false));
		}
		return "";
	}

	private static byte[] Run(byte[] data, bool hide)
	{
		if (!OperatingSystem.IsWindows())
		{
			return data;
		}
		GCHandle gCHandle = GCHandle.Alloc(data, GCHandleType.Pinned);
		try
		{
			Blob input = new Blob
			{
				Size = data.Length,
				Data = gCHandle.AddrOfPinnedObject()
			};
			if (!(hide ? CryptProtectData(ref input, null, 0, 0, 0, 1, out var output) : CryptUnprotectData(ref input, 0, 0, 0, 0, 1, out output)))
			{
				throw new InvalidOperationException("DPAPI: " + Marshal.GetLastWin32Error());
			}
			try
			{
				byte[] array = new byte[output.Size];
				Marshal.Copy(output.Data, array, 0, array.Length);
				return array;
			}
			finally
			{
				LocalFree(output.Data);
			}
		}
		finally
		{
			gCHandle.Free();
		}
	}
}
