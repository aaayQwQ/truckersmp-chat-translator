#include "config.hpp"
#include <fstream>
#include <sstream>
#include <algorithm>
#include <cwctype>
#include <shlobj.h>

static std::wstring Trim(std::wstring s) {
    auto notSpace = [](wchar_t c) { return !std::iswspace(c); };
    s.erase(s.begin(), std::find_if(s.begin(), s.end(), notSpace));
    s.erase(std::find_if(s.rbegin(), s.rend(), notSpace).base(), s.end());
    return s;
}

std::wstring Utf8ToWide(const std::string& value) {
    if (value.empty()) return {};
    int n = MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, value.data(), (int)value.size(), nullptr, 0);
    if (n <= 0) n = MultiByteToWideChar(CP_ACP, 0, value.data(), (int)value.size(), nullptr, 0);
    if (n <= 0) return {};
    std::wstring out((size_t)n, L'\0');
    if (!MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, value.data(), (int)value.size(), out.data(), n)) {
        MultiByteToWideChar(CP_ACP, 0, value.data(), (int)value.size(), out.data(), n);
    }
    return out;
}

std::string WideToUtf8(const std::wstring& value) {
    if (value.empty()) return {};
    int n = WideCharToMultiByte(CP_UTF8, 0, value.data(), (int)value.size(), nullptr, 0, nullptr, nullptr);
    if (n <= 0) return {};
    std::string out((size_t)n, '\0');
    WideCharToMultiByte(CP_UTF8, 0, value.data(), (int)value.size(), out.data(), n, nullptr, nullptr);
    return out;
}

std::wstring ExpandEnvironment(const std::wstring& value) {
    if (value.empty()) return value;
    DWORD n = ExpandEnvironmentStringsW(value.c_str(), nullptr, 0);
    if (!n) return value;
    std::wstring out(n, L'\0');
    DWORD written = ExpandEnvironmentStringsW(value.c_str(), out.data(), n);
    if (!written || written > n) return value;
    out.resize(written - 1);
    return out;
}

std::wstring GetExecutableDirectory() {
    std::wstring path(32768, L'\0');
    DWORD n = GetModuleFileNameW(nullptr, path.data(), (DWORD)path.size());
    path.resize(n);
    size_t pos = path.find_last_of(L"\\/");
    if (pos != std::wstring::npos) path.resize(pos);
    return path;
}

static int ToInt(const std::wstring& s, int fallback) {
    try { return std::stoi(s); } catch (...) { return fallback; }
}
static bool ToBool(const std::wstring& s, bool fallback) {
    std::wstring v = s;
    std::transform(v.begin(), v.end(), v.begin(), [](wchar_t ch) { return (wchar_t)towlower(ch); });
    if (v == L"true" || v == L"1" || v == L"yes" || v == L"on") return true;
    if (v == L"false" || v == L"0" || v == L"no" || v == L"off") return false;
    return fallback;
}

static std::wstring DetectDefaultLogsDirectory() {
    PWSTR docs = nullptr;
    std::wstring result;
    if (SUCCEEDED(SHGetKnownFolderPath(FOLDERID_Documents, KF_FLAG_DEFAULT, nullptr, &docs)) && docs) {
        result = docs;
        CoTaskMemFree(docs);
        result += L"\\ETS2MP\\logs";
        if (GetFileAttributesW(result.c_str()) != INVALID_FILE_ATTRIBUTES) return result;
        result.resize(result.size() - std::wstring(L"\\ETS2MP\\logs").size());
        result += L"\\ATSMP\\logs";
        if (GetFileAttributesW(result.c_str()) != INVALID_FILE_ATTRIBUTES) return result;
    }
    return {};
}

Config LoadConfig(const std::wstring& filePath) {
    Config c;
    c.appDir = GetExecutableDirectory();
    std::ifstream in(filePath, std::ios::binary);
    std::string line;
    while (std::getline(in, line)) {
        if (!line.empty() && line.back() == '\r') line.pop_back();
        std::wstring w = Trim(Utf8ToWide(line));
        if (w.empty() || w[0] == L';' || w[0] == L'#' || w[0] == L'[') continue;
        size_t eq = w.find(L'=');
        if (eq == std::wstring::npos) continue;
        std::wstring key = Trim(w.substr(0, eq));
        std::wstring val = Trim(w.substr(eq + 1));
        std::transform(key.begin(), key.end(), key.begin(), [](wchar_t ch) { return (wchar_t)towlower(ch); });
#define WIDEN2(x) L##x
#define WIDEN(x) WIDEN2(x)
#define STR(k, f) if (key == WIDEN(#k)) c.f = val
#define INT(k, f) if (key == WIDEN(#k)) c.f = ToInt(val, c.f)
#define BOOL(k, f) if (key == WIDEN(#k)) c.f = ToBool(val, c.f)
        STR(logs_dir, logsDir);
        STR(api_base_url, apiBaseUrl);
        STR(api_key, apiKey);
        STR(model, model);
        STR(http_proxy, proxy);
        STR(target_language, targetLanguage);
        STR(system_prompt, systemPrompt);
        STR(chat_regex, chatRegex);
        INT(request_timeout_ms, requestTimeoutMs);
        INT(min_request_interval_ms, minRequestIntervalMs);
        INT(max_message_chars, maxMessageChars);
        INT(cache_ttl_seconds, cacheTtlSeconds);
        INT(cache_max_items, cacheMaxItems);
        INT(cache_cleanup_interval_seconds, cacheCleanupIntervalSeconds);
        INT(poll_interval_ms, pollIntervalMs);
        INT(max_overlay_messages, maxOverlayMessages);
        INT(overlay_x, overlayX);
        INT(overlay_y, overlayY);
        INT(overlay_width, overlayWidth);
        INT(overlay_height, overlayHeight);
        INT(overlay_opacity, overlayOpacity);
        INT(font_size, fontSize);
        BOOL(ocr_enabled, ocrEnabled);
        INT(ocr_x, ocrX);
        INT(ocr_y, ocrY);
        INT(ocr_width, ocrWidth);
        INT(ocr_height, ocrHeight);
        INT(ocr_interval_ms, ocrIntervalMs);
#undef STR
#undef INT
#undef BOOL
#undef WIDEN
#undef WIDEN2
    }
    c.logsDir = ExpandEnvironment(c.logsDir);
    c.proxy = ExpandEnvironment(c.proxy);
    if (c.logsDir.empty()) c.logsDir = DetectDefaultLogsDirectory();
    if (c.apiBaseUrl.empty()) c.apiBaseUrl = L"https://api.openai.com/v1";
    if (c.model.empty()) c.model = L"gpt-4o-mini";
    if (c.targetLanguage.empty()) c.targetLanguage = L"简体中文";
    if (c.systemPrompt.empty()) c.systemPrompt = L"Translate the game chat message into Simplified Chinese. Return only the translation.";
    c.requestTimeoutMs = (std::max)(1000, (std::min)(c.requestTimeoutMs, 120000));
    c.maxMessageChars = (std::max)(32, (std::min)(c.maxMessageChars, 8000));
    c.fontSize = (std::max)(10, (std::min)(c.fontSize, 48));
    c.ocrIntervalMs = (std::max)(500, (std::min)(c.ocrIntervalMs, 10000));
    c.pollIntervalMs = (std::max)(100, (std::min)(c.pollIntervalMs, 10000));
    c.cacheMaxItems = (std::max)(1, (std::min)(c.cacheMaxItems, 100000));
    c.cacheTtlSeconds = (std::max)(30, (std::min)(c.cacheTtlSeconds, 86400));
    c.cacheCleanupIntervalSeconds = (std::max)(1, (std::min)(c.cacheCleanupIntervalSeconds, 300));
    c.maxOverlayMessages = (std::max)(1, (std::min)(c.maxOverlayMessages, 30));
    c.overlayWidth = (std::max)(260, (std::min)(c.overlayWidth, 1800));
    c.overlayHeight = (std::max)(120, (std::min)(c.overlayHeight, 1800));
    c.overlayOpacity = (std::max)(40, (std::min)(c.overlayOpacity, 255));
    return c;
}
