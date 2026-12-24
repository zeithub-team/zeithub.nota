# zeithub.nota: своё облако для документов

Сервер хранения, который можно поставить у себя. Файлы открываются и правятся прямо в браузере: Word, Excel, PowerPoint, PDF и текст. Интерфейс на русском.

- У каждого свои файлы и одна общая папка на всех. Регистрации нет, входы создаёт владелец сервера.
- Ссылки для других людей: с паролем, сроком до 30 дней и правами на просмотр, комментарии или правку.
- Прежние версии файла (10 последних), корзина на 30 дней, комментарии.
- Содержимое файлов хранится зашифрованным (AES-256-GCM): на диске сервера или в Cloudflare R2.
- Можно подключить Google Диск и Яндекс Диск: открывать файлы оттуда и складывать туда копии.

## Программа для Windows

Скачайте `zeithub.nota-setup-….exe` на странице [Releases](https://github.com/zeithub-team/zeithub.nota/releases) и запустите. Права администратора не нужны. Нужен Microsoft Edge WebView2, в Windows 11 он уже есть.

Программа открывает и правит файлы на компьютере и работает без облака. Чтобы видеть те же файлы на других устройствах, поставьте свой сервер (ниже) и в разделе «Облако» введите его адрес, почту и пароль.

Установщик не подписан, поэтому Windows может предупредить при запуске. Собрать самому: .NET 8 SDK, NSIS 3 и `powershell -File desktop/build.ps1`.

## Установка сервера

Нужны сервер с Docker, открытые порты 80 и 443 и адрес (домен), который на него указывает.

```bash
git clone https://github.com/zeithub-team/zeithub.nota.git
cd zeithub.nota
cp .env.example .env        # впишите свой адрес в NOTA_DOMAIN
docker compose up -d --build
docker compose exec nota dotnet NotaServer.dll add-user you@example.com
```

Последняя команда покажет пароль, один раз. Она же выдаёт новый пароль, если прежний забыт. Сертификат HTTPS выпустится сам.

Попробовать на своём компьютере без Docker (нужен .NET 10 SDK), в PowerShell:

```powershell
cd server
$env:NOTA_URL = "http://localhost:8080"; $env:NOTA_DATA = "$PWD\..\data"
dotnet run -- add-user you@example.com
dotnet run --urls http://localhost:8080
```

## Обновление и копия

```bash
git pull && docker compose up -d --build
docker run --rm -v nota_data:/d -v "$PWD":/out alpine tar czf /out/nota-data.tgz -C /d .
```

В копии лежат файлы, список и ключ шифрования `vault.key`. Без ключа файлы не открыть, а вместе с ним их прочитает любой, поэтому храните копию в надёжном месте. У кого есть полный доступ к серверу, у того есть доступ и к ключу.

## Настройки

Все они в `.env`, после правки выполните `docker compose up -d`.

- `NOTA_QUOTA_GB`: общий лимит места, по умолчанию 8. Один файл до 95 МБ.
- `R2_*`: хранить файлы в Cloudflare R2 (токен Object Read & Write на один бакет). Прежние файлы продолжат открываться с диска. Проверка: `docker compose exec nota dotnet NotaServer.dll check`.
- `NOTA_GOOGLE_*`: в console.cloud.google.com включите Google Drive API, создайте OAuth client ID типа Web application с адресом возврата `https://ВАШ-АДРЕС/oauth/google` и областями `drive.file` и `drive.readonly`.
- `NOTA_YANDEX_*`: на oauth.yandex.ru создайте приложение с адресом возврата `https://ВАШ-АДРЕС/oauth/yandex` и доступами к папке приложения, чтению всего Диска и информации о Диске.

Если перед сервером уже стоит свой прокси, уберите из `compose.yml` сервис `caddy`, откройте порт 8080 только для прокси и укажите в `NOTA_IP_HEADER` заголовок, в который он пишет адрес посетителя (`CF-Connecting-IP` у Cloudflare). По этому адресу считаются неудачные попытки входа. Прокси должен сам перезаписывать заголовок, иначе ограничение можно обойти.

## Лицензия

MIT. Лицензии сторонних библиотек лежат рядом с ними, в `server/wwwroot/vendor` и `server/wwwroot/office`.
