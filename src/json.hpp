#pragma once
#include <string>

std::string JsonEscape(const std::string& s);
bool JsonReadStringProperty(const std::string& json, const std::string& property, std::string& value);
