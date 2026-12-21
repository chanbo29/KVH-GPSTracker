/* ──────────────────────────────────────────────────────────────────
   Shared report-building logic used by BOTH the desktop Reports page
   (pages/Reports.jsx) and the mobile Reports screen
   (components/MobileApp.jsx). Keeping this in one place means a fix or
   change to how a report's numbers are computed, or how a file is
   exported, only has to happen once and never drifts between the two
   UIs. Nothing in this file is platform-specific (no desktop- or
   mobile-only styling/components) — it's pure data + export logic.
   ────────────────────────────────────────────────────────────────── */
import ExcelJS   from 'exceljs'
import jsPDF      from 'jspdf'
import autoTable  from 'jspdf-autotable'
import { api } from '../api/client.js'

/* ── Date range helpers ───────────────────────────────────────── */
export const fmtDate = d => d.toISOString().slice(0, 10)

export function dateRangeList(from, to) {
  if (!from || !to) return []
  const days = []
  for (let d = new Date(from); d <= new Date(to); d.setDate(d.getDate() + 1)) days.push(fmtDate(new Date(d)))
  return days
}

/* ── Distance between two GPS points (km), haversine ─────────── */
export function haversineKm(lat1, lng1, lat2, lng2) {
  const R = 6371
  const dLat = (lat2 - lat1) * Math.PI / 180
  const dLng = (lng2 - lng1) * Math.PI / 180
  const a = Math.sin(dLat/2)**2 + Math.cos(lat1*Math.PI/180)*Math.cos(lat2*Math.PI/180)*Math.sin(dLng/2)**2
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a))
}

const MOVING_SPEED_THRESHOLD = 3   // km/h — below this counts as "stopped" (filters GPS jitter)
const STOP_GAP_POINTS        = 2   // consecutive stopped readings before a trip is considered ended

/* ── Turn a sorted list of raw GPS log points into discrete trips ── */
export function computeTrips(logs) {
  const trips = []
  let current = null
  let stopStreak = 0

  for (let i = 0; i < logs.length; i++) {
    const p = logs[i]
    const lat = parseFloat(p.latitude), lng = parseFloat(p.longitude), speed = parseFloat(p.speed) || 0
    const t = new Date(p.timestamp)

    if (speed > MOVING_SPEED_THRESHOLD) {
      stopStreak = 0
      if (!current) current = { start: t, end: t, distanceKm: 0, points: [p] }
      else {
        const last = current.points[current.points.length - 1]
        current.distanceKm += haversineKm(parseFloat(last.latitude), parseFloat(last.longitude), lat, lng)
        current.end = t
        current.points.push(p)
      }
    } else if (current) {
      stopStreak++
      if (stopStreak >= STOP_GAP_POINTS) { trips.push(current); current = null; stopStreak = 0 }
    }
  }
  if (current) trips.push(current)
  return trips
}

// The KVH logo (frontend/public/kvh-logo.png) is fetched once and reused
// for every Excel/PDF export's branded header — cached so repeat exports
// in the same session don't re-fetch it.
let _logoPromise = null
function loadLogo() {
  if (!_logoPromise) _logoPromise = fetch('/kvh-logo.png').then(r => (r.ok ? r.arrayBuffer() : null)).catch(() => null)
  return _logoPromise
}
function bufToBase64(buf) {
  let binary = ''
  const bytes = new Uint8Array(buf)
  for (let i = 0; i < bytes.byteLength; i++) binary += String.fromCharCode(bytes[i])
  return btoa(binary)
}

export async function downloadXLSX(filename, rows, headers, sheetName = 'Report', title = '') {
  const wb = new ExcelJS.Workbook()
  const ws = wb.addWorksheet(sheetName)
  const logoBuf = await loadLogo()

  let headerRowIdx = 1
  if (logoBuf) {
    const imgId = wb.addImage({ buffer: logoBuf, extension: 'png' })
    ws.addImage(imgId, { tl: { col: 0.15, row: 0.15 }, ext: { width: 128, height: 32 } })
    ws.mergeCells(1, 3, 1, Math.max(headers.length, 3))
    const titleCell = ws.getCell(1, 3)
    titleCell.value = title || sheetName
    titleCell.font = { bold: true, size: 14, color: { argb: 'FF1D4ED8' } }
    titleCell.alignment = { vertical: 'middle' }
    ws.getRow(1).height = 34
    headerRowIdx = 3 // row 2 left blank as a spacer under the logo
  }

  headers.forEach((h, i) => { ws.getCell(headerRowIdx, i + 1).value = h })
  // Write every value as text so date-like strings (e.g. '2026-12-06')
  // are never auto-parsed/reformatted by Excel.
  rows.forEach((row, ri) => {
    row.forEach((v, ci) => { ws.getCell(headerRowIdx + 1 + ri, ci + 1).value = v == null ? '' : String(v) })
  })
  headers.forEach((h, i) => {
    ws.getColumn(i + 1).width = Math.max(h.length, ...rows.map(r => String(r[i] ?? '').length)) + 4
  })
  ws.views = [{ state: 'frozen', ySplit: headerRowIdx }]

  const thinBorder = {
    top:    { style: 'thin', color: { argb: 'FFD0D7E2' } },
    left:   { style: 'thin', color: { argb: 'FFD0D7E2' } },
    bottom: { style: 'thin', color: { argb: 'FFD0D7E2' } },
    right:  { style: 'thin', color: { argb: 'FFD0D7E2' } },
  }

  const headerRow = ws.getRow(headerRowIdx)
  headerRow.eachCell({ includeEmpty: false }, cell => {
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' } }
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1D4ED8' } }
    cell.alignment = { vertical: 'middle', horizontal: 'center' }
    cell.border = thinBorder
  })
  headerRow.height = 20

  for (let rowNumber = headerRowIdx + 1; rowNumber <= headerRowIdx + rows.length; rowNumber++) {
    const row = ws.getRow(rowNumber)
    row.eachCell({ includeEmpty: true }, cell => {
      cell.border = thinBorder
      cell.alignment = { vertical: 'middle' }
    })
    if ((rowNumber - headerRowIdx) % 2 === 0) {
      row.eachCell({ includeEmpty: true }, cell => {
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF3F6FB' } }
      })
    }
  }

  ws.autoFilter = { from: { row: headerRowIdx, column: 1 }, to: { row: headerRowIdx, column: headers.length } }

  const buf = await wb.xlsx.writeBuffer()
  const blob = new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url; a.download = filename
  document.body.appendChild(a); a.click(); a.remove()
  URL.revokeObjectURL(url)
}

// Branded PDF export — KVH logo + title/subtitle header, then a styled table.
export async function downloadPDF(filename, title, headers, rows, subtitle = '') {
  const landscape = headers.length > 6
  const doc = new jsPDF({ orientation: landscape ? 'landscape' : 'portrait', unit: 'pt' })
  const logoBuf = await loadLogo()
  let textX = 40

  if (logoBuf) {
    const dataUrl = 'data:image/png;base64,' + bufToBase64(logoBuf)
    doc.addImage(dataUrl, 'PNG', 40, 22, 112, 28) // kvh-logo.png is ~4:1
    textX = 166
  }

  doc.setFontSize(16)
  doc.setTextColor(29, 78, 216)
  doc.text(title, textX, 40)
  if (subtitle) {
    doc.setFontSize(9.5)
    doc.setTextColor(100, 116, 139)
    doc.text(subtitle, textX, 56)
  }

  autoTable(doc, {
    startY: 72,
    head: [headers],
    body: rows,
    styles: { fontSize: 9, cellPadding: 5, textColor: [15, 23, 42] },
    headStyles: { fillColor: [29, 78, 216], textColor: 255, fontStyle: 'bold' },
    alternateRowStyles: { fillColor: [243, 246, 251] },
    margin: { left: 40, right: 40 },
  })

  doc.save(filename)
}

export function downloadHTML(filename, title, headers, rows) {
  const esc = s => String(s ?? '').replace(/[&<>]/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;' }[c]))
  const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${esc(title)}</title>
<style>
  body{font-family:Arial,Helvetica,sans-serif;color:#0F172A;padding:24px;background:#fff}
  h1{font-size:18px;margin:0 0 14px}
  table{border-collapse:collapse;width:100%}
  th,td{border:1px solid #D0D7E2;padding:8px 10px;font-size:12.5px;text-align:left}
  th{background:#1D4ED8;color:#fff}
  tr:nth-child(even) td{background:#F3F6FB}
</style></head><body>
<h1>${esc(title)}</h1>
<table><thead><tr>${headers.map(h => `<th>${esc(h)}</th>`).join('')}</tr></thead>
<tbody>${rows.map(r => `<tr>${r.map(v => `<td>${esc(v)}</td>`).join('')}</tr>`).join('')}</tbody>
</table></body></html>`
  const blob = new Blob([html], { type: 'text/html' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url; a.download = filename
  document.body.appendChild(a); a.click(); a.remove()
  URL.revokeObjectURL(url)
}

/* ── Report definitions are saved on the backend (SavedReport model) so
   they're shared across everyone using the fleet, not just whoever
   created them on their own browser/device. We only ever store the
   *definition* (title/type/format/devices/period/schedule) — actual
   report content is always (re)computed on demand from live GPS logs
   when a user views or downloads a row, so this never grows large or
   goes stale. The API uses snake_case field names; these two helpers
   convert to/from the camelCase shape both UIs use. ──────────────── */
export function fromApiReport(r) {
  return {
    id: r.id,
    title: r.title,
    type: r.type,
    typeLabel: r.type_label,
    format: r.format,
    devices: r.devices || [],
    deviceCount: r.device_count,
    from: r.date_from,
    to: r.date_to,
    speedLimit: r.speed_limit,
    stops: r.stops,
    metas: r.metas,
    skipBlank: r.skip_blank,
    columns: r.columns || [],
    schedule: r.schedule,
    createdAt: r.created_at,
  }
}
export function toApiReport(r) {
  return {
    title: r.title,
    type: r.type,
    type_label: r.typeLabel,
    format: r.format,
    devices: r.devices,
    device_count: r.deviceCount,
    date_from: r.from,
    date_to: r.to,
    speed_limit: r.speedLimit,
    stops: r.stops,
    metas: r.metas,
    skip_blank: r.skipBlank,
    columns: r.columns,
    schedule: r.schedule,
  }
}

export const TYPE_LABEL   = { general: 'General information', route: 'Route / Trips' }
export const FORMAT_LABEL = { html: 'HTML', xlsx: 'Excel', pdf: 'PDF' }

export function slugifyType(label) {
  const base = label.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'type'
  return `custom:${base}-${Date.now().toString(36)}`
}

// Every column a report can export — picked when creating a custom report
// Type (its chosen set becomes that type's default export columns).
export const COLUMN_DEFS = [
  { key: 'no',           label: 'No.' },
  { key: 'vehicle',      label: 'Device' },
  { key: 'plate',        label: 'Plate' },
  { key: 'trips',        label: 'Trips' },
  { key: 'distance',     label: 'Route length (km)' },
  { key: 'duration',     label: 'Move duration' },
  { key: 'stopDuration', label: 'Stop duration' },
  { key: 'maxSpeed',     label: 'Top speed (km/h)' },
  { key: 'avgSpeed',     label: 'Average speed (km/h)' },
  { key: 'overLimit',    label: 'Overspeed count' }, // only offered when a speed limit is set
  { key: 'engineHours',  label: 'Engine hours (est.)' },
  { key: 'engineWork',   label: 'Engine work (est.)' },
  { key: 'engineIdle',   label: 'Engine idle (est.)' },
]
export const DEFAULT_COLUMNS = COLUMN_DEFS.map(c => c.key).filter(k => k !== 'overLimit')

/* ── Fetch + compute the rows for one report definition ──────────── */
export async function buildReportRows(report, vehicles) {
  const devices = vehicles.filter(v => report.devices.includes(v.vehicle_id))
  const dates = dateRangeList(report.from, report.to)

  const perVehicle = await Promise.all(devices.map(async v => {
    const dayLogs = await Promise.all(dates.map(d => api.vehicles.history(v.imei, d).catch(() => [])))
    const logs = dayLogs.flat().sort((a,b) => new Date(a.timestamp) - new Date(b.timestamp))
    const trips = computeTrips(logs)
    const distanceKm = trips.reduce((a,t) => a + t.distanceKm, 0)
    const durationMs = trips.reduce((a,t) => a + (t.end - t.start), 0) // "move duration"
    const speeds = logs.map(l => parseFloat(l.speed) || 0)
    const maxSpeed = speeds.length ? Math.max(...speeds) : 0
    const avgSpeed = durationMs > 0 ? distanceKm / (durationMs / 3600000) : 0
    const overLimit = report.speedLimit > 0 ? speeds.filter(s => s > report.speedLimit).length : null
    const routeStartTs = logs.length ? new Date(logs[0].timestamp) : null
    const routeEndTs   = logs.length ? new Date(logs[logs.length - 1].timestamp) : null
    // GPS logs carry no ignition/engine signal, so "stop/idle" time is
    // approximated from the gaps between trips — but only short gaps
    // (under MAX_IDLE_GAP_MS) count as the vehicle sitting with the engine
    // idling. A gap longer than that (parked overnight, parked for days
    // between trips) is treated as the engine being off, not idling, or
    // this would otherwise add up to hundreds of hours over a multi-day
    // report purely from calendar time the vehicle was simply parked.
    const MAX_IDLE_GAP_MS = 2 * 3600000 // 2 hours
    let stopDurationMs = 0
    for (let i = 1; i < trips.length; i++) {
      const gap = trips[i].start - trips[i - 1].end
      if (gap > 0 && gap <= MAX_IDLE_GAP_MS) stopDurationMs += gap
    }
    const spanMs = durationMs + stopDurationMs
    return { vehicle: v, trips, distanceKm, durationMs, maxSpeed, avgSpeed, overLimit, routeStartTs, routeEndTs, spanMs, stopDurationMs }
  }))

  const kept = report.skipBlank ? perVehicle.filter(r => r.trips.length > 0 || r.distanceKm > 0) : perVehicle

  const fmtDur = ms => {
    const h = Math.floor(ms / 3600000), m = Math.round((ms % 3600000) / 60000)
    return `${h}h ${String(m).padStart(2,'0')}m`
  }

  // Build every possible column, then project onto only the ones this
  // report was saved to export (older saved reports have no `columns`
  // field at all, so they fall back to exporting everything available).
  const cellFor = (r, key, i) => {
    switch (key) {
      case 'no':           return i + 1
      case 'vehicle':      return r.vehicle.name
      case 'plate':        return r.vehicle.plate || '—'
      case 'trips':        return r.trips.length
      case 'distance':     return r.distanceKm.toFixed(1)
      case 'duration':     return fmtDur(r.durationMs)
      case 'stopDuration': return fmtDur(r.stopDurationMs)
      case 'avgSpeed':     return r.avgSpeed.toFixed(1)
      case 'maxSpeed':     return r.maxSpeed.toFixed(1)
      case 'overLimit':    return r.overLimit
      case 'engineHours':  return fmtDur(r.spanMs)
      case 'engineWork':   return fmtDur(r.durationMs)
      case 'engineIdle':   return fmtDur(r.stopDurationMs)
      default:             return ''
    }
  }
  const colLabel = Object.fromEntries(COLUMN_DEFS.map(c => [c.key, c.label]))
  colLabel.overLimit = `Overspeed count (> ${report.speedLimit} km/h)`

  let activeColumns = (report.columns && report.columns.length ? report.columns : COLUMN_DEFS.map(c => c.key))
    .filter(k => k !== 'overLimit' || report.speedLimit > 0)
  if (!activeColumns.length) activeColumns = ['vehicle']

  const headers = activeColumns.map(k => colLabel[k])
  const rows = kept.map((r, i) => activeColumns.map(k => cellFor(r, k, i)))

  return { headers, rows, perVehicle: kept }
}
