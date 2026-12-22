#!/usr/bin/env python3
"""更新上市、上櫃證券清單。使用 --check 只驗證並列出差異。"""

import argparse
import json
import os
import re
import sys
from collections import Counter
from datetime import datetime
from html.parser import HTMLParser
from http.client import HTTPException
from pathlib import Path
from tempfile import NamedTemporaryFile
from urllib.request import urlopen


OUTPUT = Path(__file__).resolve().parents[1] / "data" / "stocks.json"
SOURCE = "https://isin.twse.com.tw/isin/C_public.jsp?strMode="
MARKETS = {"上市": "2", "上櫃": "4"}
KINDS = {"股票", "創新板", "特別股", "ETF"}
# 確認兩個市場都取得完整的主要分類，避免錯誤頁或半份表格覆蓋本機清單。
MIN_COUNTS = {
    "上市": {"股票": 900, "ETF": 200, "特別股": 1, "創新板": 1},
    "上櫃": {"股票": 750, "ETF": 80},
}


class SecuritiesTable(HTMLParser):
    def __init__(self, market):
        super().__init__()
        self.market = market
        self.kind = ""
        self.cells = []
        self.cell = None
        self.entries = []
        self.counts = Counter()

    def handle_starttag(self, tag, attrs):
        if tag == "tr":
            self.cells = []
        elif tag == "td":
            self.cell = []

    def handle_data(self, text):
        if self.cell is not None:
            self.cell.append(text)

    def handle_endtag(self, tag):
        if tag == "td" and self.cell is not None:
            self.cells.append("".join(self.cell).strip())
            self.cell = None
        elif tag == "tr":
            if len(self.cells) == 1:
                self.kind = self.cells[0]
            elif self.kind in KINDS:
                self.add_entry()

    def add_entry(self):
        # 創新板的市場欄為「上市臺灣創新板」，本專案統一記錄成「上市|創新板」。
        if len(self.cells) != 7 or not self.cells[3].startswith(self.market):
            raise ValueError(f"{self.market} {self.kind} 欄位異常，請核對來源格式")
        parts = self.cells[0].split(maxsplit=1)
        if len(parts) != 2 or not re.fullmatch(r"[0-9]{4}[A-Z0-9]{0,2}", parts[0]):
            raise ValueError(f"證券代號或名稱異常：{self.cells[0]}")
        code, name = parts
        industry = self.cells[4]
        if any(c in name + industry for c in "|\n\r"):
            raise ValueError(f"{code} 名稱或產業別含有分隔符號")
        self.entries.append((code, "|".join((code, name, self.market, self.kind, industry))))
        self.counts[self.kind] += 1


def fetch_market(market, mode):
    with urlopen(SOURCE + mode, timeout=30) as response:
        # ISIN 頁面預設使用繁體中文 Big5（Windows CP950）。
        charset = response.headers.get_content_charset() or "cp950"
        text = response.read().decode(charset)
    match = re.search(r"最近更新日期\s*[:：]\s*(\d{4}/\d{2}/\d{2})", text)
    if not match:
        raise ValueError(f"{market} 未提供清單日期")
    date = datetime.strptime(match[1], "%Y/%m/%d").date().isoformat()
    table = SecuritiesTable(market)
    table.feed(text)
    table.close()
    for kind, minimum in MIN_COUNTS[market].items():
        if table.counts[kind] < minimum:
            raise ValueError(f"{market} {kind} 僅 {table.counts[kind]} 筆，低於下限 {minimum}")
    print(market, date, "、".join(f"{k} {v}" for k, v in sorted(table.counts.items())))
    return date, table.entries


def collect():
    dates = set()
    entries = {}
    for market, mode in MARKETS.items():
        date, stocks = fetch_market(market, mode)
        dates.add(date)
        for code, stock in stocks:
            if code in entries:
                raise ValueError(f"證券代號重複：{code}")
            entries[code] = stock
    if len(dates) != 1:
        raise ValueError("兩個市場的清單日期不同，請待公告同步後再試")
    date = dates.pop()
    if OUTPUT.is_file():
        previous = json.loads(OUTPUT.read_text(encoding="utf-8"))
        old = {row.split("|", 1)[0]: row for row in previous["stocks"]}
        if date < previous["date"]:
            raise ValueError("來源清單日期早於本機清單")
        if len(entries) < len(old) * 0.9:
            raise ValueError("清單筆數較本機減少超過一成，請檢查來源")
        added = entries.keys() - old.keys()
        removed = old.keys() - entries.keys()
        changed = {key for key in entries.keys() & old.keys() if old[key] != entries[key]}
        for label, codes in [("新增", added), ("移除", removed), ("欄位變更", changed)]:
            print(label, len(codes), " ".join(sorted(codes)))
    return {"date": date, "stocks": [entries[key] for key in sorted(entries)]}


def save(data):
    OUTPUT.parent.mkdir(parents=True, exist_ok=True)
    with NamedTemporaryFile("w", dir=OUTPUT.parent, encoding="utf-8", delete=False) as temp:
        try:
            json.dump(data, temp, ensure_ascii=False, indent=2)
            temp.write("\n")
            temp.flush()
            os.fsync(temp.fileno())
            temp.close()
            os.chmod(temp.name, 0o644)
            os.replace(temp.name, OUTPUT)
        finally:
            Path(temp.name).unlink(missing_ok=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="下載並驗證，不寫入檔案")
    args = parser.parse_args()
    try:
        data = collect()
        if not args.check:
            save(data)
        print("驗證通過，未寫入" if args.check else "已更新", len(data["stocks"]), "筆")
    except (OSError, HTTPException, ValueError, LookupError) as error:
        sys.exit(f"股票清單更新失敗：{error}")


if __name__ == "__main__":
    main()
