#!/usr/bin/env python3
"""Prints the "Safe Storage" key a Chromium-family browser keeps in the GNOME keyring (libsecret).
Usage: keyring_lookup.py <application>   e.g. brave, chrome, chromium
The key only decrypts that browser's saved data; it is read once per import and never stored by Savanna."""
import sys

import gi

gi.require_version("Secret", "1")
from gi.repository import Secret  # noqa: E402


def lookup(app):
    for name in ("chrome_libsecret_os_crypt_password_v2", "chrome_libsecret_os_crypt_password_v1"):
        schema = Secret.Schema.new(name, Secret.SchemaFlags.DONT_MATCH_NAME,
                                   {"application": Secret.SchemaAttributeType.STRING})
        pw = Secret.password_lookup_sync(schema, {"application": app}, None)
        if pw:
            return pw
    return ""


if __name__ == "__main__":
    if len(sys.argv) != 2 or not sys.argv[1].replace("-", "").isalnum():
        sys.exit(2)
    sys.stdout.write(lookup(sys.argv[1]))
