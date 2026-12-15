#pragma once
#include <string>
#include <windows.h>

struct Config {
    std::wstring appDir;
    std::wstring logsDir;
    std::wstring apiBaseUrl;
    std::wstring apiKey;
    std::wstring model;
    std::wstring proxy;
    std::wstring targetLanguage;
    std::wstring systemPrompt;
    std::wstring chatRegex;

    int requestTimeoutMs = 12000;
    int minRequestIntervalMs = 350;
    int maxMessageChars = 700;
    int cacheTtlSeconds = 1800;
    int cacheMaxItems = 800;
    int cacheCleanupIntervalSeconds = 15;
    int pollIntervalMs = 350;
    int maxOverlayMessages = 7;
    int overlayX = 24;
    int overlayY = 80;
    int overlayWidth = 540;
    int overlayHeight = 700;
    int overlayOpacity = 225;
    int fontSize = 18;
    bool ocrEnabled = false;
    int ocrX = 20;
    int ocrY = 500;
    int ocrWidth = 650;
    int ocrHeight = 260;
    int ocrIntervalMs = 900;
};

std::wstring GetExecutableDirectory();
Config LoadConfig(const std::wstring& filePath);
std::wstring Utf8ToWide(const std::string& value);
std::string WideToUtf8(const std::wstring& value);
std::wstring ExpandEnvironment(const std::wstring& value);
