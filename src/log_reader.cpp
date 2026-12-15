#include "log_reader.hpp"
#include "config.hpp"
#include <filesystem>
#include <algorithm>
#include <regex>
#include <vector>
#include <iostream>

namespace fs = std::filesystem;

static std::wstring TrimWide(std::wstring s) {
    size_t a = s.find_first_not_of(L" \t\r\n");
    if (a == std::wstring::npos) return {};
    size_t b = s.find_last_not_of(L" \t\r\n");
    return s.substr(a, b - a + 1);
}

LogReader::LogReader(const Config& config) : config_(config) {
    try {
        regex_ = std::wregex(config_.chatRegex, std::regex::ECMAScript | std::regex::optimize);
        regexValid_ = true;
    } catch (const std::regex_error&) {
        regexValid_ = false;
        std::wcerr << L"[log] Invalid chat_regex in config.ini. No chat lines will be parsed.\n";
    }
    OpenNewestFile(true);
}

LogReader::~LogReader() {
    if (file_ != INVALID_HANDLE_VALUE) CloseHandle(file_);
}

bool LogReader::OpenNewestFile(bool startAtEnd) {
    if (config_.logsDir.empty()) return false;
    std::error_code ec;
    fs::path best;
    fs::file_time_type bestTime{};
    for (const auto& entry : fs::directory_iterator(config_.logsDir, ec)) {
        if (ec) break;
        if (!entry.is_regular_file(ec)) continue;
        std::wstring name = entry.path().filename().wstring();
        if (name.rfind(L"chat_", 0) != 0 || name.size() < 9 || entry.path().extension() != L".txt") continue;
        auto t = entry.last_write_time(ec);
        if (ec) { ec.clear(); continue; }
        if (best.empty() || t > bestTime) { best = entry.path(); bestTime = t; }
    }
    if (best.empty()) return false;
    const std::wstring path = best.wstring();
    if (path == currentPath_ && file_ != INVALID_HANDLE_VALUE) return true;
    const bool firstOpen = currentPath_.empty();

    if (file_ != INVALID_HANDLE_VALUE) CloseHandle(file_);
    file_ = CreateFileW(path.c_str(), GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
        nullptr, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, nullptr);
    if (file_ == INVALID_HANDLE_VALUE) { currentPath_.clear(); return false; }
    currentPath_ = path;
    LARGE_INTEGER size{};
    if (GetFileSizeEx(file_, &size)) position_ = (startAtEnd && firstOpen) ? (unsigned long long)size.QuadPart : 0;
    else position_ = 0;
    pendingBytes_.clear();
    std::wcout << L"[log] Watching: " << currentPath_ << L"\n";
    return true;
}

bool LogReader::ParseLine(const std::wstring& raw, ChatMessage& message) const {
    std::wstring line = TrimWide(raw);
    if (line.empty()) return false;
    if (!regexValid_) return false;
    std::wsmatch m;
    if (!std::regex_match(line, m, regex_) || m.size() < 3) return false;
    message.player = TrimWide(m[1].str());
    message.text = TrimWide(m[2].str());
    if (message.player.empty() || message.text.empty()) return false;
    if (message.text.size() > (size_t)config_.maxMessageChars)
        message.text.resize((size_t)config_.maxMessageChars);
    return true;
}

void LogReader::ReadAvailable(const std::function<void(ChatMessage)>& callback) {
    if (file_ == INVALID_HANDLE_VALUE) return;
    LARGE_INTEGER size{};
    if (!GetFileSizeEx(file_, &size)) return;
    unsigned long long fileSize = (unsigned long long)size.QuadPart;
    if (fileSize < position_) {
        position_ = 0;
        pendingBytes_.clear();
    }
    if (fileSize == position_) return;

    LARGE_INTEGER offset{};
    offset.QuadPart = (LONGLONG)position_;
    if (!SetFilePointerEx(file_, offset, nullptr, FILE_BEGIN)) return;
    std::string bytes;
    const unsigned long long remaining = fileSize - position_;
    const unsigned long long toRead = (std::min<unsigned long long>)(remaining, 256 * 1024);
    bytes.reserve((size_t)toRead);
    char buffer[8192];
    unsigned long long totalRead = 0;
    while (totalRead < toRead) {
        DWORD wanted = (DWORD)((std::min<unsigned long long>)(sizeof(buffer), toRead - totalRead));
        DWORD read = 0;
        if (!ReadFile(file_, buffer, wanted, &read, nullptr) || read == 0) break;
        bytes.append(buffer, read);
        totalRead += read;
    }
    position_ += totalRead;
    pendingBytes_ += bytes;

    size_t newline;
    while ((newline = pendingBytes_.find('\n')) != std::string::npos) {
        std::string line = pendingBytes_.substr(0, newline);
        pendingBytes_.erase(0, newline + 1);
        if (line.size() > 2 * 1024 * 1024) continue;
        if (!line.empty() && line.back() == '\r') line.pop_back();
        if (line.size() >= 3 && (unsigned char)line[0] == 0xEF && (unsigned char)line[1] == 0xBB && (unsigned char)line[2] == 0xBF)
            line.erase(0, 3);
        ChatMessage msg;
        if (ParseLine(Utf8ToWide(line), msg)) callback(std::move(msg));
    }
    if (pendingBytes_.size() > 2 * 1024 * 1024) pendingBytes_.clear();
}

void LogReader::Poll(const std::function<void(ChatMessage)>& callback) {
    OpenNewestFile(true);
    ReadAvailable(callback);
}
