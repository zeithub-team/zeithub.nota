using System;
using Avalonia;

namespace Nota;

internal static class Program
{
	[STAThread]
	public static void Main(string[] args)
	{
		Environment.SetEnvironmentVariable("WEBVIEW2_DEFAULT_BACKGROUND_COLOR", "0xFF0A0C0B");
		BuildAvaloniaApp().StartWithClassicDesktopLifetime(args);
	}

	public static AppBuilder BuildAvaloniaApp()
	{
		return AppBuilder.Configure<App>().UsePlatformDetect();
	}
}
