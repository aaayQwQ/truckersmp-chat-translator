#include "http_client.hpp"
#include "json.hpp"
#include <windows.h>
#include <winhttp.h>
#include <sstream>
#include <vector>

#pragma comment(lib, "winhttp.lib")

static std::wstring TrimSlashes(std::wstring s) {
    while (!s.empty() && (s.back() == L'/' || s.back() == L' ')) s.pop_back();
    return s;
}
static std::wstring BuildUrl(const Config& c) {
    std::wstring base = TrimSlashes(c.apiBaseUrl);
    if (base.size() >= 17 && base.substr(base.size() - 17) == L"/chat/completions") return base;
    return base + L"/chat/completions";
}
static std::wstring WinHttpErrorText(DWORD err) {
    wchar_t* buffer = nullptr;
    DWORD n = FormatMessageW(FORMAT_MESSAGE_ALLOCATE_BUFFER | FORMAT_MESSAGE_FROM_SYSTEM | FORMAT_MESSAGE_IGNORE_INSERTS,
        nullptr, err, 0, (LPWSTR)&buffer, 0, nullptr);
    std::wstring s = n && buffer ? std::wstring(buffer, n) : L"WinHTTP error " + std::to_wstring(err);
    if (buffer) LocalFree(buffer);
    return s;
}

HttpResult TranslateWithOpenAI(const Config& c, const std::wstring& player, const std::wstring& message) {
    HttpResult result;
    if (c.apiKey.empty() || c.apiKey == L"PUT_YOUR_API_KEY_HERE") {
        result.error = L"Set api_key in config.ini first.";
        return result;
    }
    const std::wstring url = BuildUrl(c);
    URL_COMPONENTS parts{};
    parts.dwStructSize = sizeof(parts);
    parts.dwSchemeLength = (DWORD)-1;
    parts.dwHostNameLength = (DWORD)-1;
    parts.dwUrlPathLength = (DWORD)-1;
    parts.dwExtraInfoLength = (DWORD)-1;
    if (!WinHttpCrackUrl(url.c_str(), (DWORD)url.size(), 0, &parts)) {
        result.error = L"Invalid api_base_url.";
        return result;
    }
    std::wstring host(parts.lpszHostName, parts.dwHostNameLength);
    std::wstring path(parts.lpszUrlPath, parts.dwUrlPathLength);
    if (parts.dwExtraInfoLength) path.append(parts.lpszExtraInfo, parts.dwExtraInfoLength);
    const bool secure = parts.nScheme == INTERNET_SCHEME_HTTPS;
    if (!secure && parts.nScheme != INTERNET_SCHEME_HTTP) {
        result.error = L"Only HTTP and HTTPS API URLs are supported.";
        return result;
    }

    std::string userText = WideToUtf8(message);
    std::string playerText = WideToUtf8(player);
    std::string system = WideToUtf8(c.systemPrompt + L" Target language: " + c.targetLanguage + L".");
    std::string model = WideToUtf8(c.model);
    std::ostringstream body;
    body << "{\"model\":\"" << JsonEscape(model) << "\",\"messages\":["
         << "{\"role\":\"system\",\"content\":\"" << JsonEscape(system) << "\"},"
         << "{\"role\":\"user\",\"content\":\"Player: " << JsonEscape(playerText)
         << "\\nMessage: " << JsonEscape(userText) << "\"}]}";
    const std::string payload = body.str();

    DWORD accessType = c.proxy.empty() ? WINHTTP_ACCESS_TYPE_DEFAULT_PROXY : WINHTTP_ACCESS_TYPE_NAMED_PROXY;
    std::wstring proxy = c.proxy;
    if (proxy.rfind(L"http://", 0) == 0) proxy.erase(0, 7);
    else if (proxy.rfind(L"https://", 0) == 0) proxy.erase(0, 8);
    HINTERNET session = WinHttpOpen(L"TMPChatTranslator/0.1", accessType,
        proxy.empty() ? WINHTTP_NO_PROXY_NAME : proxy.c_str(),
        WINHTTP_NO_PROXY_BYPASS, 0);
    if (!session) { result.error = WinHttpErrorText(GetLastError()); return result; }
    WinHttpSetTimeouts(session, c.requestTimeoutMs, c.requestTimeoutMs, c.requestTimeoutMs, c.requestTimeoutMs);
    HINTERNET connect = WinHttpConnect(session, host.c_str(), parts.nPort, 0);
    if (!connect) {
        result.error = WinHttpErrorText(GetLastError());
        WinHttpCloseHandle(session);
        return result;
    }
    DWORD flags = secure ? WINHTTP_FLAG_SECURE : 0;
    HINTERNET request = WinHttpOpenRequest(connect, L"POST", path.c_str(), nullptr,
        WINHTTP_NO_REFERER, WINHTTP_DEFAULT_ACCEPT_TYPES, flags);
    if (!request) {
        result.error = WinHttpErrorText(GetLastError());
        WinHttpCloseHandle(connect); WinHttpCloseHandle(session);
        return result;
    }
    std::wstring headers = L"Content-Type: application/json; charset=utf-8\r\nAccept: application/json\r\nAuthorization: Bearer " + c.apiKey + L"\r\n";
    BOOL sent = WinHttpSendRequest(request, headers.c_str(), (DWORD)-1,
        (LPVOID)payload.data(), (DWORD)payload.size(), (DWORD)payload.size(), 0);
    if (!sent || !WinHttpReceiveResponse(request, nullptr)) {
        result.error = WinHttpErrorText(GetLastError());
    } else {
        DWORD status = 0, statusSize = sizeof(status);
        if (!WinHttpQueryHeaders(request, WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER,
            WINHTTP_HEADER_NAME_BY_INDEX, &status, &statusSize, WINHTTP_NO_HEADER_INDEX)) {
            result.error = WinHttpErrorText(GetLastError());
        }
        result.status = status;
        for (;;) {
            DWORD available = 0;
            if (!WinHttpQueryDataAvailable(request, &available)) {
                result.error = WinHttpErrorText(GetLastError());
                break;
            }
            if (available == 0) break;
            if (result.body.size() + available > 4 * 1024 * 1024) {
                result.error = L"API response exceeded 4 MiB limit.";
                break;
            }
            std::vector<char> chunk(available);
            DWORD read = 0;
            if (!WinHttpReadData(request, chunk.data(), available, &read)) {
                result.error = WinHttpErrorText(GetLastError());
                break;
            }
            result.body.append(chunk.data(), read);
        }
        if (result.error.empty() && status >= 200 && status < 300) {
            std::string translated;
            if (JsonReadStringProperty(result.body, "content", translated)) {
                result.body = translated;
                result.ok = true;
            } else result.error = L"API response did not contain choices[0].message.content.";
        } else if (result.error.empty()) {
            result.error = L"API returned HTTP " + std::to_wstring(status) + L".";
        }
    }
    WinHttpCloseHandle(request);
    WinHttpCloseHandle(connect);
    WinHttpCloseHandle(session);
    return result;
}
