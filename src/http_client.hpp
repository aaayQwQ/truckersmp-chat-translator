#pragma once
#include "config.hpp"
#include <string>

struct HttpResult {
    bool ok = false;
    DWORD status = 0;
    std::string body;
    std::wstring error;
};

HttpResult TranslateWithOpenAI(const Config& config, const std::wstring& player, const std::wstring& message);
