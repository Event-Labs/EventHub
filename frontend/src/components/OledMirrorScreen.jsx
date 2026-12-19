import { useEffect, useRef, useState } from 'react'
import { ChevronRight, Monitor, RotateCcw } from 'lucide-react'

const OLED_WIDTH = 128
const OLED_HEIGHT = 64
const OLED_RESULT_HOLD_MS = 3 * 60 * 1000

/* Exact 5x7 ASCII font bitmap ported verbatim from E:\ESP32\Projects\EventHub_QR_Checkin\main\oled_ssd1306.c */
const FONT5X7 = [
  [0x00, 0x00, 0x00, 0x00, 0x00], /* ' ' */
  [0x00, 0x00, 0x5f, 0x00, 0x00], /* '!' */
  [0x00, 0x07, 0x00, 0x07, 0x00], /* '"' */
  [0x14, 0x7f, 0x14, 0x7f, 0x14], /* '#' */
  [0x24, 0x2a, 0x7f, 0x2a, 0x12], /* '$' */
  [0x23, 0x13, 0x08, 0x64, 0x62], /* '%' */
  [0x36, 0x49, 0x55, 0x22, 0x50], /* '&' */
  [0x00, 0x05, 0x03, 0x00, 0x00], /* ''' */
  [0x00, 0x1c, 0x22, 0x41, 0x00], /* '(' */
  [0x00, 0x41, 0x22, 0x1c, 0x00], /* ')' */
  [0x14, 0x08, 0x3e, 0x08, 0x14], /* '*' */
  [0x08, 0x08, 0x3e, 0x08, 0x08], /* '+' */
  [0x00, 0x50, 0x30, 0x00, 0x00], /* ',' */
  [0x08, 0x08, 0x08, 0x08, 0x08], /* '-' */
  [0x00, 0x60, 0x60, 0x00, 0x00], /* '.' */
  [0x20, 0x10, 0x08, 0x04, 0x02], /* '/' */
  [0x3e, 0x51, 0x49, 0x45, 0x3e], /* '0' */
  [0x00, 0x42, 0x7f, 0x40, 0x00], /* '1' */
  [0x42, 0x61, 0x51, 0x49, 0x46], /* '2' */
  [0x21, 0x41, 0x45, 0x4b, 0x31], /* '3' */
  [0x18, 0x14, 0x12, 0x7f, 0x10], /* '4' */
  [0x27, 0x45, 0x45, 0x45, 0x39], /* '5' */
  [0x3c, 0x4a, 0x49, 0x49, 0x30], /* '6' */
  [0x01, 0x71, 0x09, 0x05, 0x03], /* '7' */
  [0x36, 0x49, 0x49, 0x49, 0x36], /* '8' */
  [0x06, 0x49, 0x49, 0x29, 0x1e], /* '9' */
  [0x00, 0x36, 0x36, 0x00, 0x00], /* ':' */
  [0x00, 0x56, 0x36, 0x00, 0x00], /* ';' */
  [0x08, 0x14, 0x22, 0x41, 0x00], /* '<' */
  [0x14, 0x14, 0x14, 0x14, 0x14], /* '=' */
  [0x00, 0x41, 0x22, 0x14, 0x08], /* '>' */
  [0x02, 0x01, 0x51, 0x09, 0x06], /* '?' */
  [0x32, 0x49, 0x79, 0x41, 0x3e], /* '@' */
  [0x7e, 0x11, 0x11, 0x11, 0x7e], /* 'A' */
  [0x7f, 0x49, 0x49, 0x49, 0x36], /* 'B' */
  [0x3e, 0x41, 0x41, 0x41, 0x22], /* 'C' */
  [0x7f, 0x41, 0x41, 0x22, 0x1c], /* 'D' */
  [0x7f, 0x49, 0x49, 0x49, 0x41], /* 'E' */
  [0x7f, 0x09, 0x09, 0x09, 0x01], /* 'F' */
  [0x3e, 0x41, 0x49, 0x49, 0x7a], /* 'G' */
  [0x7f, 0x08, 0x08, 0x08, 0x7f], /* 'H' */
  [0x00, 0x41, 0x7f, 0x41, 0x00], /* 'I' */
  [0x20, 0x40, 0x41, 0x3f, 0x01], /* 'J' */
  [0x7f, 0x08, 0x14, 0x22, 0x41], /* 'K' */
  [0x7f, 0x40, 0x40, 0x40, 0x40], /* 'L' */
  [0x7f, 0x02, 0x0c, 0x02, 0x7f], /* 'M' */
  [0x7f, 0x04, 0x08, 0x10, 0x7f], /* 'N' */
  [0x3e, 0x41, 0x41, 0x41, 0x3e], /* 'O' */
  [0x7f, 0x09, 0x09, 0x09, 0x06], /* 'P' */
  [0x3e, 0x41, 0x51, 0x21, 0x5e], /* 'Q' */
  [0x7f, 0x09, 0x19, 0x29, 0x46], /* 'R' */
  [0x46, 0x49, 0x49, 0x49, 0x31], /* 'S' */
  [0x01, 0x01, 0x7f, 0x01, 0x01], /* 'T' */
  [0x3f, 0x40, 0x40, 0x40, 0x3f], /* 'U' */
  [0x1f, 0x20, 0x40, 0x20, 0x1f], /* 'V' */
  [0x3f, 0x40, 0x38, 0x40, 0x3f], /* 'W' */
  [0x63, 0x14, 0x08, 0x14, 0x63], /* 'X' */
  [0x07, 0x08, 0x70, 0x08, 0x07], /* 'Y' */
  [0x61, 0x51, 0x49, 0x45, 0x43], /* 'Z' */
  [0x00, 0x7f, 0x41, 0x41, 0x00], /* '[' */
  [0x02, 0x04, 0x08, 0x10, 0x20], /* '\' */
  [0x00, 0x41, 0x41, 0x7f, 0x00], /* ']' */
  [0x04, 0x02, 0x01, 0x02, 0x04], /* '^' */
  [0x40, 0x40, 0x40, 0x40, 0x40], /* '_' */
  [0x00, 0x01, 0x02, 0x04, 0x00], /* '`' */
  [0x20, 0x54, 0x54, 0x54, 0x78], /* 'a' */
  [0x7f, 0x48, 0x44, 0x44, 0x38], /* 'b' */
  [0x38, 0x44, 0x44, 0x44, 0x20], /* 'c' */
  [0x38, 0x44, 0x44, 0x48, 0x7f], /* 'd' */
  [0x38, 0x54, 0x54, 0x54, 0x18], /* 'e' */
  [0x08, 0x7e, 0x09, 0x01, 0x02], /* 'f' */
  [0x0c, 0x52, 0x52, 0x52, 0x3e], /* 'g' */
  [0x7f, 0x08, 0x04, 0x04, 0x78], /* 'h' */
  [0x00, 0x44, 0x7d, 0x40, 0x00], /* 'i' */
  [0x20, 0x40, 0x44, 0x3d, 0x00], /* 'j' */
  [0x7f, 0x10, 0x28, 0x44, 0x00], /* 'k' */
  [0x00, 0x41, 0x7f, 0x40, 0x00], /* 'l' */
  [0x7c, 0x04, 0x18, 0x04, 0x78], /* 'm' */
  [0x7c, 0x08, 0x04, 0x04, 0x78], /* 'n' */
  [0x38, 0x44, 0x44, 0x44, 0x38], /* 'o' */
  [0x7c, 0x14, 0x14, 0x14, 0x08], /* 'p' */
  [0x08, 0x14, 0x14, 0x18, 0x7c], /* 'q' */
  [0x7c, 0x08, 0x04, 0x04, 0x08], /* 'r' */
  [0x48, 0x54, 0x54, 0x54, 0x20], /* 's' */
  [0x04, 0x3f, 0x44, 0x40, 0x20], /* 't' */
  [0x3c, 0x40, 0x40, 0x20, 0x7c], /* 'u' */
  [0x1c, 0x20, 0x40, 0x20, 0x1c], /* 'v' */
  [0x3c, 0x40, 0x30, 0x40, 0x3c], /* 'w' */
  [0x44, 0x28, 0x10, 0x28, 0x44], /* 'x' */
  [0x0c, 0x50, 0x50, 0x50, 0x3c], /* 'y' */
  [0x44, 0x64, 0x54, 0x4c, 0x44], /* 'z' */
  [0x00, 0x08, 0x36, 0x41, 0x00], /* '{' */
  [0x00, 0x00, 0x7f, 0x00, 0x00], /* '|' */
  [0x00, 0x41, 0x36, 0x08, 0x00], /* '}' */
  [0x08, 0x04, 0x08, 0x10, 0x08], /* '~' */
]

function toAscii(str) {
  if (!str) return ''
  return String(str)
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2022\u00B7]/g, '*')
    .replace(/\u00A0/g, ' ')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
}

function createFramebuffer() {
  const buf = new Uint8Array(OLED_WIDTH * OLED_HEIGHT)
  const setPixel = (x, y, on = true) => {
    const ix = Math.trunc(x)
    const iy = Math.trunc(y)
    if (ix < 0 || ix >= OLED_WIDTH || iy < 0 || iy >= OLED_HEIGHT) return
    buf[iy * OLED_WIDTH + ix] = on ? 1 : 0
  }
  const hline = (x, y, w) => {
    for (let i = 0; i < w; i += 1) setPixel(x + i, y, true)
  }
  const fillRect = (x, y, w, h) => {
    for (let dy = 0; dy < h; dy += 1) {
      for (let dx = 0; dx < w; dx += 1) setPixel(x + dx, y + dy, true)
    }
  }
  const rect = (x, y, w, h) => {
    if (w <= 0 || h <= 0) return
    for (let i = 0; i < w; i += 1) {
      setPixel(x + i, y, true)
      setPixel(x + i, y + h - 1, true)
    }
    for (let j = 0; j < h; j += 1) {
      setPixel(x, y + j, true)
      setPixel(x + w - 1, y + j, true)
    }
  }
  const circle = (cx, cy, r) => {
    let x = r
    let y = 0
    let err = 1 - x
    while (x >= y) {
      setPixel(cx + x, cy + y, true)
      setPixel(cx + y, cy + x, true)
      setPixel(cx - y, cy + x, true)
      setPixel(cx - x, cy + y, true)
      setPixel(cx - x, cy - y, true)
      setPixel(cx - y, cy - x, true)
      setPixel(cx + y, cy - x, true)
      setPixel(cx + x, cy - y, true)
      y += 1
      if (err < 0) {
        err += 2 * y + 1
      } else {
        x -= 1
        err += 2 * (y - x) + 1
      }
    }
  }
  const thickLine = (x0Init, y0Init, x1, y1, halfThick) => {
    let x0 = x0Init
    let y0 = y0Init
    const dx = Math.abs(x1 - x0)
    const sx = x0 < x1 ? 1 : -1
    const dy = -Math.abs(y1 - y0)
    const sy = y0 < y1 ? 1 : -1
    let err = dx + dy
    while (true) {
      for (let ox = -halfThick; ox <= halfThick; ox += 1) {
        for (let oy = -halfThick; oy <= halfThick; oy += 1) {
          if (ox * ox + oy * oy <= halfThick * halfThick + 1) {
            setPixel(x0 + ox, y0 + oy, true)
          }
        }
      }
      if (x0 === x1 && y0 === y1) break
      const e2 = 2 * err
      if (e2 >= dy) {
        err += dy
        x0 += sx
      }
      if (e2 <= dx) {
        err += dx
        y0 += sy
      }
    }
  }
  const drawChar = (x, y, ch, scale = 1) => {
    let code = ch.charCodeAt(0)
    if (code < 0x20 || code > 0x7e) code = 0x3f
    const glyph = FONT5X7[code - 0x20]
    for (let col = 0; col < 5; col += 1) {
      const bits = glyph[col]
      for (let row = 0; row < 7; row += 1) {
        if (bits & (1 << row)) {
          if (scale <= 1) {
            setPixel(x + col, y + row, true)
          } else {
            fillRect(x + col * scale, y + row * scale, scale, scale)
          }
        }
      }
    }
  }
  const drawText = (xInit, y, str, maxChars, scale = 1) => {
    if (!str) return
    const ascii = toAscii(str)
    const sc = scale > 1 ? scale : 1
    const step = 6 * sc
    let x = xInit
    let drawn = 0
    for (let i = 0; i < ascii.length && drawn < maxChars && x + 5 * sc <= OLED_WIDTH; i += 1) {
      const ch = ascii[i]
      if (ch.charCodeAt(0) < 0x20) continue
      drawChar(x, y, ch, scale)
      x += step
      drawn += 1
    }
  }
  const drawWifiBars = (x, y, connected, rssi) => {
    if (!connected) {
      setPixel(x + 1, y + 1, true)
      setPixel(x + 5, y + 1, true)
      setPixel(x + 2, y + 2, true)
      setPixel(x + 4, y + 2, true)
      setPixel(x + 3, y + 3, true)
      setPixel(x + 2, y + 4, true)
      setPixel(x + 4, y + 4, true)
      setPixel(x + 1, y + 5, true)
      setPixel(x + 5, y + 5, true)
      fillRect(x + 8, y + 5, 2, 2)
      return
    }
    const r = Number.isFinite(Number(rssi)) ? Number(rssi) : -60
    let bars = 1
    if (r >= -55) bars = 4
    else if (r >= -67) bars = 3
    else if (r >= -78) bars = 2
    for (let b = 0; b < 4; b += 1) {
      const bh = 2 + b * 2
      const bx = x + b * 3
      const by = y + (8 - bh)
      if (b < bars) fillRect(bx, by, 2, bh)
      else fillRect(bx, y + 6, 2, 1)
    }
  }
  const drawTick = (cx, cy) => {
    circle(cx, cy, 15)
    thickLine(cx - 7, cy, cx - 2, cy + 6, 1)
    thickLine(cx - 2, cy + 6, cx + 8, cy - 6, 1)
  }
  const drawCross = (cx, cy) => {
    circle(cx, cy, 15)
    thickLine(cx - 7, cy - 7, cx + 7, cy + 7, 1)
    thickLine(cx + 7, cy - 7, cx - 7, cy + 7, 1)
  }
  const drawQr = (x, y) => {
    rect(x, y, 9, 9)
    fillRect(x + 3, y + 3, 3, 3)
    rect(x + 15, y, 9, 9)
    fillRect(x + 18, y + 3, 3, 3)
    rect(x, y + 15, 9, 9)
    fillRect(x + 3, y + 18, 3, 3)
    fillRect(x + 11, y + 2, 2, 2)
    fillRect(x + 11, y + 7, 3, 3)
    fillRect(x + 3, y + 11, 3, 2)
    fillRect(x + 10, y + 12, 4, 4)
    fillRect(x + 17, y + 11, 3, 3)
    fillRect(x + 12, y + 18, 3, 3)
    fillRect(x + 18, y + 18, 5, 5)
  }

  return {
    buf,
    hline,
    drawText,
    drawWifiBars,
    drawTick,
    drawCross,
    drawQr,
  }
}

function formatOledShortTime(val) {
  if (!val) return ''
  const d = new Date(val)
  if (Number.isNaN(d.getTime())) return ''
  return d.toTimeString().slice(0, 8)
}

function resolveTicketDisplayState(lastScan, autoConfirm, oledTestFlash, nowMs) {
  if (oledTestFlash && nowMs - oledTestFlash.at < 4000) {
    return {
      status: oledTestFlash.ok ? 'OK' : 'NET_ERR',
      code: oledTestFlash.code || 'TEST PASS',
      subMsg: oledTestFlash.subMsg || 'PHAN CUNG OK',
    }
  }

  if (!lastScan) {
    return { status: 'IDLE', code: '', subMsg: '' }
  }

  const ts = lastScan.scanned_at ? new Date(lastScan.scanned_at).getTime() : 0
  if (ts > 0 && nowMs - ts > OLED_RESULT_HOLD_MS) {
    return { status: 'IDLE', code: '', subMsg: '' }
  }

  const code = toAscii(lastScan.ticket_code || '--')
  if (lastScan.result === 'OK' || (lastScan.success && lastScan.action !== 'verify')) {
    return { status: 'OK', code, subMsg: 'VE HOP LE' }
  }
  if (lastScan.result === 'VERIFIED') {
    return { status: 'VERIFIED', code, subMsg: 'BAM XAC NHAN' }
  }
  if (lastScan.result === 'USED') {
    return { status: 'USED', code, subMsg: 'DA CHECKIN ROI' }
  }
  if (lastScan.result === 'WRONG_EVENT') {
    return { status: 'WRONG_EVENT', code, subMsg: 'VE KHAC SU KIEN' }
  }
  return { status: 'NOT_FOUND', code, subMsg: 'VE KO TON TAI' }
}

export function OledMirrorScreen({
  wifiConnected = false,
  wifiSsid = '',
  ip = '',
  rssi = null,
  autoConfirm = false,
  deviceStatus = 'ACTIVE',
  hasEvent = true,
  eventCode = '',
  lastScan = null,
  recentScans = [],
  oledTestFlash = null,
  isEnglish = false,
}) {
  const canvasRef = useRef(null)
  const [historyMode, setHistoryMode] = useState(false)
  const [historyIdx, setHistoryIdx] = useState(0)
  const [nowMs, setNowMs] = useState(() => Date.now())

  useEffect(() => {
    const id = setInterval(() => setNowMs(Date.now()), 1000)
    return () => clearInterval(id)
  }, [])

  const animStep = Math.floor(nowMs / 500) & 3

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    const fb = createFramebuffer()

    /* ---- Top Bar (y = 0..15): Network Status (verbatim oled_ssd1306.c) ---- */
    fb.drawWifiBars(1, 0, wifiConnected, rssi)

    if (wifiConnected) {
      const ssidTxt = wifiSsid && wifiSsid.trim() ? wifiSsid.trim() : 'WiFi OK'
      fb.drawText(15, 0, ssidTxt, 14, 1)
    } else if (wifiSsid && wifiSsid.trim()) {
      const dots = ['', '.', '..', '...'][animStep]
      fb.drawText(15, 0, `TIM:${wifiSsid.trim().slice(0, 7)}${dots}`, 14, 1)
    } else {
      fb.drawText(15, 0, 'CHUA CO WIFI', 14, 1)
    }

    fb.drawText(92, 0, autoConfirm ? '[AUTO]' : '[MANU]', 6, 1)

    if (wifiConnected) {
      fb.drawText(1, 8, ip || '0.0.0.0', 15, 1)
      const rightTag = Number.isFinite(Number(rssi)) ? `${Math.trunc(Number(rssi))}dB` : 'WiFi'
      const rx = Math.max(92, OLED_WIDTH - rightTag.length * 6)
      fb.drawText(rx, 8, rightTag, 6, 1)
    } else {
      fb.drawText(1, 8, 'DANG KET NOI LAI', 16, 1)
      fb.drawText(110, 8, 'IND', 3, 1)
    }

    fb.hline(0, 15, OLED_WIDTH)

    /* ---- Body (y = 17..63) ---- */
    const resolved = resolveTicketDisplayState(lastScan, autoConfirm, oledTestFlash, nowMs)

    if (historyMode && resolved.status === 'IDLE') {
      const total = recentScans.length
      const okCount = recentScans.filter(
        (it) => it.result === 'OK' || (it.success && it.action !== 'verify'),
      ).length
      const failCount = Math.max(0, total - okCount)
      fb.drawText(1, 17, `O:${okCount} E:${failCount} ALL`, 15, 1)
      const ptag = 'P1'
      fb.drawText(Math.max(92, OLED_WIDTH - ptag.length * 6), 17, ptag, 6, 1)
      fb.hline(0, 25, OLED_WIDTH)

      if (total === 0) {
        fb.drawText(1, 32, 'CHUA CO LUOT QUET', 21, 1)
        fb.drawText(1, 46, 'TONG:0  ALL:0', 21, 1)
      } else {
        const safeIdx = Math.min(historyIdx, total - 1)
        const it = recentScans[safeIdx]
        const mainTxt = toAscii(it.ticket_code || it.message || '--')
        fb.drawText(1, 27, `${safeIdx + 1}/${total} ${mainTxt}`, 21, 1)
        fb.drawText(1, 37, `[${toAscii(it.result || '?')}]`, 10, 1)
        const timeTxt = formatOledShortTime(it.scanned_at)
        if (timeTxt) {
          fb.drawText(Math.max(60, OLED_WIDTH - timeTxt.length * 6), 37, timeTxt, 11, 1)
        }
        const sub = toAscii(it.buyer_name || it.attendee_name || it.message || '')
        if (sub) fb.drawText(1, 47, sub, 21, 1)
        if ((it.buyer_name || it.attendee_name) && it.message) {
          fb.drawText(1, 56, toAscii(it.message), 21, 1)
        } else {
          fb.drawText(1, 56, `ALL:${total}  BOOT:TIEP/GIU`, 21, 1)
        }
      }
    } else {
      const code = resolved.code || '--'
      switch (resolved.status) {
        case 'OK':
          fb.drawTick(17, 39)
          fb.drawText(39, 20, autoConfirm ? '[AUTO] OK!' : 'CHECKIN OK!', 14, 1)
          fb.drawText(39, 34, code, 14, 1)
          fb.drawText(39, 48, resolved.subMsg || 'VE HOP LE', 14, 1)
          break
        case 'VERIFIED':
          fb.drawTick(17, 39)
          fb.drawText(39, 20, autoConfirm ? '[AUTO] HOP LE' : 'VE HOP LE!', 14, 1)
          fb.drawText(39, 34, code, 14, 1)
          fb.drawText(39, 48, resolved.subMsg || 'BAM XAC NHAN', 14, 1)
          break
        case 'USED':
          fb.drawCross(17, 39)
          fb.drawText(39, 20, 'VE DA DUNG!', 14, 1)
          fb.drawText(39, 34, code, 14, 1)
          fb.drawText(39, 48, 'DA CHECKIN ROI', 14, 1)
          break
        case 'WRONG_EVENT':
          fb.drawCross(17, 39)
          fb.drawText(39, 20, 'SAI SU KIEN!', 14, 1)
          fb.drawText(39, 34, code, 14, 1)
          fb.drawText(39, 48, 'VE KHAC SU KIEN', 14, 1)
          break
        case 'NOT_FOUND':
          fb.drawCross(17, 39)
          fb.drawText(39, 20, 'KHONG TIM THAY', 14, 1)
          fb.drawText(39, 34, code, 14, 1)
          fb.drawText(39, 48, 'VE KO TON TAI', 14, 1)
          break
        case 'NET_ERR':
          fb.drawCross(17, 39)
          fb.drawText(39, 20, 'LOI KET NOI!', 14, 1)
          fb.drawText(39, 34, code, 14, 1)
          fb.drawText(39, 48, resolved.subMsg || 'KIEM TRA MANG', 14, 1)
          break
        case 'IDLE':
        default:
          fb.drawQr(6, 27)
          if (deviceStatus === 'DISABLED') {
            fb.drawText(39, 20, 'MAY BI KHOA!', 14, 1)
            fb.drawText(39, 34, 'TRANG THAI OFF', 14, 1)
            fb.drawText(39, 48, 'LIEN HE ADMIN', 14, 1)
          } else if (!hasEvent) {
            fb.drawText(39, 20, 'CHUA CO SU KIEN', 14, 1)
            fb.drawText(39, 34, 'GAN EVENT TREN', 14, 1)
            fb.drawText(39, 48, 'TRANG ADMIN', 14, 1)
          } else {
            fb.drawText(39, 20, 'SAN SANG QUET', 14, 1)
            if (eventCode) {
              fb.drawText(39, 34, `SK:${toAscii(eventCode).slice(0, 11)}`, 14, 1)
            } else {
              fb.drawText(39, 34, 'CHEDO: IOT MAY', 14, 1)
            }
            fb.drawText(39, 48, autoConfirm ? 'AUTO: BAT (ON)' : 'AUTO: TAT (OFF)', 15, 1)
          }
          break
      }
    }

    /* Render 128x64 monochrome pure-white SSD1306 glass */
    const imgData = ctx.createImageData(OLED_WIDTH, OLED_HEIGHT)
    const pixels = imgData.data
    for (let y = 0; y < OLED_HEIGHT; y += 1) {
      for (let x = 0; x < OLED_WIDTH; x += 1) {
        const on = fb.buf[y * OLED_WIDTH + x] === 1
        const offset = (y * OLED_WIDTH + x) * 4
        if (on) {
          pixels[offset] = 248
          pixels[offset + 1] = 250
          pixels[offset + 2] = 252
          pixels[offset + 3] = 255
        } else {
          pixels[offset] = 4
          pixels[offset + 1] = 6
          pixels[offset + 2] = 12
          pixels[offset + 3] = 255
        }
      }
    }
    ctx.putImageData(imgData, 0, 0)
  }, [
    wifiConnected,
    wifiSsid,
    ip,
    rssi,
    autoConfirm,
    deviceStatus,
    hasEvent,
    eventCode,
    lastScan,
    recentScans,
    oledTestFlash,
    historyMode,
    historyIdx,
    nowMs,
    animStep,
  ])

  return (
    <div className="rounded-xl border border-white/10 bg-[#0d152b] p-3 [html.light_&]:border-slate-300 [html.light_&]:bg-slate-100">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-slate-300 [html.light_&]:text-slate-700">
          <Monitor className="size-3.5 text-slate-200 [html.light_&]:text-slate-700" />
          <span>{isEnglish ? 'Live Hardware OLED (SSD1306 128×64)' : 'Màn hình OLED thiết bị (128×64)'}</span>
        </div>

        <div className="flex items-center gap-1.5">
          {historyMode && recentScans.length > 0 && (
            <button
              type="button"
              onClick={() => setHistoryIdx((i) => (i + 1) % recentScans.length)}
              className="inline-flex h-6 items-center gap-1 rounded-md border border-white/15 bg-white/5 px-2 text-[10px] font-bold text-slate-200 hover:bg-white/10 [html.light_&]:border-slate-300 [html.light_&]:bg-white [html.light_&]:text-slate-700"
            >
              <span>{isEnglish ? 'Next' : 'Tiếp'}</span>
              <ChevronRight className="size-3" />
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              setHistoryMode((v) => !v)
              setHistoryIdx(0)
            }}
            className={`inline-flex h-6 items-center gap-1 rounded-md border px-2 text-[10px] font-bold transition-colors ${
              historyMode
                ? 'border-cyan-400/50 bg-cyan-500/15 text-cyan-300 [html.light_&]:border-sky-400 [html.light_&]:bg-sky-100 [html.light_&]:text-sky-800'
                : 'border-white/15 bg-white/5 text-slate-300 hover:bg-white/10 [html.light_&]:border-slate-300 [html.light_&]:bg-white [html.light_&]:text-slate-700'
            }`}
            title={isEnglish ? 'Toggle hardware BOOT history screen' : 'Chuyển chế độ màn hình BOOT lịch sử'}
          >
            <RotateCcw className="size-2.5" />
            <span>{historyMode ? (isEnglish ? 'Main View' : 'Màn hình chính') : 'BOOT: Lịch sử'}</span>
          </button>
        </div>
      </div>

      {/* Realistic 0.96" I2C OLED Module Housing */}
      <div className="rounded-xl border-2 border-slate-700/80 bg-[#050a14] p-2 shadow-[inset_0_0_20px_rgba(0,0,0,0.85)]">
        <div className="overflow-hidden rounded-lg border border-white/15 bg-[#04060c] shadow-[0_0_16px_rgba(255,255,255,0.06)]">
          <canvas
            ref={canvasRef}
            width={OLED_WIDTH}
            height={OLED_HEIGHT}
            style={{ imageRendering: 'pixelated' }}
            className="block aspect-[2/1] w-full"
          />
        </div>
      </div>
    </div>
  )
}

