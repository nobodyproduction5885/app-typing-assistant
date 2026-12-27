using System.Diagnostics;
using System.Security.Cryptography;
using System.Text;
namespace Typing.Core;

public static class LocalIdentity
{
    public static string ValidateProfile(string profile)
    {
        if (profile.Length is < 1 or > 32 || profile.Any(c => !char.IsAsciiLetterOrDigit(c) && c != '-')) throw new ArgumentException("Invalid profile name.");
        return profile;
    }
    public static string PipeName(string profile)
    {
        ValidateProfile(profile);
        string identity = Environment.UserDomainName + "\\" + Environment.UserName;
        string hash = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(identity)))[..16];
        return $"Nobodyworld.Typing.{hash}.{Process.GetCurrentProcess().SessionId}.{profile}.v1";
    }
    public static string DataRoot(string profile) => Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Nobodyworld", "TypingAssistant", ValidateProfile(profile));
}
