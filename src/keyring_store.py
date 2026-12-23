#!/usr/bin/env python3
"""Savanna password storage in the GNOME keyring (libsecret), one item per login, visible in Seahorse
("Passwords and Keys") as "Savanna: <host> (<user>)".

Long-lived process; one JSON request per line on stdin, one JSON reply per line on stdout.
  {"cmd": "status"}                                       -> {"ok": true}
  {"cmd": "store", "id", "origin", "username", "secret"}  -> {"ok": true}   (creates or replaces)
  {"cmd": "get", "id"}                                    -> {"ok": true, "secret": "..." | null}
  {"cmd": "delete", "id"}                                 -> {"ok": true}
  {"cmd": "list"}                                         -> {"ok": true, "items": [{id, origin, username}]}  (no secrets)
  {"cmd": "store_card", "id", "label", "secret"} / {"cmd": "get_card", "id"} / {"cmd": "delete_card", "id"}  (card numbers)
  {"cmd": "store_key", "name", "secret"} / {"cmd": "get_key", "name"} / {"cmd": "delete_key", "name"}
      -> other Savanna secrets (e.g. the profile backup key), schema io.github.jgu.Savanna.Key
Secrets are never printed except as the reply to "get"/"get_key", and never logged.
"""
import json
import sys
from urllib.parse import urlsplit

import gi

gi.require_version("Secret", "1")
from gi.repository import Secret  # noqa: E402

S = Secret.SchemaAttributeType.STRING
PW = Secret.Schema.new("io.github.jgu.Savanna.Password", Secret.SchemaFlags.NONE,
                       {"id": S, "origin": S, "username": S, "application": S})
KEY = Secret.Schema.new("io.github.jgu.Savanna.Key", Secret.SchemaFlags.NONE, {"name": S, "application": S})
CARD = Secret.Schema.new("io.github.jgu.Savanna.Card", Secret.SchemaFlags.NONE, {"id": S, "application": S})
# every profile and every site opened as an app has entries of its own
APP = "linux-savanna-browser" + (":" + sys.argv[1] if len(sys.argv) > 1 and sys.argv[1].isalnum() else "")


def label(origin, username):
    host = urlsplit(origin).netloc or origin
    return f"Savanna: {host} ({username})" if username else f"Savanna: {host}"


def handle(req):
    cmd = req.get("cmd")
    if cmd == "status":
        Secret.password_search_sync(PW, {"application": APP}, Secret.SearchFlags.NONE, None)
        return {}
    if cmd == "store":
        attrs = {"id": str(req["id"]), "origin": str(req["origin"]), "username": str(req.get("username", "")), "application": APP}
        # replace an older item with the same id (the origin or user name may have changed)
        Secret.password_clear_sync(PW, {"id": attrs["id"], "application": APP}, None)
        if not Secret.password_store_sync(PW, attrs, Secret.COLLECTION_DEFAULT, label(attrs["origin"], attrs["username"]),
                                          str(req["secret"]), None):
            raise RuntimeError("store failed")
        return {}
    if cmd == "get":
        return {"secret": Secret.password_lookup_sync(PW, {"id": str(req["id"]), "application": APP}, None)}
    if cmd == "delete":
        Secret.password_clear_sync(PW, {"id": str(req["id"]), "application": APP}, None)
        return {}
    if cmd == "list":
        found = Secret.password_search_sync(PW, {"application": APP}, Secret.SearchFlags.ALL, None)
        items = []
        for it in found:
            a = it.get_attributes()
            items.append({"id": a.get("id", ""), "origin": a.get("origin", ""), "username": a.get("username", "")})
        return {"items": items}
    if cmd == "store_card":
        attrs = {"id": str(req["id"]), "application": APP}
        Secret.password_clear_sync(CARD, attrs, None)
        if not Secret.password_store_sync(CARD, attrs, Secret.COLLECTION_DEFAULT, str(req.get("label", "Savanna: card")),
                                          str(req["secret"]), None):
            raise RuntimeError("store failed")
        return {}
    if cmd == "get_card":
        return {"secret": Secret.password_lookup_sync(CARD, {"id": str(req["id"]), "application": APP}, None)}
    if cmd == "delete_card":
        Secret.password_clear_sync(CARD, {"id": str(req["id"]), "application": APP}, None)
        return {}
    if cmd == "store_key":
        attrs = {"name": str(req["name"]), "application": APP}
        if not Secret.password_store_sync(KEY, attrs, Secret.COLLECTION_DEFAULT, f"Savanna: {req['name']}", str(req["secret"]), None):
            raise RuntimeError("store failed")
        return {}
    if cmd == "get_key":
        return {"secret": Secret.password_lookup_sync(KEY, {"name": str(req["name"]), "application": APP}, None)}
    if cmd == "delete_key":
        Secret.password_clear_sync(KEY, {"name": str(req["name"]), "application": APP}, None)
        return {}
    if cmd == "wipe":  # a removed profile or app; never the default one
        if ":" not in APP:
            raise ValueError("refused")
        for schema in (PW, CARD, KEY):
            Secret.password_clear_sync(schema, {"application": APP}, None)
        return {}
    raise ValueError("bad command")


def main():
    for line in sys.stdin:
        try:
            res = handle(json.loads(line))
            res["ok"] = True
        except Exception as e:  # noqa: BLE001
            res = {"ok": False, "error": type(e).__name__, "detail": str(e)[:200]}
        sys.stdout.write(json.dumps(res) + "\n")
        sys.stdout.flush()


if __name__ == "__main__":
    main()
