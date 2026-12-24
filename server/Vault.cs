using System.Buffers.Binary;
using System.Security.Cryptography;

/// <summary>
/// Шифрует файлы до отправки в R2: у кого есть доступ к бакету, но нет к серверу, увидит только шум.
/// Куски по 64 КБ, AES-256-GCM; у каждого объекта свой ключ, номер куска и признак последнего входят в nonce,
/// поэтому куски нельзя переставить, а файл — незаметно обрезать.
/// </summary>
public sealed class Vault
{
    const int Chunk = 65536, Tag = 16;
    readonly byte[] _master;

    public Vault(string path)
    {
        if (!File.Exists(path))
        {
            using var f = new FileStream(path, new FileStreamOptions { Mode = FileMode.CreateNew, Access = FileAccess.Write });
            f.Write(RandomNumberGenerator.GetBytes(32));
            if (!OperatingSystem.IsWindows()) File.SetUnixFileMode(path, UnixFileMode.UserRead | UnixFileMode.UserWrite);
        }
        _master = File.ReadAllBytes(path);
        if (_master.Length != 32) throw new InvalidOperationException("Ключ хранилища повреждён: " + path);
    }

    /// <summary>Отдельный ключ для подписи, не связанный с ключами файлов.</summary>
    public byte[] KeyFor(string use) => HKDF.DeriveKey(HashAlgorithmName.SHA256, _master, 32, info: System.Text.Encoding.UTF8.GetBytes("use " + use));

    public static long SealedLength(long size) => size + Tag * Math.Max(1, (size + Chunk - 1) / Chunk);

    AesGcm Cipher(string key) => new(HKDF.DeriveKey(HashAlgorithmName.SHA256, _master, 32, info: System.Text.Encoding.UTF8.GetBytes("nota " + key)), Tag);
    static void Nonce(Span<byte> n, long i, bool last) { n.Clear(); BinaryPrimitives.WriteInt64BigEndian(n[3..], i); n[11] = last ? (byte)1 : (byte)0; }

    public Stream Seal(string key, Stream plain, long size) => new Pump(plain, size, Chunk, Cipher(key), (aes, n, src, dst) =>
    {
        aes.Encrypt(n, src, dst[..src.Length], dst.Slice(src.Length, Tag));
        return src.Length + Tag;
    });
    public Stream Open(string key, Stream sealed_, long size) => new Pump(sealed_, SealedLength(size), Chunk + Tag, Cipher(key), (aes, n, src, dst) =>
    {
        aes.Decrypt(n, src[..^Tag], src[^Tag..], dst[..(src.Length - Tag)]);
        return src.Length - Tag;
    });

    delegate int Turn(AesGcm aes, ReadOnlySpan<byte> nonce, ReadOnlySpan<byte> src, Span<byte> dst);

    sealed class Pump(Stream from, long left, int step, AesGcm aes, Turn turn) : Stream
    {
        readonly byte[] _in = new byte[step], _out = new byte[Chunk + Tag];
        int _pos, _len;
        long _n;
        bool _end;

        public override async ValueTask<int> ReadAsync(Memory<byte> to, CancellationToken stop = default)
        {
            while (_pos == _len)
            {
                if (_end) return 0;
                var take = (int)Math.Min(step, left);
                await from.ReadExactlyAsync(_in.AsMemory(0, take), stop);
                left -= take;
                _end = left == 0;
                _len = Go(take);
                _pos = 0;
            }
            var some = Math.Min(to.Length, _len - _pos);
            _out.AsMemory(_pos, some).CopyTo(to);
            _pos += some;
            return some;
        }
        int Go(int take)
        {
            Span<byte> nonce = stackalloc byte[12];
            Nonce(nonce, _n++, _end);
            return turn(aes, nonce, _in.AsSpan(0, take), _out);
        }
        public override Task<int> ReadAsync(byte[] b, int o, int c, CancellationToken s) => ReadAsync(b.AsMemory(o, c), s).AsTask();
        public override int Read(byte[] b, int o, int c) => ReadAsync(b.AsMemory(o, c)).AsTask().GetAwaiter().GetResult();
        protected override void Dispose(bool d) { if (d) { aes.Dispose(); from.Dispose(); } base.Dispose(d); }
        public override bool CanRead => true;
        public override bool CanSeek => false;
        public override bool CanWrite => false;
        public override long Length => throw new NotSupportedException();
        public override long Position { get => throw new NotSupportedException(); set => throw new NotSupportedException(); }
        public override void Flush() { }
        public override long Seek(long o, SeekOrigin s) => throw new NotSupportedException();
        public override void SetLength(long v) => throw new NotSupportedException();
        public override void Write(byte[] b, int o, int c) => throw new NotSupportedException();
    }
}
