"""Build, upload and submit ProfNudge to the Chrome Web Store (API v2).

Usage:
    python scripts/publish_cws.py auth --client-json <file>   # one-time sign-in with a Desktop app OAuth client
    python scripts/publish_cws.py build            # only build extension/.output/profnudge-<version>-chrome.zip
    python scripts/publish_cws.py status            # show the store's current status for the item
    python scripts/publish_cws.py upload --dry-run  # build and preview the upload without credentials or store calls
    python scripts/publish_cws.py upload            # build + upload the zip as a draft
    python scripts/publish_cws.py upload --submit   # build + upload + submit for review

Credentials are read from a JSON file outside the repo (never commit it):
    %USERPROFILE%\\.config\\nc-lc-sync\\cws.json   (override with CWS_CREDENTIALS=<path>)

    {
      "client_id": "...apps.googleusercontent.com",
      "client_secret": "...",
      "refresh_token": "...",
      "publisher_id": "..."
    }

The file is shared by every extension on the account. The item ID is DEFAULT_ITEM_ID below
(override with CWS_ITEM_ID=<id>).
"""

import argparse
import json
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from tempfile import NamedTemporaryFile
from zipfile import BadZipFile, ZipFile

ROOT = Path(__file__).resolve().parent.parent
EXT = ROOT / "extension"
DEFAULT_ITEM_ID = "iheikcnfpflpekidkiaimcioeoandgff"

API = "https://chromewebstore.googleapis.com"
TOKEN_URL = "https://oauth2.googleapis.com/token"


def manifest_version() -> str:
    return json.loads((EXT / "package.json").read_text(encoding="utf-8"))["version"]


def build() -> Path:
    import subprocess

    version = manifest_version()
    try:
        subprocess.run(["npm.cmd" if os.name == "nt" else "npm", "run", "zip"], cwd=EXT, check=True)
    except FileNotFoundError:
        sys.exit("npm is required. Install Node.js and run npm ci in extension/.")
    except subprocess.CalledProcessError as e:
        sys.exit(f"Extension ZIP build failed (exit {e.returncode}).")
    out = EXT / ".output" / f"profnudge-{version}-chrome.zip"
    try:
        with ZipFile(out) as archive:
            manifest = json.loads(archive.read("manifest.json"))
            corrupt_entry = archive.testzip()
    except (OSError, BadZipFile, KeyError, ValueError) as e:
        sys.exit(f"Invalid extension ZIP {out}: {e}")
    if corrupt_entry:
        sys.exit(f"Invalid extension ZIP {out}: corrupt entry {corrupt_entry}")
    zip_version = manifest.get("version") if isinstance(manifest, dict) else None
    if zip_version != version:
        sys.exit(f"ZIP manifest version {zip_version!r} does not match package version {version}.")
    print(f"Built {out.relative_to(ROOT)}")
    return out


def load_credentials() -> dict:
    path = credentials_path()
    if not path.exists():
        sys.exit(f"Credentials file not found: {path}\nSee the docstring at the top of this script.")
    creds = json.loads(path.read_text(encoding="utf-8"))
    missing = [k for k in ("client_id", "client_secret", "refresh_token", "publisher_id") if not creds.get(k)]
    if missing:
        sys.exit(f"Missing keys in {path}: {', '.join(missing)}")
    # The credentials file is shared by every extension on the account; the item is per project.
    creds["item_id"] = os.environ.get("CWS_ITEM_ID", DEFAULT_ITEM_ID)
    if not creds["item_id"]:
        sys.exit("Set DEFAULT_ITEM_ID in scripts/publish_cws.py (or CWS_ITEM_ID) to ProfNudge's item ID.")
    return creds


def request(method: str, url: str, token: str | None = None, data: bytes | None = None,
            content_type: str | None = None) -> dict:
    req = urllib.request.Request(url, data=data, method=method)
    if token:
        req.add_header("Authorization", f"Bearer {token}")
    if content_type:
        req.add_header("Content-Type", content_type)
    try:
        with urllib.request.urlopen(req, timeout=120) as resp:
            body = resp.read().decode("utf-8")
            return json.loads(body) if body else {}
    except urllib.error.HTTPError as e:
        sys.exit(f"{method} {url} failed: HTTP {e.code}\n{e.read().decode('utf-8', 'replace')}")
    except (urllib.error.URLError, TimeoutError) as e:
        sys.exit(f"{method} {url} failed: {e}")


def access_token(creds: dict) -> str:
    form = urllib.parse.urlencode({
        "client_id": creds["client_id"],
        "client_secret": creds["client_secret"],
        "refresh_token": creds["refresh_token"],
        "grant_type": "refresh_token",
    }).encode()
    return request("POST", TOKEN_URL, data=form, content_type="application/x-www-form-urlencoded")["access_token"]


def credentials_path() -> Path:
    return Path(os.environ.get("CWS_CREDENTIALS", Path.home() / ".config" / "nc-lc-sync" / "cws.json"))


def authorize(client_json: str | None) -> None:
    """One-time sign-in: gets a refresh token through a local loopback redirect and saves it."""
    import base64
    import hashlib
    import http.server
    import secrets
    import webbrowser

    path = credentials_path()
    creds = json.loads(path.read_text(encoding="utf-8")) if path.exists() else {}
    if client_json:
        client = json.loads(Path(client_json).read_text(encoding="utf-8"))
        if "web" in client:
            sys.exit("Create a Desktop app OAuth client in Google Cloud and pass its JSON to --client-json.")
        client = client.get("installed", client)
        creds["client_id"], creds["client_secret"] = client["client_id"], client["client_secret"]
    if not creds.get("client_id") or not creds.get("client_secret"):
        sys.exit("Need client_id and client_secret: pass --client-json <downloaded client file>.")

    state = secrets.token_urlsafe(16)
    verifier = secrets.token_urlsafe(64)
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()
    result: dict = {}

    class Handler(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            query = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
            if query.get("state", [None])[0] == state and ("code" in query or "error" in query):
                result.update({k: v[0] for k, v in query.items()})
            else:
                self.send_error(400, "Invalid OAuth callback")
                return
            self.send_response(200)
            self.send_header("Content-Type", "text/html")
            self.end_headers()
            self.wfile.write(b"<p>Done. You can close this tab and return to the terminal.</p>")

        def log_message(self, *args):
            pass

    with http.server.HTTPServer(("127.0.0.1", 0), Handler) as server:
        redirect_uri = f"http://127.0.0.1:{server.server_port}"
        auth_url = "https://accounts.google.com/o/oauth2/v2/auth?" + urllib.parse.urlencode({
            "client_id": creds["client_id"],
            "redirect_uri": redirect_uri,
            "response_type": "code",
            "scope": "https://www.googleapis.com/auth/chromewebstore",
            "access_type": "offline",
            "prompt": "consent",
            "state": state,
            "code_challenge": challenge,
            "code_challenge_method": "S256",
        })
        print(f"Opening your browser to sign in. If it doesn't open, visit:\n{auth_url}", flush=True)
        webbrowser.open(auth_url)
        deadline = time.monotonic() + 300
        while not result:
            server.timeout = deadline - time.monotonic()
            if server.timeout <= 0:
                sys.exit("No OAuth callback received within five minutes. Check the client type and try again.")
            server.handle_request()
    if "error" in result:
        sys.exit(f"Sign-in failed: {result['error']}")

    form = urllib.parse.urlencode({
        "client_id": creds["client_id"],
        "client_secret": creds["client_secret"],
        "code": result["code"],
        "code_verifier": verifier,
        "grant_type": "authorization_code",
        "redirect_uri": redirect_uri,
    }).encode()
    tokens = request("POST", TOKEN_URL, data=form, content_type="application/x-www-form-urlencoded")
    if "refresh_token" not in tokens:
        sys.exit("Google returned no refresh token. Remove the app's access at "
                 "https://myaccount.google.com/permissions and run auth again.")
    creds["refresh_token"] = tokens["refresh_token"]
    creds.pop("item_id", None)
    creds.setdefault("publisher_id", "")
    path.parent.mkdir(parents=True, exist_ok=True)
    with NamedTemporaryFile(mode="w", encoding="utf-8", dir=path.parent, delete=False) as temp:
        temp_path = Path(temp.name)
        try:
            json.dump(creds, temp, indent=2)
            temp.close()
            temp_path.replace(path)
        finally:
            temp_path.unlink(missing_ok=True)
    print(f"Saved refresh token to {path}")
    if not creds["publisher_id"]:
        print("Still needed: add your publisher_id to that file (Developer Dashboard > Publisher > Settings).")


def item_path(creds: dict) -> str:
    return f"publishers/{creds['publisher_id']}/items/{creds['item_id']}"


def fetch_status(creds: dict, token: str) -> dict:
    return request("GET", f"{API}/v2/{item_path(creds)}:fetchStatus", token)


def upload(creds: dict, token: str, zip_path: Path) -> None:
    print(f"Uploading {zip_path.name} ...")
    result = request("POST", f"{API}/upload/v2/{item_path(creds)}:upload", token,
                     data=zip_path.read_bytes(), content_type="application/zip")
    status = result
    state = status.get("uploadState")
    print(f"Upload state: {state}")
    for _ in range(30):
        if state not in ("IN_PROGRESS", "UPLOAD_IN_PROGRESS"):
            break
        time.sleep(5)
        status = fetch_status(creds, token)
        state = status.get("lastAsyncUploadState")
        print(f"Upload state: {state}")
    if state != "SUCCEEDED":
        sys.exit(f"Upload did not succeed (state: {state}). Last response:\n{json.dumps(status, indent=2)}")
    print(f"Uploaded version {result.get('crxVersion') or manifest_version()} as a draft.")


def submit(creds: dict, token: str) -> None:
    result = request("POST", f"{API}/v2/{item_path(creds)}:publish", token,
                     data=b"{}", content_type="application/json")
    print("Submitted for review. The store publishes on approval with the item's existing visibility settings.")
    print(json.dumps(result, indent=2))


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter,
                                     allow_abbrev=False)
    parser.add_argument("command", choices=["auth", "build", "status", "upload"])
    parser.add_argument("--submit", action="store_true", help="after uploading, submit for review")
    parser.add_argument("--dry-run", action="store_true", help="upload: build and preview without any store calls")
    parser.add_argument("--client-json", help="auth: OAuth client file downloaded from Google Cloud")
    args = parser.parse_args()
    if args.command != "upload" and (args.submit or args.dry_run):
        parser.error("--submit and --dry-run are only valid with upload")
    if args.command != "auth" and args.client_json is not None:
        parser.error("--client-json is only valid with auth")

    if args.command == "auth":
        authorize(args.client_json)
        return
    if args.command == "build":
        build()
        return
    if args.dry_run:
        zip_path = build()
        action = "upload and submit for review" if args.submit else "upload as a draft"
        print(f"Dry run: would {action}: {zip_path.name}")
        return

    creds = load_credentials()
    if args.command == "status":
        print(json.dumps(fetch_status(creds, access_token(creds)), indent=2))
        return

    zip_path = build()
    token = access_token(creds)
    upload(creds, token, zip_path)
    if args.submit:
        submit(creds, token)
    else:
        print("Draft ready. Submit it for review in the Developer Dashboard when ready.")


if __name__ == "__main__":
    main()
