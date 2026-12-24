using System.Globalization;
using System.Security.Cryptography;
using System.Text;

/// <summary>Cloudflare R2 по протоколу S3: положить, отдать, удалить. Подпись AWS Signature V4.</summary>
public sealed class R2(HttpClient http, string endpoint, string bucket, string keyId, string secret)
{
    public async Task Put(string key, Stream body, long length, CancellationToken stop)
    {
        using var req = Request(HttpMethod.Put, key);
        req.Content = new StreamContent(body);
        req.Content.Headers.ContentLength = length;
        using var res = await http.SendAsync(req, stop);
        res.EnsureSuccessStatusCode();
    }

    public async Task<HttpResponseMessage> Get(string key, CancellationToken stop)
    {
        using var req = Request(HttpMethod.Get, key);
        var res = await http.SendAsync(req, HttpCompletionOption.ResponseHeadersRead, stop);
        res.EnsureSuccessStatusCode();
        return res;
    }

    public async Task Delete(string key)
    {
        using var req = Request(HttpMethod.Delete, key);
        using var res = await http.SendAsync(req);
        res.EnsureSuccessStatusCode();
    }

    HttpRequestMessage Request(HttpMethod method, string key)
    {
        const string payload = "UNSIGNED-PAYLOAD", signed = "host;x-amz-content-sha256;x-amz-date";
        var uri = new Uri($"{endpoint.TrimEnd('/')}/{bucket}/{key}");
        var now = DateTime.UtcNow;
        var date = now.ToString("yyyyMMdd", CultureInfo.InvariantCulture);
        var stamp = now.ToString("yyyyMMdd'T'HHmmss'Z'", CultureInfo.InvariantCulture);
        var scope = $"{date}/auto/s3/aws4_request";
        var canonical = $"{method}\n{uri.AbsolutePath}\n\nhost:{uri.Authority}\nx-amz-content-sha256:{payload}\nx-amz-date:{stamp}\n\n{signed}\n{payload}";
        var toSign = $"AWS4-HMAC-SHA256\n{stamp}\n{scope}\n{Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(canonical)))}";
        var k = Encoding.UTF8.GetBytes("AWS4" + secret);
        foreach (var part in new[] { date, "auto", "s3", "aws4_request", toSign }) k = HMACSHA256.HashData(k, Encoding.UTF8.GetBytes(part));

        var req = new HttpRequestMessage(method, uri);
        req.Headers.TryAddWithoutValidation("x-amz-date", stamp);
        req.Headers.TryAddWithoutValidation("x-amz-content-sha256", payload);
        req.Headers.TryAddWithoutValidation("Authorization",
            $"AWS4-HMAC-SHA256 Credential={keyId}/{scope}, SignedHeaders={signed}, Signature={Convert.ToHexStringLower(k)}");
        return req;
    }
}
