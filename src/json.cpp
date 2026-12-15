#include "json.hpp"
#include <cctype>

std::string JsonEscape(const std::string& s) {
    std::string out;
    out.reserve(s.size() + 16);
    for (unsigned char c : s) {
        switch (c) {
        case '"': out += "\\\""; break;
        case '\\': out += "\\\\"; break;
        case '\b': out += "\\b"; break;
        case '\f': out += "\\f"; break;
        case '\n': out += "\\n"; break;
        case '\r': out += "\\r"; break;
        case '\t': out += "\\t"; break;
        default:
            if (c < 0x20) {
                static const char hex[] = "0123456789abcdef";
                out += "\\u00";
                out += hex[(c >> 4) & 15];
                out += hex[c & 15];
            } else out.push_back((char)c);
        }
    }
    return out;
}

static int Hex4(const std::string& s, size_t p) {
    if (p + 4 > s.size()) return -1;
    int v = 0;
    for (size_t i = 0; i < 4; ++i) {
        char c = s[p + i];
        int d = c >= '0' && c <= '9' ? c - '0' :
                c >= 'a' && c <= 'f' ? c - 'a' + 10 :
                c >= 'A' && c <= 'F' ? c - 'A' + 10 : -1;
        if (d < 0) return -1;
        v = (v << 4) | d;
    }
    return v;
}

static void AppendUtf8(std::string& out, unsigned cp) {
    if (cp <= 0x7f) out.push_back((char)cp);
    else if (cp <= 0x7ff) {
        out.push_back((char)(0xc0 | (cp >> 6)));
        out.push_back((char)(0x80 | (cp & 0x3f)));
    } else if (cp <= 0xffff) {
        out.push_back((char)(0xe0 | (cp >> 12)));
        out.push_back((char)(0x80 | ((cp >> 6) & 0x3f)));
        out.push_back((char)(0x80 | (cp & 0x3f)));
    } else {
        out.push_back((char)(0xf0 | (cp >> 18)));
        out.push_back((char)(0x80 | ((cp >> 12) & 0x3f)));
        out.push_back((char)(0x80 | ((cp >> 6) & 0x3f)));
        out.push_back((char)(0x80 | (cp & 0x3f)));
    }
}

static bool ParseJsonString(const std::string& s, size_t& p, std::string& out) {
    if (p >= s.size() || s[p] != '"') return false;
    ++p;
    out.clear();
    while (p < s.size()) {
        unsigned char c = (unsigned char)s[p++];
        if (c == '"') return true;
        if (c != '\\') { out.push_back((char)c); continue; }
        if (p >= s.size()) return false;
        char e = s[p++];
        switch (e) {
        case '"': out.push_back('"'); break;
        case '\\': out.push_back('\\'); break;
        case '/': out.push_back('/'); break;
        case 'b': out.push_back('\b'); break;
        case 'f': out.push_back('\f'); break;
        case 'n': out.push_back('\n'); break;
        case 'r': out.push_back('\r'); break;
        case 't': out.push_back('\t'); break;
        case 'u': {
            int cp = Hex4(s, p);
            if (cp < 0) return false;
            p += 4;
            if (cp >= 0xd800 && cp <= 0xdbff && p + 6 <= s.size() && s[p] == '\\' && s[p + 1] == 'u') {
                int low = Hex4(s, p + 2);
                if (low >= 0xdc00 && low <= 0xdfff) {
                    p += 6;
                    cp = 0x10000 + ((cp - 0xd800) << 10) + (low - 0xdc00);
                }
            }
            AppendUtf8(out, (unsigned)cp);
            break;
        }
        default: return false;
        }
    }
    return false;
}

bool JsonReadStringProperty(const std::string& json, const std::string& property, std::string& value) {
    const std::string key = "\"" + property + "\"";
    size_t p = 0;
    while ((p = json.find(key, p)) != std::string::npos) {
        size_t q = p + key.size();
        while (q < json.size() && std::isspace((unsigned char)json[q])) ++q;
        if (q >= json.size() || json[q] != ':') { p = q; continue; }
        ++q;
        while (q < json.size() && std::isspace((unsigned char)json[q])) ++q;
        if (q < json.size() && json[q] == '"') return ParseJsonString(json, q, value);
        p = q;
    }
    return false;
}
