using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Threading.Tasks;
using Avalonia;
using Avalonia.Controls;
using Avalonia.Markup.Xaml;
using Avalonia.Platform.Storage;
using Avalonia.Threading;
using Nota.Server;

namespace Nota;

public partial class MainWindow : Window, IShell
{
	// NOTA_DATA: другая папка настроек (проверка, две копии программы)
	private static readonly string DataDir = Environment.GetEnvironmentVariable("NOTA_DATA") ?? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "zeithub.nota");

	private readonly string[] _args;

	private NotaHost? _host;

	private string _origin = "";

	private NativeWebView Web => this.FindControl<NativeWebView>("Web")!;

	private StackPanel Splash => this.FindControl<StackPanel>("Splash")!;

	private ProgressBar SplashBar => this.FindControl<ProgressBar>("SplashBar")!;

	private TextBlock Error => this.FindControl<TextBlock>("Error")!;

	public MainWindow()
		: this(Array.Empty<string>())
	{
	}

	public MainWindow(string[] args)
	{
		_args = args;
		AvaloniaXamlLoader.Load(this);
		if (!OperatingSystem.IsWindows())
		{
			base.WindowDecorations = WindowDecorations.BorderOnly;
		}
		Web.NavigationCompleted += delegate
		{
			Dispatcher.UIThread.Post(delegate
			{
				Splash.IsVisible = false;
				Web.IsVisible = true;
			});
		};
		Web.EnvironmentRequested += delegate(object? _, WebViewEnvironmentRequestedEventArgs a)
		{
			string value = Path.Combine(DataDir, "webview");
			a.GetType().GetProperty("UserDataFolder")?.SetValue(a, value);
			a.GetType().GetProperty("BaseDataDirectory")?.SetValue(a, value);
		};
		Web.NavigationStarted += delegate(object? _, WebViewNavigationStartingEventArgs e)
		{
			string url = e.Request?.ToString() ?? "";
			if (!IsOwn(url))
			{
				e.Cancel = true;
				OpenExternal(url);
			}
		};
		Web.NewWindowRequested += delegate(object? _, WebViewNewWindowRequestedEventArgs e)
		{
			e.Handled = true;
			OpenExternal(e.Request?.ToString() ?? "");
		};
		base.Closing += delegate(object? _, WindowClosingEventArgs e)
		{
			NotaHost host = _host;
			if (host != null && host.Dirty)
			{
				e.Cancel = true;
				_ = Web.InvokeScript("closeWindow()");
			}
		};
		base.Opened += async delegate
		{
			await StartAsync();
		};
		base.Closed += async delegate
		{
			if (_host != null)
			{
				await _host.DisposeAsync();
			}
		};
	}

	private bool IsOwn(string url)
	{
		if (!url.StartsWith("about:") && !url.StartsWith("blob:" + _origin))
		{
			return url.StartsWith(_origin + "/");
		}
		return true;
	}

	private async Task StartAsync()
	{
		try
		{
			_host = await NotaHost.StartAsync(Path.Combine(AppContext.BaseDirectory, "web"), DataDir, this);
			string[] args = _args;
			foreach (string path in args)
			{
				_host.OpenAtStart(path);
			}
			_origin = _host.Origin;
			Web.Navigate(new Uri(_host.BootUrl));
		}
		catch (Exception ex)
		{
			Web.IsVisible = false;
			StackPanel splash = Splash;
			bool isVisible = (Error.IsVisible = true);
			splash.IsVisible = isVisible;
			SplashBar.IsVisible = false;
			Error.Text = "Не удалось запустить программу: " + ex.Message;
		}
	}

	public Task<IReadOnlyList<string>> PickFiles()
	{
		return Dispatcher.UIThread.InvokeAsync((Func<Task<IReadOnlyList<string>>>)(async () => (await base.StorageProvider.OpenFilePickerAsync(new FilePickerOpenOptions
		{
			Title = "Открыть документ",
			AllowMultiple = true,
			FileTypeFilter = new FilePickerFileType[]
			{
				new FilePickerFileType("Документы")
				{
					Patterns = NotaHost.Types.Keys.Select((string x) => "*" + x).ToArray()
				},
				new FilePickerFileType("Все файлы")
				{
					Patterns = new[] { "*" }
				}
			}
		})).Select((IStorageFile f) => f.TryGetLocalPath()).OfType<string>().ToList()));
	}

	public Task<string?> PickFolder()
	{
		return Dispatcher.UIThread.InvokeAsync(async () => (await base.StorageProvider.OpenFolderPickerAsync(new FolderPickerOpenOptions
		{
			Title = "Добавить папку"
		})).FirstOrDefault()?.TryGetLocalPath());
	}

	public Task<string?> PickSave(string name)
	{
		return Dispatcher.UIThread.InvokeAsync(async () => (await base.StorageProvider.SaveFilePickerAsync(new FilePickerSaveOptions
		{
			Title = "Сохранить как",
			SuggestedFileName = name,
			DefaultExtension = Path.GetExtension(name).TrimStart('.')
		}))?.TryGetLocalPath());
	}

	void IShell.Window(string action)
	{
		Dispatcher.UIThread.Post(delegate
		{
			Control(action);
		});
	}

	public void Trash(string path)
	{
		SystemFiles.Trash(path);
	}

	public void Reveal(string path)
	{
		SystemFiles.Reveal(path);
	}

	[DllImport("user32.dll")]
	private static extern bool ReleaseCapture();

	[DllImport("user32.dll")]
	private static extern nint SendMessage(nint h, int msg, nint w, nint l);

	private void Control(string action)
	{
		switch (action)
		{
		case "min":
			base.WindowState = WindowState.Minimized;
			break;
		case "max":
			base.WindowState = ((base.WindowState != WindowState.Maximized) ? WindowState.Maximized : WindowState.Normal);
			break;
		case "close":
			Close();
			break;
		case "drag":
			if (OperatingSystem.IsWindows())
			{
				nint? num = TryGetPlatformHandle()?.Handle;
				if (num.HasValue)
				{
					nint valueOrDefault = num.GetValueOrDefault();
					ReleaseCapture();
					SendMessage(valueOrDefault, 161, 2, IntPtr.Zero);
				}
			}
			break;
		}
	}

	private static void OpenExternal(string url)
	{
		Uri result;
		bool flag = !Uri.TryCreate(url, UriKind.Absolute, out result);
		if (!flag)
		{
			bool flag2;
			switch (result.Scheme)
			{
			case "http":
			case "https":
			case "mailto":
				flag2 = true;
				break;
			default:
				flag2 = false;
				break;
			}
			flag = !flag2;
		}
		if (flag)
		{
			return;
		}
		try
		{
			Process.Start(new ProcessStartInfo(result.AbsoluteUri)
			{
				UseShellExecute = true
			});
		}
		catch
		{
		}
	}
}
