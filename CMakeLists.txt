cmake_minimum_required(VERSION 3.20)
project(TruckersMPChatTranslator LANGUAGES CXX)

option(TMP_ENABLE_OCR "Enable Windows built-in OCR fallback" OFF)

if(NOT WIN32)
    message(FATAL_ERROR "TruckersMP Chat Translator currently targets Windows.")
endif()

add_executable(truckersmp-chat-translator
    src/main.cpp
    src/config.cpp
    src/json.cpp
    src/http_client.cpp
    src/log_reader.cpp
    src/overlay.cpp
)

target_compile_features(truckersmp-chat-translator PRIVATE cxx_std_17)
target_compile_definitions(truckersmp-chat-translator PRIVATE UNICODE _UNICODE WIN32_LEAN_AND_MEAN NOMINMAX)
if(MSVC)
    target_compile_options(truckersmp-chat-translator PRIVATE /W4 /permissive- /EHsc)
else()
    target_compile_options(truckersmp-chat-translator PRIVATE -Wall -Wextra -Wpedantic)
endif()
target_link_libraries(truckersmp-chat-translator PRIVATE winhttp user32 gdi32 shell32 ole32)

if(TMP_ENABLE_OCR)
    target_sources(truckersmp-chat-translator PRIVATE src/ocr_reader.cpp)
    target_compile_definitions(truckersmp-chat-translator PRIVATE TMP_ENABLE_OCR)
    target_link_libraries(truckersmp-chat-translator PRIVATE windowsapp)
endif()

if(MSVC)
    set_property(TARGET truckersmp-chat-translator PROPERTY MSVC_RUNTIME_LIBRARY "MultiThreaded$<$<CONFIG:Debug>:Debug>")
endif()
