using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Security.Cryptography;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Server.Kestrel.Core;
using Microsoft.Extensions.FileProviders;
using Microsoft.Extensions.Logging;

namespace Nota.Server;

public sealed class NotaHost : IAsyncDisposable
{
	private sealed class CloudError : UserError
	{
		public int Code { get; }

		public CloudError(int code, string text) : base(text)
		{
			Code = code;
		}
	}

	private const long MaxCloud = 94371840L;

	// адрес своего сервера вводят при входе; NOTA_SITE только подставляет его в форму
	private static readonly string Preset = Environment.GetEnvironmentVariable("NOTA_SITE") ?? "";

	private static readonly JsonSerializerOptions Web = new JsonSerializerOptions(JsonSerializerDefaults.Web);

	private static readonly string[] Allowed = new string[3] { "disk", "links", "mirrors" };

	private readonly HttpClient _net = new HttpClient
	{
		Timeout = TimeSpan.FromMinutes(10.0)
	};

	private readonly SemaphoreSlim _turn = new SemaphoreSlim(1);

	private CloudState _cloud = new CloudState();

	private string _cloudFile = "";

	private string _cache = "";

	private string _token = "";

	private Timer? _watch;

	private const int MaxItems = 5000;

	private const int MaxFound = 500;

	private static readonly EnumerationOptions Quiet = new EnumerationOptions
	{
		IgnoreInaccessible = true,
		AttributesToSkip = (FileAttributes.Hidden | FileAttributes.System)
	};

	private static readonly EnumerationOptions Deep = new EnumerationOptions
	{
		IgnoreInaccessible = true,
		RecurseSubdirectories = true,
		AttributesToSkip = (FileAttributes.Hidden | FileAttributes.System | FileAttributes.ReparsePoint)
	};

	private static readonly StringComparison PathCase = (OperatingSystem.IsWindows() ? StringComparison.OrdinalIgnoreCase : StringComparison.Ordinal);

	private static readonly char[] BadChars;

	private const string Cookie = "nota_session";

	private const int MaxRecent = 12;

	private const string Csp = "default-src 'none'; script-src 'self'; worker-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; media-src 'self' blob:; frame-src 'self' blob:; base-uri 'none'; form-action 'none'";

	public static readonly Dictionary<string, string> Types;

	private static readonly HashSet<string> Editable;

	private readonly WebApplication _app;

	private readonly IShell _shell;

	private readonly string _stateFile;

	private readonly ConcurrentDictionary<string, string> _paths = new ConcurrentDictionary<string, string>();

	private readonly ConcurrentDictionary<string, string> _ids = new ConcurrentDictionary<string, string>();

	private readonly ConcurrentQueue<Doc> _startup = new ConcurrentQueue<Doc>();

	private readonly object _lock = new object();

	private readonly State _state = new State();

	public string Origin { get; private set; } = "";

	public string BootUrl { get; private set; } = "";

	public bool Dirty { get; private set; }

	private void StartCloud(string dataDir)
	{
		_cloudFile = Path.Combine(dataDir, "cloud.json");
		_cache = Path.GetFullPath(Path.Combine(dataDir, "cloud"));
		try
		{
			_cloud = JsonSerializer.Deserialize<CloudState>(File.ReadAllText(_cloudFile)) ?? new CloudState();
			// вход без адреса сервера остался от прежних версий: куда его отправлять, неизвестно
			_token = _cloud.Site == "" ? "" : Secret.Reveal(_cloud.Token);
		}
		catch
		{
		}
		_watch = new Timer(delegate(object? _)
		{
			_ = Catch();
		}, null, TimeSpan.FromSeconds(20.0), TimeSpan.FromSeconds(60.0));
	}

	private const string NotServer = "По этому адресу нет сервера zeithub.nota. Проверьте адрес.";

	/// <summary>Адрес сервера из того, что ввёл человек. Без шифрования (http) пускаем только на этот же компьютер: по сети идёт пароль.</summary>
	private static string SiteOf(string? text)
	{
		text = (text ?? "").Trim();
		if (text == "")
		{
			throw new UserError("Введите адрес своего сервера.");
		}
		if (!text.Contains("://"))
		{
			text = "https://" + text;
		}
		if (!Uri.TryCreate(text, UriKind.Absolute, out Uri? uri) || uri.Host == "" || uri.Scheme is not ("https" or "http"))
		{
			throw new UserError("Адрес сервера выглядит так: nota.example.com");
		}
		if (uri.Scheme == "http" && !uri.IsLoopback)
		{
			throw new UserError("Нужен адрес с https://, иначе пароль пойдёт по сети открытым.");
		}
		return uri.Scheme + "://" + uri.Authority;
	}

	private void SaveCloud()
	{
		lock (_lock)
		{
			File.WriteAllText(_cloudFile, JsonSerializer.Serialize(_cloud));
		}
	}

	private Tie? TieOf(string path)
	{
		lock (_lock)
		{
			return _cloud.Ties.GetValueOrDefault(path);
		}
	}

	private void SetTie(string path, Tie? tie)
	{
		lock (_lock)
		{
			if (tie == null)
			{
				_cloud.Ties.Remove(path);
			}
			else
			{
				_cloud.Ties[path] = tie;
			}
			SaveCloud();
		}
	}

	private static (long Size, long Time) Look(string path)
	{
		FileInfo fileInfo = new FileInfo(path);
		return (Size: fileInfo.Length, Time: fileInfo.LastWriteTimeUtc.Ticks);
	}

	private static bool Same(string path, Tie t)
	{
		(long, long) tuple = Look(path);
		long size = t.Size;
		long time = t.Time;
		if (tuple.Item1 == size)
		{
			return tuple.Item2 == time;
		}
		return false;
	}

	private HttpRequestMessage Ask(HttpMethod method, string path, HttpContent? body = null)
	{
		HttpRequestMessage httpRequestMessage = new HttpRequestMessage(method, _cloud.Site + "/api/" + path);
		httpRequestMessage.Content = body;
		httpRequestMessage.Headers.Authorization = new AuthenticationHeaderValue("Bearer", _token);
		return httpRequestMessage;
	}

	private async Task<HttpResponseMessage> Go(HttpRequestMessage req)
	{
		HttpResponseMessage res;
		try
		{
			res = await _net.SendAsync(req, HttpCompletionOption.ResponseHeadersRead);
		}
		catch (Exception ex) when (ex is HttpRequestException || ex is TaskCanceledException)
		{
			throw new CloudError(0, "Нет связи с облаком.");
		}
		if (res.IsSuccessStatusCode)
		{
			return res;
		}
		if (res.StatusCode == HttpStatusCode.Unauthorized)
		{
			Forget();
		}
		string text = null;
		try
		{
			text = (await res.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("error").GetString();
		}
		catch
		{
		}
		res.Dispose();
		throw new CloudError((int)res.StatusCode, text ?? $"Облако ответило ошибкой {res.StatusCode}.");
	}

	private async Task<T> Json<T>(HttpRequestMessage req)
	{
		using HttpResponseMessage res = await Go(req);
		return await res.Content.ReadFromJsonAsync<T>(Web);
	}

	private void Forget()
	{
		lock (_lock)
		{
			string token = (_cloud.Token = "");
			_token = token;
			SaveCloud();
		}
	}

	private async Task Catch()
	{
		if (_token == "")
		{
			return;
		}
		List<string> list2;
		lock (_lock)
		{
			Dictionary<string, Tie>.KeyCollection keys = _cloud.Ties.Keys;
			List<string> list = new List<string>(keys.Count);
			foreach (string item in keys)
			{
				list.Add(item);
			}
			list2 = list;
		}
		foreach (string item2 in list2)
		{
			try
			{
				if (File.Exists(item2))
				{
					Tie tie = TieOf(item2);
					if ((object)tie != null && !Same(item2, tie))
					{
						await Push(item2);
					}
				}
			}
			catch (Exception ex) when (ex is UserError || ex is IOException || ex is UnauthorizedAccessException)
			{
				return;
			}
		}
	}

	private void PushLater(string path)
	{
		Task.Run(async delegate
		{
			try
			{
				if (_token != "" && (_cloud.Sync || TieOf(path) != null))
				{
					await Push(path);
				}
			}
			catch (Exception ex) when (ex is UserError || ex is IOException || ex is UnauthorizedAccessException)
			{
			}
		});
	}

	private async Task<string?> Push(string path)
	{
		await _turn.WaitAsync();
		try
		{
			Tie tie = TieOf(path);
			(long Size, long Time) now = Look(path);
			if (tie != null && Same(path, tie))
			{
				return null;
			}
			if (now.Size > 94371840)
			{
				throw new UserError("Файл больше 90 МБ, в облако не поместится.");
			}
			string note = null;
			CloudNode node;
			if (tie == null)
			{
				node = await Add(Path.GetFileName(path));
			}
			else
			{
				try
				{
					node = await Json<CloudNode>(Ask(HttpMethod.Put, $"disk/file/{tie.Id}?rev={tie.Rev}", Body(path)));
				}
				catch (CloudError cloudError) when (cloudError.Code is 404 or 409)
				{
					node = await Add((cloudError.Code == 404) ? Path.GetFileName(path) : (Path.GetFileNameWithoutExtension(path) + " (с компьютера)" + Path.GetExtension(path)));
					note = ((cloudError.Code == 409) ? ("Файл изменили на другом устройстве, поэтому ваши правки в облаке лежат рядом: " + node.Name) : null);
				}
			}
			SetTie(path, new Tie(node.Id, node.Rev, now.Size, now.Time, tie?.Cached ?? false));
			return note;
		}
		finally
		{
			_turn.Release();
		}
		async Task<CloudNode> Add(string name)
		{
			CloudNode cloudNode = await Json<CloudNode>(Ask(HttpMethod.Post, "disk/folder", JsonContent.Create(new
			{
				space = "my",
				parent = "",
				name = "Компьютер",
				reuse = true
			})));
			return await Json<CloudNode>(Ask(HttpMethod.Post, "disk/file?space=my&parent=" + cloudNode.Id + "&name=" + Uri.EscapeDataString(name), Body(path)));
		}
	}

	private static StreamContent Body(string path)
	{
		FileStream fileStream = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
		StreamContent streamContent = new StreamContent(fileStream);
		streamContent.Headers.ContentLength = fileStream.Length;
		return streamContent;
	}

	private async Task<string?> PushSaved(string path)
	{
		if (_token == "" || TieOf(path) == null)
		{
			return null;
		}
		try
		{
			return await Push(path);
		}
		catch (CloudError cloudError) when (cloudError.Code == 0)
		{
			return "Сохранено на компьютере. В облако отправлю, когда появится связь.";
		}
		catch (UserError userError)
		{
			return "Сохранено на компьютере, но не в облаке: " + userError.Message;
		}
	}

	private async Task<string> Fetch(string id, string? to)
	{
		using HttpResponseMessage res = await Go(Ask(HttpMethod.Get, "disk/file/" + Uri.EscapeDataString(id)));
		string text = res.Content.Headers.ContentDisposition?.FileNameStar ?? "файл";
		char[] badChars = BadChars;
		foreach (char oldChar in badChars)
		{
			text = text.Replace(oldChar, '_');
		}
		string path = to ?? Path.Combine(_cache, Path.GetFileName(id), Path.GetFileName(text));
		Directory.CreateDirectory(Path.GetDirectoryName(path));
		await _turn.WaitAsync();
		try
		{
			await using (Stream body = await res.Content.ReadAsStreamAsync())
			{
				await Overwrite(path, body);
			}
			var (size, time) = Look(path);
			SetTie(path, new Tie(id, int.Parse(res.Headers.GetValues("X-Rev").First()), size, time, to == null));
			return path;
		}
		finally
		{
			_turn.Release();
		}
	}

	private async Task<CloudNode?> NodeOf(string id)
	{
		return (await Json<JsonElement>(Ask(HttpMethod.Get, "disk"))).GetProperty("items").Deserialize<List<CloudNode>>(Web).Find((CloudNode n) => n.Id == id && !n.Trashed.HasValue);
	}

	private async Task<string> OpenCloud(string id)
	{
		string have;
		lock (_lock)
		{
			have = _cloud.Ties.FirstOrDefault<KeyValuePair<string, Tie>>((KeyValuePair<string, Tie> t) => t.Value.Id == id && t.Value.Cached && File.Exists(t.Key)).Key;
		}
		if (have != null)
		{
			Tie tie = TieOf(have);
			if ((object)tie != null && !Same(have, tie))
			{
				try
				{
					await Push(have);
				}
				catch (CloudError cloudError) when (cloudError.Code == 0)
				{
				}
				return have;
			}
		}
		try
		{
			bool flag = have != null;
			CloudNode cloudNode = default(CloudNode);
			if (flag)
			{
				cloudNode = await NodeOf(id);
				flag = (object)cloudNode != null;
			}
			if (flag && cloudNode.Rev == TieOf(have).Rev)
			{
				return have;
			}
			return await Fetch(id, null);
		}
		catch (CloudError cloudError2) when (cloudError2.Code == 0 && have != null)
		{
			return have;
		}
	}

	private void MapCloud(WebApplication app)
	{
		app.MapGet("/cloud/state", new Func<object>(State));
		app.MapPost("/cloud/login", (Func<CloudLogin, Task<IResult>>)((CloudLogin b) => Try(async delegate
		{
			string site = SiteOf(b.Site);
			JsonElement jsonElement;
			try
			{
				jsonElement = await Json<JsonElement>(new HttpRequestMessage(HttpMethod.Post, site + "/api/login")
				{
					Content = JsonContent.Create(new
					{
						Email = b.Email,
						Password = b.Password,
						app = true
					})
				});
			}
			catch (CloudError e) when (e.Code is 404 or 405)
			{
				throw new UserError(NotServer);
			}
			if (jsonElement.ValueKind != JsonValueKind.Object || !jsonElement.TryGetProperty("user", out JsonElement property))
			{
				throw new UserError(NotServer);
			}
			lock (_lock)
			{
				_token = jsonElement.GetProperty("token").GetString();
				string text = property.GetProperty("email").GetString();
				if (text != _cloud.Email || (_cloud.Site != "" && site != _cloud.Site))
				{
					_cloud.Ties = new Dictionary<string, Tie>();
				}
				_cloud.Site = site;
				CloudState cloud = _cloud;
				CloudState cloud2 = _cloud;
				CloudState cloud3 = _cloud;
				CloudState cloud4 = _cloud;
				CloudState cloud5 = _cloud;
				string token = Secret.Hide(_token);
				string email = text;
				string name = property.GetProperty("name").GetString();
				bool boolean = property.GetProperty("fresh").GetBoolean();
				bool sync = b.Sync;
				cloud.Token = token;
				cloud2.Email = email;
				cloud3.Name = name;
				cloud4.Fresh = boolean;
				cloud5.Sync = sync;
				SaveCloud();
			}
			return State();
		})));
		app.MapPost("/cloud/logout", (Func<Task<IResult>>)(() => Try(async delegate
		{
			try
			{
				(await Go(Ask(HttpMethod.Post, "logout"))).Dispose();
			}
			catch (CloudError)
			{
			}
			Forget();
			return State();
		})));
		app.MapPost("/cloud/sync/{on:bool}", (Action<bool>)delegate(bool on)
		{
			_cloud.Sync = on;
			SaveCloud();
		});
		app.MapPost("/cloud/api/password", (Func<JsonElement, Task<IResult>>)((JsonElement b) => Try(async delegate
		{
			JsonElement jsonElement = await Json<JsonElement>(Ask(HttpMethod.Post, "password", JsonContent.Create(b)));
			lock (_lock)
			{
				_token = jsonElement.GetProperty("token").GetString();
				CloudState cloud = _cloud;
				CloudState cloud2 = _cloud;
				string token = Secret.Hide(_token);
				cloud.Token = token;
				cloud2.Fresh = false;
				SaveCloud();
			}
			return new { };
		})));
		app.Map("/cloud/api/{root}/{**rest}", (Func<HttpContext, string, string, Task<IResult>>)async delegate(HttpContext c, string root, string? rest)
		{
			if (!Allowed.Contains(root))
			{
				return Results.NotFound();
			}
			HttpContent httpContent = null;
			long? contentLength = c.Request.ContentLength;
			if (contentLength.HasValue)
			{
				long valueOrDefault = contentLength.GetValueOrDefault();
				if (!HttpMethods.IsGet(c.Request.Method))
				{
					httpContent = new StreamContent(c.Request.Body);
					httpContent.Headers.ContentLength = valueOrDefault;
					string contentType = c.Request.ContentType;
					if (contentType != null && MediaTypeHeaderValue.TryParse(contentType, out MediaTypeHeaderValue parsedValue))
					{
						httpContent.Headers.ContentType = parsedValue;
					}
				}
			}
			HttpResponseMessage httpResponseMessage;
			try
			{
				HttpClient net = _net;
				HttpMethod method = new HttpMethod(c.Request.Method);
				string value = c.Request.Path.Value;
				int length = "/cloud/api/".Length;
				httpResponseMessage = await net.SendAsync(Ask(method, value.Substring(length, value.Length - length).TrimEnd('/') + c.Request.QueryString, httpContent), HttpCompletionOption.ResponseHeadersRead, c.RequestAborted);
			}
			catch (Exception ex) when (ex is HttpRequestException || ex is TaskCanceledException)
			{
				return Results.Json(new
				{
					error = "Нет связи с облаком."
				}, (JsonSerializerOptions?)null, (string?)null, (int?)503);
			}
			c.Response.RegisterForDispose(httpResponseMessage);
			if (httpResponseMessage.StatusCode == HttpStatusCode.Unauthorized)
			{
				Forget();
			}
			c.Response.StatusCode = (int)httpResponseMessage.StatusCode;
			c.Response.ContentType = httpResponseMessage.Content.Headers.ContentType?.ToString();
			if (httpResponseMessage.StatusCode != HttpStatusCode.NoContent)
			{
				await httpResponseMessage.Content.CopyToAsync(c.Response.Body, c.RequestAborted);
			}
			return Results.Empty;
		});
		app.MapPost("/cloud/open/{id}", (Func<string, Task<IResult>>)((string id) => Try(async delegate
		{
			string path = await OpenCloud(id);
			return Register(path);
		})));
		app.MapPost("/cloud/download/{id}", (Func<string, string, Task<IResult>>)((string id, string name) => Try(async delegate
		{
			string path = await _shell.PickSave(name);
			if (path == null)
			{
				return (object?)null;
			}
			using HttpResponseMessage res = await Go(Ask(HttpMethod.Get, "disk/file/" + Uri.EscapeDataString(id)));
			object result;
			await using (Stream body = await res.Content.ReadAsStreamAsync())
			{
				await Overwrite(path, body);
				result = true;
			}
			return result;
		})));
		app.MapGet("/cloud/of/{doc}", (Func<string, Task<IResult>>)((string doc) => Try(async delegate
		{
			if (!(_token == "") && _paths.TryGetValue(doc, out string p))
			{
				Tie t = TieOf(p);
				if ((object)t != null)
				{
					CloudNode cloudNode;
					try
					{
						cloudNode = await NodeOf(t.Id);
					}
					catch (CloudError)
					{
						return new
						{
							Id = t.Id,
							newer = false
						};
					}
					if (cloudNode == null)
					{
						return (object?)null;
					}
					return new
					{
						Id = t.Id,
						newer = (cloudNode.Rev > t.Rev && File.Exists(p) && Same(p, t)),
						Cached = t.Cached,
						By = cloudNode.By,
						Time = cloudNode.Time
					};
				}
			}
			return (object?)null;
		})));
		app.MapPost("/cloud/pull/{doc}", (Func<string, Task<IResult>>)((string doc) => Try(async delegate
		{
			string text = PathOf(doc);
			await Fetch(TieOf(text).Id, text);
			return true;
		})));
		app.MapPost("/cloud/add/{doc}", (Func<string, Task<IResult>>)((string doc) => Try(async delegate
		{
			string p = PathOf(doc);
			await Push(p);
			return new { TieOf(p).Id };
		})));
		string PathOf(string doc)
		{
			if (!_paths.TryGetValue(doc, out string value) || !File.Exists(value))
			{
				throw new UserError("Файл перемещён или удалён.");
			}
			return value;
		}
		object State()
		{
			return new
			{
				signed = (_token != ""),
				user = new { _cloud.Email, _cloud.Name, _cloud.Fresh },
				Sync = _cloud.Sync,
				site = _cloud.Site == "" ? Preset : _cloud.Site
			};
		}
		static async Task<IResult> Try(Func<Task<object?>> work)
		{
			try
			{
				return Results.Ok(await work());
			}
			catch (CloudError cloudError)
			{
				var data = new
				{
					error = cloudError.Message
				};
				int code = cloudError.Code;
				return Results.Json(data, (JsonSerializerOptions?)null, (string?)null, (int?)((code >= 400 && code < 600) ? cloudError.Code : 503));
			}
			catch (UserError userError)
			{
				return Results.BadRequest(new
				{
					error = userError.Message
				});
			}
			catch (JsonException)
			{
				return Results.BadRequest(new
				{
					error = NotServer
				});
			}
			catch (Exception ex) when (ex is IOException || ex is UnauthorizedAccessException)
			{
				return Results.BadRequest(new
				{
					error = "Не получилось записать файл: он занят или нет прав."
				});
			}
		}
	}

	private void MapFiles(WebApplication app)
	{
		app.MapGet("/api/roots", (Func<IResult>)(() => Guard(Roots)));
		app.MapPost("/api/roots", (Func<Task<IResult>>)async delegate
		{
			string text = await _shell.PickFolder();
			if (text != null)
			{
				AddRoot(text);
			}
			return Guard(Roots);
		});
		app.MapDelete("/api/roots/{id}", (Func<string, IResult>)((string id) => Guard(delegate
		{
			RemoveRoot(id);
			return Roots();
		})));
		app.MapGet("/api/dir/{id}", (Func<string, IResult>)((string id) => Guard(() => List(Known(id)))));
		app.MapGet("/api/find/{id}", (Func<string, string, IResult>)((string id, string q) => Guard(() => Find(Known(id), q))));
		app.MapPost("/api/mkdir/{id}", (Func<string, NameBody, IResult>)((string id, NameBody b) => Guard(() => MakeDir(Known(id), b.Name))));
		app.MapPost("/api/rename/{id}", (Func<string, NameBody, IResult>)((string id, NameBody b) => Guard(() => Rename(Inner(id), b.Name))));
		app.MapPost("/api/copy", (Func<MoveBody, IResult>)((MoveBody b) => Guard(() => Each(b.Ids, (string p) => Copy(p, Known(b.To))))));
		app.MapPost("/api/move", (Func<MoveBody, IResult>)((MoveBody b) => Guard(() => Each(b.Ids, (string p) => Move(p, Known(b.To))))));
		app.MapPost("/api/trash", (Func<IdsBody, IResult>)((IdsBody b) => Guard(() => Each(b.Ids, delegate(string p)
		{
			_shell.Trash(p);
			return p;
		}))));
		app.MapPost("/api/reveal/{id}", (Func<string, IResult>)((string id) => Guard(delegate
		{
			_shell.Reveal(Known(id));
			return true;
		})));
	}

	private static IResult Guard<T>(Func<T> work)
	{
		try
		{
			return Results.Ok(work());
		}
		catch (UserError userError)
		{
			return Results.BadRequest(new
			{
				error = userError.Message
			});
		}
		catch (UnauthorizedAccessException)
		{
			return Results.BadRequest(new
			{
				error = "Нет доступа к файлу или папке."
			});
		}
		catch (Exception ex2) when (ex2 is FileNotFoundException || ex2 is DirectoryNotFoundException)
		{
			return Results.BadRequest(new
			{
				error = "Файл или папка не найдены. Обновите список."
			});
		}
		catch (IOException ex3)
		{
			return Results.BadRequest(new
			{
				error = "Не получилось: " + ex3.Message
			});
		}
	}

	private static async Task<IResult> GuardAsync(Func<Task<IResult>> work)
	{
		try
		{
			return await work();
		}
		catch (UserError userError)
		{
			return Results.BadRequest(new
			{
				error = userError.Message
			});
		}
		catch (UnauthorizedAccessException)
		{
			return Results.BadRequest(new
			{
				error = "Нет прав на запись в этот файл."
			});
		}
		catch (IOException)
		{
			return Results.BadRequest(new
			{
				error = "Файл занят: закройте его в Excel и сохраните ещё раз."
			});
		}
	}

	private static bool Within(string path, string root)
	{
		string text = Path.TrimEndingDirectorySeparator(root);
		if (!path.Equals(text, PathCase) && !path.Equals(root, PathCase))
		{
			return path.StartsWith(Path.EndsInDirectorySeparator(text) ? text : (text + Path.DirectorySeparatorChar), PathCase);
		}
		return true;
	}

	private string? RootOf(string path)
	{
		lock (_lock)
		{
			return _state.Roots.Where((string r) => Within(path, r)).MaxBy((string r) => r.Length);
		}
	}

	private string Known(string id)
	{
		if (_paths.TryGetValue(id, out string value))
		{
			string text = RootOf(value);
			if (text != null)
			{
				string text2 = value;
				while (text2 != null && !text2.Equals(text, PathCase))
				{
					if ((File.Exists(text2) || Directory.Exists(text2)) && File.GetAttributes(text2).HasFlag(FileAttributes.ReparsePoint) && LeavesRoot(text2, text))
					{
						throw new UserError("Это ссылка на папку, которая не добавлена.");
					}
					text2 = Path.GetDirectoryName(text2);
				}
				return value;
			}
		}
		throw new UserError("Эта папка больше не добавлена.");
	}

	private static bool LeavesRoot(string link, string root)
	{
		FileSystemInfo fileSystemInfo = (Directory.Exists(link) ? ((FileSystemInfo)new DirectoryInfo(link)) : ((FileSystemInfo)new FileInfo(link)));
		if (fileSystemInfo.LinkTarget != null)
		{
			FileSystemInfo fileSystemInfo2 = fileSystemInfo.ResolveLinkTarget(returnFinalTarget: true);
			if (fileSystemInfo2 != null)
			{
				return !Within(fileSystemInfo2.FullName, root);
			}
			return true;
		}
		return false;
	}

	private string Inner(string id)
	{
		string path = Known(id);
		lock (_lock)
		{
			if (_state.Roots.Any((string r) => Within(r, path)))
			{
				throw new UserError("Это добавленная папка. Сначала уберите её из списка.");
			}
		}
		return path;
	}

	private static string Clean(string name)
	{
		name = name.Trim();
		int length = name.Length;
		if ((length > 200 || length == 0) ? true : false)
		{
			throw new UserError("Введите имя до 200 символов.");
		}
		if (name.IndexOfAny(BadChars) >= 0)
		{
			throw new UserError("В имени нельзя использовать \\ / : * ? \" < > |");
		}
		if (name.EndsWith('.'))
		{
			throw new UserError("Имя не может заканчиваться точкой.");
		}
		return name;
	}

	private void AddRoot(string path)
	{
		path = Path.GetFullPath(path);
		lock (_lock)
		{
			if (!_state.Roots.Contains(path))
			{
				_state.Roots.Add(path);
				Save();
			}
		}
	}

	private void RemoveRoot(string id)
	{
		if (!_paths.TryGetValue(id, out string value))
		{
			return;
		}
		lock (_lock)
		{
			_state.Roots.Remove(value);
			Save();
		}
	}

	private List<Item> Roots()
	{
		lock (_lock)
		{
			return (from p in _state.Roots.Where(Directory.Exists)
				select ToItem(new DirectoryInfo(p))).ToList();
		}
	}

	private Item ToItem(FileSystemInfo f)
	{
		bool flag = f is DirectoryInfo;
		return new Item(IdOf(f.FullName), f.Name, flag, flag ? 0 : ((FileInfo)f).Length, new DateTimeOffset(f.LastWriteTimeUtc).ToUnixTimeMilliseconds(), !flag && Types.ContainsKey(f.Extension), Path.GetDirectoryName(f.FullName) ?? "");
	}

	private Listing List(string path)
	{
		List<Item> list = new DirectoryInfo(path).EnumerateFileSystemInfos("*", Quiet).Take(5001).Select(ToItem)
			.ToList();
		return new Listing(Crumbs(path), list.Take(5000).ToList(), list.Count > 5000);
	}

	private List<Crumb> Crumbs(string path)
	{
		string value = RootOf(path);
		List<Crumb> list = new List<Crumb>();
		for (string text = path; text != null; text = Path.GetDirectoryName(text))
		{
			string id = IdOf(text);
			string fileName = Path.GetFileName(text);
			list.Insert(0, new Crumb(id, (fileName != null && fileName.Length > 0) ? fileName : text));
			if (text.Equals(value, PathCase))
			{
				break;
			}
		}
		return list;
	}

	private Listing Find(string path, string q)
	{
		List<Item> list = (from f in new DirectoryInfo(path).EnumerateFileSystemInfos("*", Deep)
			where f.Name.Contains(q.Trim(), StringComparison.CurrentCultureIgnoreCase)
			select f).Take(501).Select(ToItem).ToList();
		return new Listing(Crumbs(path), list.Take(500).ToList(), list.Count > 500);
	}

	private string MakeDir(string parent, string name)
	{
		string path = Path.Combine(parent, Clean(name));
		if (Path.Exists(path))
		{
			throw new UserError("Такое имя уже есть.");
		}
		Directory.CreateDirectory(path);
		return IdOf(path);
	}

	private string Rename(string path, string name)
	{
		string text = Path.Combine(Path.GetDirectoryName(path), Clean(name));
		if (text == path)
		{
			return IdOf(path);
		}
		if (Path.Exists(text) && !text.Equals(path, PathCase))
		{
			throw new UserError("Такое имя уже есть.");
		}
		if (Directory.Exists(path))
		{
			Directory.Move(path, text);
		}
		else
		{
			File.Move(path, text);
		}
		Follow(path, text);
		return IdOf(text);
	}

	private List<string> Each(List<string> ids, Func<string, string> work)
	{
		return ids.Select((string id) => IdOf(work(Inner(id)))).ToList();
	}

	private static string Free(string dir, string source)
	{
		bool num = Directory.Exists(source);
		string text = (num ? Path.GetFileName(source) : Path.GetFileNameWithoutExtension(source));
		string text2 = (num ? "" : Path.GetExtension(source));
		string text3 = Path.Combine(dir, text + text2);
		int num2 = 2;
		while (Path.Exists(text3))
		{
			text3 = Path.Combine(dir, $"{text} ({num2}){text2}");
			num2++;
		}
		return text3;
	}

	private static string Copy(string path, string toDir)
	{
		if (!Directory.Exists(path))
		{
			string text = Free(toDir, path);
			File.Copy(path, text);
			return text;
		}
		if (Within(toDir, path))
		{
			throw new UserError("Нельзя поместить папку в неё саму.");
		}
		string text2 = Free(toDir, path);
		CopyTree(new DirectoryInfo(path), text2);
		return text2;
	}

	private static void CopyTree(DirectoryInfo from, string to)
	{
		Directory.CreateDirectory(to);
		foreach (FileSystemInfo item in from.EnumerateFileSystemInfos())
		{
			if (item.LinkTarget != null)
			{
				throw new UserError("Внутри есть ссылка «" + item.Name + "», такие папки zeithub.nota не копирует.");
			}
			string text = Path.Combine(to, item.Name);
			if (item is DirectoryInfo directoryInfo)
			{
				CopyTree(directoryInfo, text);
			}
			else
			{
				((FileInfo)item).CopyTo(text);
			}
		}
	}

	private string Move(string path, string toDir)
	{
		if (Path.GetDirectoryName(path).Equals(Path.TrimEndingDirectorySeparator(toDir), PathCase))
		{
			return path;
		}
		string text;
		if (!Directory.Exists(path))
		{
			File.Move(path, text = Free(toDir, path));
		}
		else
		{
			if (Within(toDir, path))
			{
				throw new UserError("Нельзя поместить папку в неё саму.");
			}
			if (OperatingSystem.IsWindows() && !string.Equals(Path.GetPathRoot(path), Path.GetPathRoot(toDir), PathCase))
			{
				text = Copy(path, toDir);
				_shell.Trash(path);
			}
			else
			{
				Directory.Move(path, text = Free(toDir, path));
			}
		}
		Follow(path, text);
		return text;
	}

	private void Follow(string from, string to)
	{
		lock (_lock)
		{
			_state.Recent = _state.Recent.Select(Fix).Distinct().ToList();
			_state.Starred = _state.Starred.Select(Fix).Distinct().ToList();
			Save();
		}
		string Fix(string p)
		{
			if (!Within(p, from))
			{
				return p;
			}
			string text = to;
			int length = from.Length;
			return text + p.Substring(length, p.Length - length);
		}
	}

	private static Dictionary<string, string> TypeList()
	{
		Dictionary<string, string> dictionary = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase)
		{
			[".pdf"] = "application/pdf",
			[".png"] = "image/png",
			[".jpg"] = "image/jpeg",
			[".jpeg"] = "image/jpeg",
			[".gif"] = "image/gif",
			[".webp"] = "image/webp",
			[".bmp"] = "image/bmp",
			[".ico"] = "image/x-icon",
			[".avif"] = "image/avif",
			[".svg"] = "image/svg+xml",
			[".mp4"] = "video/mp4",
			[".m4v"] = "video/mp4",
			[".mov"] = "video/mp4",
			[".webm"] = "video/webm",
			[".mkv"] = "video/webm",
			[".mp3"] = "audio/mpeg",
			[".m4a"] = "audio/mp4",
			[".wav"] = "audio/wav",
			[".ogg"] = "audio/ogg",
			[".opus"] = "audio/ogg",
			[".flac"] = "audio/flac"
		};
		string[] array = "docx odt xlsx xlsm xls ods csv tsv pptx epub fb2 zip md markdown txt log json jsonl geojson ipynb xml yaml yml toml ini conf env properties html htm css scss less js mjs cjs ts tsx jsx vue cs csproj sln xaml axaml java kt kts gradle py rb php go rs c h cpp hpp cc swift dart lua r sql sh ps1 bat cmd dockerfile gitignore editorconfig diff patch srt vtt tex".Split(' ');
		foreach (string text in array)
		{
			dictionary["." + text] = "application/octet-stream";
		}
		return dictionary;
	}

	private NotaHost(WebApplication app, string dataDir, IShell shell)
	{
		_app = app;
		_shell = shell;
		_stateFile = Path.Combine(dataDir, "state.json");
		Directory.CreateDirectory(dataDir);
		try
		{
			_state = JsonSerializer.Deserialize<State>(File.ReadAllText(_stateFile)) ?? new State();
		}
		catch
		{
		}
		StartCloud(dataDir);
	}

	public static async Task<NotaHost> StartAsync(string webRoot, string dataDir, IShell shell)
	{
		WebApplicationBuilder webApplicationBuilder = WebApplication.CreateSlimBuilder();
		webApplicationBuilder.Logging.ClearProviders();
		webApplicationBuilder.WebHost.ConfigureKestrel(delegate(KestrelServerOptions k)
		{
			k.Listen(IPAddress.Loopback, 0);
			k.Limits.MaxRequestBodySize = 104857600L;
		});
		WebApplication app = webApplicationBuilder.Build();
		NotaHost host = new NotaHost(app, dataDir, shell);
		string token = Convert.ToHexString(RandomNumberGenerator.GetBytes(32));
		app.Use(async delegate(HttpContext ctx, Func<Task> next)
		{
			bool flag = ctx.Request.Path == (PathString)"/__boot" && ctx.Request.Query["t"] == token;
			bool flag2 = ctx.Request.Cookies["nota_session"] == token;
			string text = ctx.Request.Headers.Origin.ToString();
			if ("http://" + ctx.Request.Host != host.Origin || !(flag || flag2) || (text != "" && text != host.Origin))
			{
				ctx.Response.StatusCode = 403;
			}
			else
			{
				ctx.Response.Headers["X-Content-Type-Options"] = "nosniff";
				ctx.Response.Headers["Referrer-Policy"] = "no-referrer";
				ctx.Response.Headers["Cache-Control"] = "no-store";
				if (!ctx.Request.Path.StartsWithSegments("/file"))
				{
					ctx.Response.Headers["Content-Security-Policy"] = "default-src 'none'; script-src 'self'; worker-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; media-src 'self' blob:; frame-src 'self' blob:; base-uri 'none'; form-action 'none'";
				}
				await next();
			}
		});
		PhysicalFileProvider fileProvider = new PhysicalFileProvider(Path.GetFullPath(webRoot));
		app.UseDefaultFiles(new DefaultFilesOptions
		{
			FileProvider = fileProvider
		});
		app.UseStaticFiles(new StaticFileOptions
		{
			FileProvider = fileProvider
		});
		app.UseRouting();
		app.MapGet("/__boot", (Func<HttpContext, IResult>)delegate(HttpContext ctx)
		{
			ctx.Response.Cookies.Append("nota_session", token, new CookieOptions
			{
				HttpOnly = true,
				SameSite = SameSiteMode.Strict,
				Path = "/"
			});
			return Results.Redirect("/");
		});
		app.MapPost("/api/pick", (Func<Task<List<Doc>>>)(async () => (await shell.PickFiles()).Select(host.Register).OfType<Doc>().ToList()));
		app.MapPost("/api/startup", (Func<List<Doc>>)delegate
		{
			List<Doc> list = new List<Doc>();
			Doc result;
			while (host._startup.TryDequeue(out result))
			{
				list.Add(result);
			}
			return list;
		});
		app.MapGet("/api/recent", (Func<List<Doc>>)(() => host.Recent()));
		app.MapPost("/api/recent/{id}", (Func<string, IResult>)delegate(string id)
		{
			if (host._paths.TryGetValue(id, out string value))
			{
				Doc doc = host.Register(value);
				if ((object)doc != null)
				{
					return Results.Ok(doc);
				}
			}
			return Results.NotFound();
		});
		app.MapPost("/api/star/{id}", (Func<string, IResult>)delegate(string id)
		{
			Doc doc = host.ToggleStar(id);
			return ((object)doc == null) ? Results.NotFound() : Results.Ok(doc);
		});
		app.MapGet("/api/look", (Func<Look>)(() => new Look(host._state.Theme, host._state.Layout)));
		app.MapPost("/api/look", (Action<Look>)delegate(Look look)
		{
			host.SaveLook(look);
		});
		app.MapPost("/api/window/{action}", (Func<string, IResult>)delegate(string action)
		{
			bool flag;
			switch (action)
			{
			case "min":
			case "max":
			case "close":
			case "drag":
				flag = true;
				break;
			default:
				flag = false;
				break;
			}
			if (!flag)
			{
				return Results.NotFound();
			}
			shell.Window(action);
			return Results.Ok();
		});
		app.MapGet("/file/{id}/{name?}", (Func<HttpContext, string, IResult>)delegate(HttpContext ctx, string id)
		{
			if (!host._paths.TryGetValue(id, out string value) || !File.Exists(value))
			{
				return Results.NotFound();
			}
			if (!value.EndsWith(".pdf", StringComparison.OrdinalIgnoreCase))
			{
				ctx.Response.Headers["Content-Security-Policy"] = "sandbox; default-src 'none'; style-src 'unsafe-inline'";
			}
			try
			{
				return Results.File(new FileStream(value, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete), Types.GetValueOrDefault(Path.GetExtension(value), "application/octet-stream"), null, null, null, enableRangeProcessing: true);
			}
			catch (Exception ex) when (ex is IOException || ex is UnauthorizedAccessException)
			{
				return Results.StatusCode(423);
			}
		});
		app.MapPost("/api/dirty/{on:bool}", (Action<bool>)delegate(bool on)
		{
			host.Dirty = on;
		});
		app.MapPost("/api/save/{id}", (Func<HttpRequest, string, Task<IResult>>)((HttpRequest r, string id) => GuardAsync(async delegate
		{
			if (!host._paths.TryGetValue(id, out string path) || !File.Exists(path))
			{
				throw new UserError("Файл перемещён или удалён. Правки остались в окне.");
			}
			if (!Editable.Contains(Path.GetExtension(path)))
			{
				throw new UserError("Такой файл zeithub.nota не меняет.");
			}
			await Overwrite(path, r.Body);
			Doc doc = host.Issue(path);
			return Results.Ok(new
			{
				doc = doc,
				note = await host.PushSaved(path)
			});
		})));
		app.MapPost("/api/save-as", (Func<HttpRequest, string, Task<IResult>>)((HttpRequest r, string name) => GuardAsync(async delegate
		{
			string path = await shell.PickSave(name);
			if (path == null)
			{
				return Results.NoContent();
			}
			if (!Path.GetExtension(path).Equals(".xlsx", StringComparison.OrdinalIgnoreCase))
			{
				path += ".xlsx";
			}
			await Overwrite(path, r.Body);
			return Results.Ok(host.Register(path));
		})));
		host.MapFiles(app);
		host.MapCloud(app);
		await app.StartAsync();
		host.Origin = app.Urls.First();
		host.BootUrl = host.Origin + "/__boot?t=" + token;
		return host;
	}

	private static async Task Overwrite(string path, Stream body)
	{
		string temp = Path.Combine(Path.GetDirectoryName(path), $"~{Guid.NewGuid():N}.tmp");
		try
		{
			await using (FileStream f = new FileStream(temp, FileMode.CreateNew))
			{
				await body.CopyToAsync(f);
			}
			if (File.Exists(path))
			{
				File.Replace(temp, path, null);
			}
			else
			{
				File.Move(temp, path);
			}
		}
		finally
		{
			File.Delete(temp);
		}
	}

	public void OpenAtStart(string path)
	{
		Doc doc = Register(path);
		if ((object)doc != null)
		{
			_startup.Enqueue(doc);
		}
	}

	private Doc? Register(string path)
	{
		path = Path.GetFullPath(path);
		if (!File.Exists(path))
		{
			return null;
		}
		lock (_lock)
		{
			_state.Recent = _state.Recent.Where((string p) => p != path).Prepend(path).Take(12)
				.ToList();
			Save();
		}
		PushLater(path);
		return Issue(path);
	}

	private List<Doc> Recent()
	{
		lock (_lock)
		{
			return _state.Recent.Union(_state.Starred).Where(File.Exists).Select(Issue)
				.ToList();
		}
	}

	private Doc? ToggleStar(string id)
	{
		if (!_paths.TryGetValue(id, out string value))
		{
			return null;
		}
		lock (_lock)
		{
			if (!_state.Starred.Remove(value))
			{
				_state.Starred.Add(value);
			}
			Save();
			return Issue(value);
		}
	}

	private void SaveLook(Look look)
	{
		lock (_lock)
		{
			State state = _state;
			State state2 = _state;
			string theme = look.Theme;
			string layout = look.Layout;
			state.Theme = theme;
			state2.Layout = layout;
			Save();
		}
	}

	private void Save()
	{
		try
		{
			File.WriteAllText(_stateFile, JsonSerializer.Serialize(_state));
		}
		catch (Exception ex) when (ex is IOException || ex is UnauthorizedAccessException)
		{
		}
	}

	private Doc Issue(string path)
	{
		return new Doc(IdOf(path), Path.GetFileName(path), Path.GetDirectoryName(path) ?? "", _state.Starred.Contains(path));
	}

	private string IdOf(string path)
	{
		return _ids.GetOrAdd(path, delegate(string p)
		{
			string text = Guid.NewGuid().ToString("N");
			_paths[text] = p;
			return text;
		});
	}

	public ValueTask DisposeAsync()
	{
		_watch?.Dispose();
		return _app.DisposeAsync();
	}

	static NotaHost()
	{
		List<char> list = new List<char>();
		foreach (char item in "\\/:*?\"<>|")
		{
			list.Add(item);
		}
		foreach (char item2 in from i in Enumerable.Range(0, 32)
			select (char)i)
		{
			list.Add(item2);
		}
		BadChars = list.ToArray();
		Types = TypeList();
		Editable = new HashSet<string>((from t in Types
			where t.Value == "application/octet-stream"
			select t.Key).Except(new[] { ".docx", ".odt", ".xlsm", ".xls", ".ods", ".pptx", ".epub", ".fb2", ".zip", ".ipynb" }), StringComparer.OrdinalIgnoreCase);
	}
}
