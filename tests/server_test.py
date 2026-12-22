import json
import socket
import threading
import unittest
from http.client import HTTPConnection
from io import BytesIO
from unittest.mock import patch
from urllib.error import HTTPError, URLError

from scripts import serve


class QuietHandler(serve.Handler):
    def log_message(self, *args):
        pass


class ServerTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = serve.ThreadingHTTPServer(("127.0.0.1", 0), QuietHandler)
        cls.thread = threading.Thread(target=cls.server.serve_forever, args=(0.05,))
        cls.thread.start()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.thread.join()
        cls.server.server_close()

    def request(self, path, method="GET"):
        conn = HTTPConnection(*self.server.server_address, timeout=3)
        try:
            conn.request(method, path)
            response = conn.getresponse()
            return response.status, response.headers, response.read()
        finally:
            conn.close()

    def test_static_site(self):
        for path in ["/", "/index.html", "/data/stocks.json", "/assets/logo.jpg",
                     "/css/style.css", "/js/ui/index.js?v=1"]:
            with self.subTest(path=path):
                status, headers, body = self.request(path)
                self.assertEqual(status, 200)
                self.assertTrue(body)
                if path.startswith("/js/"):
                    self.assertIn("javascript", headers["Content-Type"])
        for path in ["/data/", "/package.json", "/scripts/serve.py", "/api/other"]:
            for method in ["GET", "HEAD"]:
                with self.subTest(path=path, method=method):
                    self.assertEqual(self.request(path, method)[0], 404)

    @patch("scripts.serve.build_opener")
    def test_tpex_request_and_response(self, opener):
        payload = {"stat": "ok", "tables": [{"title": "環球晶", "data": [["115/12/01"]]}]}
        upstream = opener.return_value.open
        upstream.return_value = BytesIO(json.dumps(payload).encode())
        status, headers, body = self.request("/api/tpex?code=6488&month=202612")
        self.assertEqual(status, 200)
        self.assertIn("application/json", headers["Content-Type"])
        self.assertEqual(headers["Cache-Control"], "no-store")
        self.assertEqual(json.loads(body), payload)
        self.assertIsInstance(opener.call_args.args[0], serve.NoRedirect)
        upstream.assert_called_once_with(
            "https://www.tpex.org.tw/www/zh-tw/afterTrading/tradingStock"
            "?date=2026%2F12%2F01&code=6488&response=json", timeout=serve.TIMEOUT)
        self.assertIn("code=00679B", serve.tpex_url("month=202601&code=00679B"))

    @patch("scripts.serve.fetch_tpex")
    def test_invalid_queries_are_rejected_locally(self, fetch):
        for query in ["", "code=6488", "month=202612", "code=abc&month=202612",
                      "code=6488a&month=202612", "code=6488XYZ&month=202612",
                      "code=6488&month=202613", "code=6488&month=202600",
                      "code=6488&month=202612&code=0050", "code=6488&month=202612&extra=1"]:
            with self.subTest(query=query):
                status, _, body = self.request("/api/tpex?" + query)
                self.assertEqual(status, 400)
                self.assertIn("error", json.loads(body))
        fetch.assert_not_called()

    @patch("scripts.serve.build_opener")
    def test_upstream_errors(self, opener):
        upstream = opener.return_value.open
        for failure, expected in [
            (socket.timeout(), 504), (URLError(socket.timeout()), 504),
            (URLError("無連線"), 502), (HTTPError("", 429, "", {}, None), 429),
            (HTTPError("", 503, "", {}, None), 502),
            (BytesIO(b"<html>"), 502), (BytesIO(b"null"), 502),
        ]:
            with self.subTest(failure=failure):
                upstream.side_effect = [failure]
                status, _, body = self.request("/api/tpex?code=6488&month=202612")
                self.assertEqual(status, expected)
                self.assertIn("error", json.loads(body))


if __name__ == "__main__":
    unittest.main()
