namespace Nota.Server;

public record CloudLogin(string Email, string Password, bool Sync, string? Site);
