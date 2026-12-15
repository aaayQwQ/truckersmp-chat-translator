#pragma once
#include "config.hpp"
#include <windows.h>
#include <functional>
#include <regex>
#include <string>

struct ChatMessage {
    std::wstring player;
    std::wstring text;
};

class LogReader {
public:
    explicit LogReader(const Config& config);
    ~LogReader();
    void Poll(const std::function<void(ChatMessage)>& callback);
    std::wstring CurrentFile() const { return currentPath_; }
private:
    bool OpenNewestFile(bool startAtEnd);
    void ReadAvailable(const std::function<void(ChatMessage)>& callback);
    bool ParseLine(const std::wstring& line, ChatMessage& message) const;

    Config config_;
    HANDLE file_ = INVALID_HANDLE_VALUE;
    std::wstring currentPath_;
    unsigned long long position_ = 0;
    std::string pendingBytes_;
    std::wregex regex_;
    bool regexValid_ = false;
};
