using System;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;

namespace Nota;

internal static class SystemFiles
{
	[StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
	private struct FileOp
	{
		public nint Window;

		public uint Func;

		public string From;

		public string? To;

		public ushort Flags;

		[MarshalAs(UnmanagedType.Bool)]
		public bool Aborted;

		public nint Mappings;

		public string? Title;
	}

	[DllImport("shell32.dll", CharSet = CharSet.Unicode)]
	private static extern int SHFileOperation(ref FileOp op);

	public static void Trash(string path)
	{
		if (!OperatingSystem.IsWindows())
		{
			Run("gio", "trash", "--", path);
			return;
		}
		FileOp op = new FileOp
		{
			Func = 3u,
			From = path + "\0",
			Flags = 16468
		};
		if (SHFileOperation(ref op) == 0 && !op.Aborted)
		{
			return;
		}
		throw new IOException("Не удалось переместить в корзину.");
	}

	public static void Reveal(string path)
	{
		if (OperatingSystem.IsWindows())
		{
			Process.Start(new ProcessStartInfo("explorer.exe", "/select,\"" + path + "\""));
			return;
		}
		Run("xdg-open", Path.GetDirectoryName(path));
	}

	private static void Run(string file, params string[] args)
	{
		try
		{
			using Process process = Process.Start(new ProcessStartInfo(file, args)
			{
				RedirectStandardError = true
			});
			process.WaitForExit();
			if (process.ExitCode != 0)
			{
				throw new IOException("Система не смогла выполнить действие.");
			}
		}
		catch (Win32Exception)
		{
			throw new IOException("Не найдена программа " + file + ".");
		}
	}
}
