// 先判斷商品種類，以免把代號同樣以 B 結尾的特別股當成債券 ETF。
export function classifyProduct({ code = '', name = '', type = '', group = '' } = {}) {
  if (code === 'TAIEX' || type === '指數') return '指數'
  if (type === '特別股') return '特別股'
  if (!type.includes('ETF') && !group.includes('ETF') && !/^00\d/.test(code)) {
    return type === '股票' || /^\d{4}$/.test(code) ? '個股' : '其他商品'
  }
  if (/R$/.test(code) || /反向|反[12]/.test(name)) return '反向 ETF'
  if (/L$/.test(code) || /槓桿|正[23]/.test(name)) return '槓桿 ETF'
  if (/U$/.test(code) || /^期/.test(name)) return '期貨 ETF'
  if (/[BCD]$/.test(code) || name.includes('債')) return '債券 ETF'
  return '一般 ETF'
}

const risks = {
  指數: '大盤指數反映整體走勢，個別股票的表現可與指數不同。',
  個股: '個股價格會受公司營運與重大消息影響，請評估單一持股的集中風險。',
  特別股: '特別股的股息、贖回與清償條件依發行契約而異，請留意流動性風險。',
  '一般 ETF': '各 ETF 的投資範圍與持股集中度不同，請確認成分、費用及折溢價。',
  '反向 ETF':
    '反向 ETF 追求單日反向報酬，每日再平衡。長期表現會受複利與波動影響，偏離指數期間漲跌的反向報酬。',
  '槓桿 ETF': '槓桿 ETF 放大單日漲跌，每日再平衡。長期表現會受複利與波動影響，偏離指數期間漲跌的固定倍數。',
  '期貨 ETF': '期貨 ETF 受期貨價格和轉倉成本影響，走勢可與現貨不同。',
  '債券 ETF': '債券 ETF 會受利率、信用與匯率變動影響，配息及本金均無保證。',
  其他商品: '請先確認商品類別、交易規則及風險，再解讀技術指標。'
}

export function productRisk(product) {
  return risks[product]
}
