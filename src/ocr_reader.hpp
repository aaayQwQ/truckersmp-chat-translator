#pragma once
#include "config.hpp"
#include "log_reader.hpp"
#include <atomic>
#include <functional>

#ifdef TMP_ENABLE_OCR
void RunOcrReader(const Config& config,
                  const std::function<void(ChatMessage)>& callback,
                  const std::atomic<bool>& running);
#endif
