#pragma once
#include "config.hpp"
#include <string>
#include <vector>
#include <mutex>
#include <windows.h>

class Overlay {
public:
    explicit Overlay(const Config& config);
    ~Overlay();
    bool Create(HINSTANCE instance);
    void ShowMessage(const std::wstring& player, const std::wstring& original, const std::wstring& translated);
    void ShowStatus(const std::wstring& status);
    void RunMessageLoop();
private:
    static LRESULT CALLBACK WndProc(HWND, UINT, WPARAM, LPARAM);
    LRESULT HandleMessage(HWND, UINT, WPARAM, LPARAM);
    void Render(HDC hdc);
    Config config_;
    HWND hwnd_ = nullptr;
    HFONT font_ = nullptr;
    std::mutex mutex_;
    std::vector<std::wstring> lines_;
};
