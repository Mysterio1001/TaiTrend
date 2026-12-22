#!/usr/bin/env python3
"""啟動 TaiTrend 本機網站，讓瀏覽器能以同源請求查詢櫃買中心月行情。"""

import argparse
import json
import re
import socket
from http.client import HTTPException
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import parse_qs, urlencode, urlsplit
from urllib.request import HTTPRedirectHandler, build_opener


ROOT = Path(__file__).resolve().parents[1]
STATIC_DIRS = {"data", "css", "js", "assets"}
TPEX = "https://www.tpex.org.tw/www/zh-tw/afterTrading/tradingStock"
TIMEOUT = 8


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def tpex_url(query):
    params = parse_qs(query, strict_parsing=True, keep_blank_values=True, max_num_fields=2)
    if set(params) != {"code", "month"}:
        raise ValueError
    code, month = params["code"][0], params["month"][0]
    if not re.fullmatch(r"[0-9]{4}[A-Z0-9]{0,2}", code):
        raise ValueError
    if not re.fullmatch(r"[0-9]{4}(0[1-9]|1[0-2])", month) or month.startswith("0000"):
        raise ValueError
    date = f"{month[:4]}/{month[4:]}/01"
    return TPEX + "?" + urlencode({"date": date, "code": code, "response": "json"})


def fetch_tpex(url):
    with build_opener(NoRedirect()).open(url, timeout=TIMEOUT) as response:
        data = json.load(response)
    if not isinstance(data, dict):
        raise ValueError
    return data


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT), **kwargs)

    def send_head(self):
        # 只提供網站檔案，不列出資料夾；GET、HEAD 都經過這項檢查。
        if urlsplit(self.path).path == "/":
            self.path = "/index.html"
        try:
            target = Path(self.translate_path(self.path)).resolve()
            relative = target.relative_to(ROOT)
            if (target.is_file() and
                    (relative == Path("index.html") or relative.parts[0] in STATIC_DIRS)):
                return super().send_head()
        except (OSError, RuntimeError, ValueError):
            pass
        self.send_error(404)
        return None

    def send_json(self, status, data):
        body = json.dumps(data, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        request = urlsplit(self.path)
        if request.path != "/api/tpex":
            return super().do_GET()
        try:
            url = tpex_url(request.query)
        except ValueError:
            return self.send_json(400, {"error": "請提供正確的證券代號及年月（YYYYMM）。"})
        try:
            data = fetch_tpex(url)
        except HTTPError as error:
            if error.code == 429:
                return self.send_json(429, {"error": "櫃買中心限制查詢次數，請稍後再試。"})
            return self.send_json(502, {"error": f"櫃買中心回應異常（HTTP {error.code}）。"})
        except (OSError, HTTPException, ValueError) as error:
            reason = error.reason if isinstance(error, URLError) else error
            if isinstance(reason, (socket.timeout, TimeoutError)):
                return self.send_json(504, {"error": "櫃買中心查詢逾時，請稍後再試。"})
            return self.send_json(502, {"error": "無法取得有效的櫃買中心資料。"})
        self.send_json(200, data)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("port", type=int, nargs="?", default=8000)
    args = parser.parse_args()
    with ThreadingHTTPServer(("127.0.0.1", args.port), Handler) as server:
        print(f"TaiTrend http://127.0.0.1:{server.server_port}/", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()
