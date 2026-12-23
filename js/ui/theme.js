// 在載入樣式前套用偏好，避免重新整理時閃過另一個主題。
(() => {
  const key = 'taitrend-theme-v1'
  const system = window.matchMedia('(prefers-color-scheme: dark)')
  const root = document.documentElement
  let preference
  try {
    const saved = localStorage.getItem(key)
    if (saved === 'dark' || saved === 'light') preference = saved
  } catch {
    // 停用網站儲存時仍可在本頁切換。
  }

  function applyTheme() {
    const theme = preference ?? (system.matches ? 'dark' : 'light')
    root.dataset.theme = theme
    const button = document.getElementById('theme-toggle')
    if (!button) return
    button.title = theme === 'dark' ? '切換至淺色模式' : '切換至深色模式'
    button.setAttribute('aria-label', button.title)
  }

  applyTheme()
  if (!preference) system.addEventListener('change', applyTheme)
  document.addEventListener('DOMContentLoaded', () => {
    applyTheme()
    document.getElementById('theme-toggle').addEventListener('click', () => {
      system.removeEventListener('change', applyTheme)
      preference = root.dataset.theme === 'dark' ? 'light' : 'dark'
      applyTheme()
      try {
        localStorage.setItem(key, preference)
      } catch {
        // 保留本頁選擇。
      }
    })
  })
})()
