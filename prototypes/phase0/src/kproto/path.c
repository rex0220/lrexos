/* SPDX-License-Identifier: MIT */
/*
 * 試作 1b: パスの解決。cwd（正規化済みの絶対パス）と path から、正規化した絶対パスを out に作る。
 * `.` と空の部分は飛ばし、`..` は 1 つ上へ（ルートより上へは行かない）。
 * 名前は 1〜63 バイト、結果は NUL を含めて PATH_MAX まで。制御文字（0x01〜0x1F・0x7F）は断る。
 */
#include "kproto.h"

static int16_t append_component(char *out, uint16_t *length, const char *name, uint8_t name_length)
{
    uint16_t at = *length;
    if (name_length > NAME_MAX) {
        return -E_NAMETOOLONG;
    }
    if (at > 1) {
        if (at + 1u >= PATH_MAX) {
            return -E_NAMETOOLONG;
        }
        out[at++] = '/';
    }
    if (at + name_length >= PATH_MAX) {
        return -E_NAMETOOLONG;
    }
    k_memcpy(out + at, name, name_length);
    at += name_length;
    out[at] = '\0';
    *length = at;
    return 0;
}

static void remove_component(char *out, uint16_t *length)
{
    uint16_t at = *length;
    while (at > 1 && out[at - 1] != '/') {
        at--;
    }
    if (at > 1) {
        at--; /* 区切りの / も消す（ルートの / は残す） */
    }
    out[at] = '\0';
    *length = at;
}

static int16_t walk(char *out, uint16_t *length, const char *path)
{
    while (*path != '\0') {
        const char *start;
        uint8_t name_length = 0;
        while (*path == '/') {
            path++;
        }
        start = path;
        while (*path != '\0' && *path != '/') {
            uint8_t c = (uint8_t)*path;
            if (c < 0x20u || c == 0x7Fu) {
                return -E_INVAL;
            }
            if (name_length == 0xFFu) {
                return -E_NAMETOOLONG;
            }
            name_length++;
            path++;
        }
        if (name_length == 0 || (name_length == 1 && start[0] == '.')) {
            continue;
        }
        if (name_length == 2 && start[0] == '.' && start[1] == '.') {
            remove_component(out, length);
            continue;
        }
        {
            int16_t result = append_component(out, length, start, name_length);
            if (result < 0) {
                return result;
            }
        }
    }
    return 0;
}

int16_t path_resolve(const char *cwd, const char *path, char *out)
{
    uint16_t length = 1;
    int16_t result;
    if (path[0] == '\0') {
        return -E_NOENT;
    }
    out[0] = '/';
    out[1] = '\0';
    if (path[0] != '/') {
        result = walk(out, &length, cwd);
        if (result < 0) {
            return result;
        }
    }
    return walk(out, &length, path);
}
