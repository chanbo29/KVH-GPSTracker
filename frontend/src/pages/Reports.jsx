import { useState, useEffect, useMemo, useRef } from 'react'
import { createPortal } from 'react-dom'
import ExcelJS     from 'exceljs'
import jsPDF        from 'jspdf'
import autoTable    from 'jspdf-autotable'
import { useApi }  from '../hooks/useApi.js'
import { api }     from '../api/client.js'
import { C } from '../constants/colors.js'
import { loadGoogleMaps } from '../lib/googleMapsLoader.js'
import Btn         from '../components/ui/Btn.jsx'
import { Spinner }  from '../components/Loading.jsx'
import { restrictedGroups } from '../lib/currentUser.js'
import {
  Download, Car, ChevronLeft, ChevronRight, ChevronDown, RefreshCw,
  Search, X, Calendar, Locate, Plus, Settings, Trash2, Eye, Mail,
  FileText, Table as TableIcon, Play, Clock,
} from 'lucide-react'

const BORDER = '1px solid #E2E8F0'

/* ── Date range helpers ───────────────────────────────────────── */
const fmtDate = d => d.toISOString().slice(0, 10)

function dateRangeList(from, to) {
  if (!from || !to) return []
  const days = []
  for (let d = new Date(from); d <= new Date(to); d.setDate(d.getDate() + 1)) days.push(fmtDate(new Date(d)))
  return days
}

/* ── Distance between two GPS points (km), haversine ─────────── */
function haversineKm(lat1, lng1, lat2, lng2) {
  const R = 6371
  const dLat = (lat2 - lat1) * Math.PI / 180
  const dLng = (lng2 - lng1) * Math.PI / 180
  const a = Math.sin(dLat/2)**2 + Math.cos(lat1*Math.PI/180)*Math.cos(lat2*Math.PI/180)*Math.sin(dLng/2)**2
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a))
}

const MOVING_SPEED_THRESHOLD = 3   // km/h — below this counts as "stopped" (filters GPS jitter)
const STOP_GAP_POINTS        = 2   // consecutive stopped readings before a trip is considered ended

/* ── Turn a sorted list of raw GPS log points into discrete trips ── */
function computeTrips(logs) {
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

async function downloadXLSX(filename, rows, headers, sheetName = 'Report', title = '') {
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
async function downloadPDF(filename, title, headers, rows, subtitle = '') {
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

function downloadHTML(filename, title, headers, rows) {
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

// Stable color per vehicle (cycles if more vehicles than colors)
const MAP_PALETTE = ['#2563EB','#059669','#DC2626','#D97706','#7C3AED','#0EA5E9','#DB2777','#65A30D','#EA580C','#0891B2']
const vehicleColor = idx => MAP_PALETTE[idx % MAP_PALETTE.length]

// Same rotated navigation-arrow marker as Live Tracking's own vehicle pin,
// just recolored per vehicle instead of per live status — this is the
// "end of route" marker, so the page reads like a snapshot of Live
// Tracking's look rather than a generic reporting chart.
function routeArrowIcon(color, heading = 0) {
  const size = 22
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 24 24">
    <g transform="rotate(${heading} 12 12)">
      <path d="M12 2L4.5 20.29L5.21 21L12 18L18.79 21L19.5 20.29Z"
        fill="${color}" stroke="white" stroke-width="1.6" stroke-linejoin="round"/>
    </g>
  </svg>`
  return {
    url: 'data:image/svg+xml;charset=UTF-8,' + encodeURIComponent(svg),
    scaledSize: new window.google.maps.Size(size, size),
    anchor: new window.google.maps.Point(size / 2, size / 2),
  }
}

const MONTH_SHORT     = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec']
const MONTH_FULL      = ['January','February','March','April','May','June','July','August','September','October','November','December']
const WEEKDAY_LABELS  = ['Su','Mo','Tu','We','Th','Fr','Sa']
const WEEKDAY_NAMES   = ['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday']
const isoOf  = (y, m, d) => y + '-' + String(m + 1).padStart(2, '0') + '-' + String(d).padStart(2, '0')
const daysBetween = (a, b) => Math.round((new Date(b) - new Date(a)) / 86400000) + 1

/* ── Report definitions are saved on the backend (SavedReport model) so
   they're shared across everyone using the fleet, not just whoever
   created them on their own browser. We only ever store the
   *definition* (title/type/format/devices/period/schedule) — actual
   report content is always (re)computed on demand from live GPS logs
   when a user views or downloads a row, so this never grows large or
   goes stale. The API uses snake_case field names; these two helpers
   convert to/from the camelCase shape the rest of this file uses. ──── */
function fromApiReport(r) {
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
function toApiReport(r) {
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

const TYPE_LABEL   = { general: 'General information', route: 'Route / Trips' }
const FORMAT_LABEL = { html: 'HTML', xlsx: 'Excel', pdf: 'PDF' }
const FORMAT_BADGE = {
  xlsx: { fg: C.green, bg: C.greenL },
  pdf:  { fg: C.red,   bg: C.redL   },
  html: { fg: C.blue,  bg: C.blueL  },
}
function slugifyType(label) {
  const base = label.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'type'
  return `custom:${base}-${Date.now().toString(36)}`
}

// Every column a report can export — picked when creating a custom report
// Type (its chosen set becomes that type's default export columns).
const COLUMN_DEFS = [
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
const DEFAULT_COLUMNS = COLUMN_DEFS.map(c => c.key).filter(k => k !== 'overLimit')

// Trip.com-style range calendar: two months shown side by side, pick a
// start then an end date, with the nights between them washed in a
// continuous light band (not just two isolated dots) and a running
// "N days" count plus quick presets at the bottom.
function RangeDatePicker({ from, to, onChange, imeis = [] }) {
  const [open,    setOpen]    = useState(false)
  const [viewY,   setViewY]   = useState(() => parseInt((from || fmtDate(new Date())).slice(0, 4), 10))
  const [viewM,   setViewM]   = useState(() => parseInt((from || fmtDate(new Date())).slice(5, 7), 10) - 1)
  const [pendingFrom, setPendingFrom] = useState(from)
  const [pendingTo,   setPendingTo]   = useState(to)
  const [hover,   setHover]   = useState(null)
  const [pos,     setPos]     = useState({ top:0, left:0 })
  const [availableDays, setAvailableDays] = useState(new Set())
  const [hoverPill, setHoverPill] = useState(null)
  const [hoverNav,  setHoverNav]  = useState(null)
  const [hoverClose, setHoverClose] = useState(false)
  const [editing, setEditing] = useState(null) // 'start' | 'end' | null — which box is being picked
  const [yearPickerOpen, setYearPickerOpen] = useState(false)
  const [yearPageStart, setYearPageStart] = useState(() => parseInt((from || fmtDate(new Date())).slice(0, 4), 10) - 5)
  const btnRef  = useRef(null)
  const popRef  = useRef(null)

  const openPicker = () => {
    const r = btnRef.current.getBoundingClientRect()
    // Keep the 640px-wide, ~420px-tall popover fully on screen even when
    // the trigger sits near the right edge or bottom of a small window.
    const left = Math.min(r.left, window.innerWidth - 656)
    const top  = Math.min(r.bottom + 8, window.innerHeight - 440)
    setPos({ top: Math.max(8, top), left: Math.max(8, left) })
    setOpen(true)
  }

  useEffect(() => {
    const onClickOutside = e => {
      if (btnRef.current?.contains(e.target)) return
      if (popRef.current && !popRef.current.contains(e.target)) setOpen(false)
    }
    document.addEventListener('mousedown', onClickOutside)
    return () => document.removeEventListener('mousedown', onClickOutside)
  }, [])

  useEffect(() => {
    if (!open) return
    setPendingFrom(from); setPendingTo(to); setEditing(null); setYearPickerOpen(false)
    const base = to || from || fmtDate(new Date())
    const m = parseInt(base.slice(5, 7), 10) - 1
    const y = parseInt(base.slice(0, 4), 10)
    setViewY(y); setViewM(m)
  }, [open]) // eslint-disable-line

  useEffect(() => {
    if (!open || imeis.length === 0) { setAvailableDays(new Set()); return }
    let cancelled = false
    let nm = viewM + 1, ny = viewY
    if (nm > 11) { nm = 0; ny += 1 }
    const months = [
      `${viewY}-${String(viewM + 1).padStart(2, '0')}`,
      `${ny}-${String(nm + 1).padStart(2, '0')}`,
    ]
    Promise.all(
      imeis.flatMap(imei => months.map(monthStr => api.vehicles.historyDates(imei, monthStr).catch(() => [])))
    ).then(results => {
      if (cancelled) return
      setAvailableDays(new Set(results.flat()))
    })
    return () => { cancelled = true }
  }, [open, viewY, viewM, imeis.join(',')]) // eslint-disable-line

  const shiftMonths = delta => {
    let m = viewM + delta, y = viewY
    while (m < 0)  { m += 12; y -= 1 }
    while (m > 11) { m -= 12; y += 1 }
    setViewM(m); setViewY(y); setYearPickerOpen(false)
  }

  const pick = iso => {
    if (editing === 'start') {
      setPendingFrom(iso)
      if (pendingTo && iso > pendingTo) setPendingTo(null)
      setEditing('end')
      return
    }
    if (editing === 'end') {
      if (pendingFrom && iso < pendingFrom) { setPendingFrom(iso); setPendingTo(null) }
      else { setPendingTo(iso); setEditing(null) }
      return
    }
    if (!pendingFrom || (pendingFrom && pendingTo)) { setPendingFrom(iso); setPendingTo(null); setEditing('end'); return }
    const f = iso < pendingFrom ? iso : pendingFrom
    const t = iso < pendingFrom ? pendingFrom : iso
    setPendingFrom(f); setPendingTo(t)
  }

  const applyDates = (f, t) => { setPendingFrom(f); setPendingTo(t); onChange(f, t); setOpen(false) }
  const preset = (f, t) => applyDates(f, t)
  const handleApply = () => { if (pendingFrom && pendingTo) { onChange(pendingFrom, pendingTo); setOpen(false); setEditing(null) } }
  const handleCancel = () => { setPendingFrom(from); setPendingTo(to); setOpen(false); setEditing(null) }

  const todayIso = fmtDate(new Date())
  const rangeEnd = pendingTo || hover

  const renderMonth = (y, m, withYearPicker) => {
    const startWeekday = new Date(y, m, 1).getDay()
    const daysInMonth  = new Date(y, m + 1, 0).getDate()
    const cells = Array(startWeekday).fill(null).concat(Array.from({ length: daysInMonth }, (_, i) => i + 1))
    return (
      <div style={{ flex:1 }}>
        <div style={{ textAlign:'center', fontSize:14, fontWeight:700, color:C.navy, marginBottom:14, display:'flex', alignItems:'center', justifyContent:'center', gap:6, position:'relative' }}>
          <span>{MONTH_FULL[m]}</span>
          {withYearPicker ? (
            <button type="button"
              onClick={() => { setYearPageStart(y - 5); setYearPickerOpen(o => !o) }}
              style={{ border:'none', background: yearPickerOpen ? C.bg : 'transparent', color:C.navy, fontWeight:700, fontSize:14, cursor:'pointer', padding:'2px 7px', borderRadius:7 }}>
              {y}
            </button>
          ) : <span>{y}</span>}

          {withYearPicker && yearPickerOpen && (
            <div style={{ position:'absolute', top:'100%', left:'50%', transform:'translateX(-50%)', marginTop:6, background:'white', border:BORDER, borderRadius:10, boxShadow:'0 12px 32px rgba(15,23,42,.18)', padding:10, zIndex:20, width:200 }}>
              <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between', marginBottom:8 }}>
                <button type="button" onClick={() => setYearPageStart(p => p - 12)} style={{ border:'none', background:'none', cursor:'pointer', color:C.muted, display:'flex', padding:4, borderRadius:6 }}><ChevronLeft size={14}/></button>
                <div style={{ fontSize:11, fontWeight:600, color:C.faint }}>{yearPageStart}–{yearPageStart + 11}</div>
                <button type="button" onClick={() => setYearPageStart(p => p + 12)} style={{ border:'none', background:'none', cursor:'pointer', color:C.muted, display:'flex', padding:4, borderRadius:6 }}><ChevronRight size={14}/></button>
              </div>
              <div style={{ display:'grid', gridTemplateColumns:'repeat(3,1fr)', gap:6 }}>
                {Array.from({ length: 12 }, (_, i) => yearPageStart + i).map(yr => (
                  <button key={yr} type="button" onClick={() => { setViewY(yr); setYearPickerOpen(false) }}
                    style={{
                      padding:'7px 0', borderRadius:7, fontSize:12, fontWeight:600, cursor:'pointer',
                      border: yr === y ? 'none' : BORDER,
                      background: yr === y ? C.navy : 'white',
                      color: yr === y ? 'white' : C.navy,
                    }}>
                    {yr}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
        <div style={{ display:'grid', gridTemplateColumns:'repeat(7,1fr)', marginBottom:6 }}>
          {WEEKDAY_LABELS.map(w => <div key={w} style={{ textAlign:'center', fontSize:11, fontWeight:600, color:C.faint }}>{w}</div>)}
        </div>
        <div style={{ display:'grid', gridTemplateColumns:'repeat(7,1fr)' }}>
          {cells.map((d, i) => {
            if (d == null) return <div key={i} style={{ height:38 }}/>
            const iso      = isoOf(y, m, d)
            const isFuture = iso > todayIso
            const isStart  = iso === pendingFrom
            const isEnd    = iso === pendingTo
            const inRange  = pendingFrom && rangeEnd && iso > (pendingFrom < rangeEnd ? pendingFrom : rangeEnd) && iso < (pendingFrom < rangeEnd ? rangeEnd : pendingFrom)
            const isSelected = isStart || isEnd
            const isHovered = hover === iso && !isFuture && !isSelected
            const hasData  = availableDays.has(iso)
            return (
              <div key={i} style={{ position:'relative', height:38 }}
                onMouseEnter={() => !isFuture && setHover(iso)}>
                {(inRange || ((isStart || isEnd) && pendingFrom && rangeEnd)) && (
                  <div style={{ position:'absolute', top:0, bottom:0, left: isStart ? '50%' : 0, right: isEnd ? '50%' : 0, background:C.bg }}/>
                )}
                <button disabled={isFuture} onClick={() => pick(iso)} title={hasData ? 'Data recorded' : undefined}
                  style={{
                    position:'relative', zIndex:1, width:'100%', height:'100%', display:'flex', alignItems:'center', justifyContent:'center',
                    border:'none', cursor: isFuture ? 'default' : 'pointer', background:'transparent',
                  }}>
                  <span style={{
                    display:'flex', flexDirection:'column', alignItems:'center', justifyContent:'center', gap:2, width:32, height:32, borderRadius:'50%',
                    background: isSelected ? C.navy : (isHovered ? C.bg : 'transparent'),
                    color: isFuture ? C.faint : isSelected ? 'white' : C.navy,
                    fontWeight: isSelected ? 700 : 400, fontSize:13,
                  }}>
                    {d}
                    <span style={{ width:4, height:4, borderRadius:'50%', marginTop:-2, background: hasData ? (isSelected ? 'white' : C.faint) : 'transparent' }}/>
                  </span>
                </button>
              </div>
            )
          })}
        </div>
      </div>
    )
  }

  let nextM = viewM + 1, nextY = viewY
  if (nextM > 11) { nextM = 0; nextY += 1 }

  return (
    <div style={{ position:'relative' }}>
      <button ref={btnRef} onClick={() => open ? setOpen(false) : openPicker()} type="button"
        style={{ display:'flex', alignItems:'center', gap:8, width:'100%', padding:'9px 11px', border: open ? `1.5px solid ${C.accent}` : BORDER, borderRadius:8, background:'white', cursor:'pointer', fontSize:12.5, color:C.navy, fontWeight:600, transition:'border-color .12s' }}>
        <Calendar size={13} color={open ? C.accent : C.muted}/>
        <span style={{ flex:1, textAlign:'left' }}>{from || '—'} <span style={{ color:C.faint, fontWeight:400 }}>→</span> {to || '—'}</span>
        {(from || to) && (
          <span onClick={e => { e.stopPropagation(); onChange('', '') }} style={{ color:C.faint, display:'flex' }}><X size={13}/></span>
        )}
      </button>

      {open && createPortal(
        <div ref={popRef} onMouseLeave={() => setHover(null)}
          style={{ position:'fixed', top:pos.top, left:pos.left, background:'white', borderRadius:14, boxShadow:'0 16px 48px rgba(15,23,42,.2)', zIndex:10050, width:640, maxHeight:'calc(100vh - 32px)', overflowY:'auto' }}>

          <div style={{ display:'flex', alignItems:'flex-start', gap:0, padding:'20px 24px 8px' }}>
            <button type="button" onClick={() => shiftMonths(-1)} style={{ width:28, height:28, marginTop:2, border:'none', background:'none', cursor:'pointer', display:'flex', alignItems:'center', justifyContent:'center', color:C.muted, borderRadius:8, flexShrink:0 }}>
              <ChevronLeft size={18}/>
            </button>
            <div style={{ display:'flex', gap:24, flex:1 }}>
              {renderMonth(viewY, viewM, true)}
              {renderMonth(nextY, nextM, false)}
            </div>
            <button type="button" onClick={() => shiftMonths(1)} style={{ width:28, height:28, marginTop:2, border:'none', background:'none', cursor:'pointer', display:'flex', alignItems:'center', justifyContent:'center', color:C.muted, borderRadius:8, flexShrink:0 }}>
              <ChevronRight size={18}/>
            </button>
          </div>

          <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between', gap:12, padding:'16px 24px', borderTop:BORDER }}>
            <div style={{ display:'flex', alignItems:'center', gap:10 }}>
              <button type="button" onClick={() => setEditing('start')}
                style={{ padding:'8px 14px', borderRadius:9, cursor:'pointer',
                  border: editing === 'start' ? `1.5px solid ${C.accent}` : BORDER,
                  background: editing === 'start' ? C.accentL : C.bg,
                  fontSize:12.5, fontWeight:600, color: pendingFrom ? C.navy : C.faint, minWidth:104, textAlign:'center' }}>
                {pendingFrom || 'Start date'}
              </button>
              <span style={{ color:C.faint }}>–</span>
              <button type="button" onClick={() => setEditing('end')}
                style={{ padding:'8px 14px', borderRadius:9, cursor:'pointer',
                  border: editing === 'end' ? `1.5px solid ${C.accent}` : BORDER,
                  background: editing === 'end' ? C.accentL : C.bg,
                  fontSize:12.5, fontWeight:600, color: pendingTo ? C.navy : C.faint, minWidth:104, textAlign:'center' }}>
                {pendingTo || 'End date'}
              </button>
            </div>
            <div style={{ display:'flex', gap:10 }}>
              <button type="button" onClick={handleCancel} style={{ padding:'9px 18px', borderRadius:9, border:BORDER, background:'white', color:C.navy, fontWeight:700, fontSize:12.5, cursor:'pointer' }}>Cancel</button>
              <button type="button" onClick={handleApply} disabled={!(pendingFrom && pendingTo)}
                style={{ padding:'9px 18px', borderRadius:9, border:'none', background: (pendingFrom && pendingTo) ? C.navy : C.border, color:'white', fontWeight:700, fontSize:12.5, cursor: (pendingFrom && pendingTo) ? 'pointer' : 'default' }}>
                Apply
              </button>
            </div>
          </div>
        </div>,
        document.body
      )}
    </div>
  )
}

const DEVICES_PER_PAGE = 10

/* ── Device picker — a bigger "Devices" panel (search, grouped cards,
   a 2-column checklist with pagination, Select-all + Close footer) ── */
function DevicePicker({ vehicles, value, onChange }) {
  const [open, setOpen]       = useState(false)
  const [search, setSearch]   = useState('')
  const [searchFocus, setSearchFocus] = useState(false)
  const [pos, setPos]         = useState({ top:0, left:0, width:0 })
  const [collapsed, setCollapsed] = useState(() => new Set())
  const [page, setPage]       = useState({}) // group name -> page number
  const btnRef = useRef(null)
  const popRef = useRef(null)

  useEffect(() => {
    const onClickOutside = e => {
      if (btnRef.current?.contains(e.target)) return
      if (popRef.current && !popRef.current.contains(e.target)) setOpen(false)
    }
    document.addEventListener('mousedown', onClickOutside)
    return () => document.removeEventListener('mousedown', onClickOutside)
  }, [])

  const openPicker = () => {
    const r = btnRef.current.getBoundingClientRect()
    const w = Math.min(620, window.innerWidth - 16)
    const left = Math.min(r.left, window.innerWidth - w - 8)
    const top  = Math.min(r.bottom + 6, window.innerHeight - 520)
    setPos({ top: Math.max(8, top), left: Math.max(8, left), width: w })
    setOpen(true)
  }

  const toggleCollapsed = g => setCollapsed(prev => {
    const next = new Set(prev)
    next.has(g) ? next.delete(g) : next.add(g)
    return next
  })

  const filtered = vehicles.filter(v => !search || v.name?.toLowerCase().includes(search.toLowerCase()) || v.plate?.toLowerCase().includes(search.toLowerCase()))
  const toggle = id => onChange(value.includes(id) ? value.filter(x => x !== id) : [...value, id])

  const groupNames = [...new Set(filtered.map(v => v.group || 'Ungrouped'))]
    .sort((a,b) => a==='Ungrouped' ? 1 : b==='Ungrouped' ? -1 : a.localeCompare(b))

  const groupState = members => {
    const n = members.filter(v => value.includes(v.vehicle_id)).length
    return { allSelected: n === members.length && members.length > 0, someSelected: n > 0 && n < members.length }
  }
  const toggleGroup = members => {
    const { allSelected } = groupState(members)
    const ids = members.map(v => v.vehicle_id)
    onChange(allSelected ? value.filter(id => !ids.includes(id)) : [...new Set([...value, ...ids])])
  }

  const allState = groupState(vehicles)

  const label = value.length === 0 ? 'Select devices…'
    : value.length === vehicles.length ? `All devices (${vehicles.length})`
    : `${value.length} device${value.length === 1 ? '' : 's'} selected`

  return (
    <div style={{ position:'relative' }}>
      <button ref={btnRef} type="button" onClick={() => open ? setOpen(false) : openPicker()}
        style={{ display:'flex', alignItems:'center', gap:8, width:'100%', padding:'9px 11px', border:BORDER, borderRadius:8, background:'white', cursor:'pointer', fontSize:12.5, color: value.length ? C.navy : C.faint, fontWeight:600 }}>
        <span style={{ flex:1, textAlign:'left' }}>{label}</span>
        <ChevronDown size={14} color={C.faint}/>
      </button>

      {open && createPortal(
        <div ref={popRef}
          style={{ position:'fixed', top:pos.top, left:pos.left, width:pos.width, background:'white', borderRadius:16, boxShadow:'0 20px 56px rgba(15,23,42,.25)', zIndex:10050, padding:18, maxHeight:500, display:'flex', flexDirection:'column' }}>
          <div style={{ fontSize:14, fontWeight:800, color:C.navy, marginBottom:12, flexShrink:0 }}>Devices</div>

          <div style={{ display:'flex', alignItems:'center', gap:9, border: searchFocus ? `1.5px solid ${C.accent}` : BORDER, borderRadius:10, padding:'9px 13px', marginBottom:14, flexShrink:0, transition:'border-color .12s' }}>
            <Search size={14} color={C.faint}/>
            <input autoFocus value={search} onChange={e => setSearch(e.target.value)}
              onFocus={() => setSearchFocus(true)} onBlur={() => setSearchFocus(false)}
              placeholder="Search" style={{ flex:1, border:'none', outline:'none', fontSize:13, background:'transparent' }}/>
          </div>

          <div style={{ overflowY:'auto', flex:1 }}>
            {filtered.length === 0 && <div style={{ fontSize:12.5, color:C.faint, padding:'20px 4px', textAlign:'center' }}>No devices found</div>}
            {groupNames.map(gname => {
              const members = filtered.filter(v => (v.group || 'Ungrouped') === gname)
              const collapsedG = collapsed.has(gname)
              const { allSelected, someSelected } = groupState(members)
              const pageNum = page[gname] || 1
              const pageCount = Math.max(1, Math.ceil(members.length / DEVICES_PER_PAGE))
              const pageMembers = members.slice((pageNum - 1) * DEVICES_PER_PAGE, pageNum * DEVICES_PER_PAGE)
              const setGroupPage = p => setPage(prev => ({ ...prev, [gname]: p }))
              return (
                <div key={gname} style={{ border:BORDER, borderRadius:12, marginBottom:12, overflow:'hidden' }}>
                  <div style={{ display:'flex', alignItems:'center', gap:9, padding:'12px 14px', borderBottom: collapsedG ? 'none' : BORDER }}>
                    <div onClick={() => toggleCollapsed(gname)} style={{ display:'flex', cursor:'pointer' }}>
                      {collapsedG ? <ChevronRight size={15} color={C.muted}/> : <ChevronDown size={15} color={C.muted}/>}
                    </div>
                    <input type="checkbox" checked={allSelected} ref={el => { if (el) el.indeterminate = someSelected }}
                      onChange={() => toggleGroup(members)} style={{ cursor:'pointer', flexShrink:0 }}/>
                    <span style={{ fontSize:13.5, fontWeight:700, color:C.navy }}>{gname}</span>
                    <span style={{ fontSize:11.5, color:C.faint }}>({members.length})</span>
                  </div>
                  {!collapsedG && (
                    <div style={{ padding:'10px 14px 14px' }}>
                      <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', columnGap:16, rowGap:14 }}>
                        {pageMembers.map(v => (
                          <label key={v.vehicle_id} style={{ display:'flex', alignItems:'center', gap:9, cursor:'pointer', minWidth:0 }}>
                            <input type="checkbox" checked={value.includes(v.vehicle_id)} onChange={() => toggle(v.vehicle_id)} style={{ cursor:'pointer', flexShrink:0 }}/>
                            <span style={{ fontSize:13, fontWeight:600, color:C.navy, overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' }}>{v.name}</span>
                          </label>
                        ))}
                      </div>
                      {pageCount > 1 && (
                        <div style={{ display:'flex', alignItems:'center', justifyContent:'flex-end', gap:10, marginTop:16 }}>
                          <button type="button" disabled={pageNum <= 1} onClick={() => setGroupPage(pageNum - 1)}
                            style={{ border:'none', background:'none', cursor: pageNum <= 1 ? 'default' : 'pointer', color: pageNum <= 1 ? C.faint : C.muted, display:'flex' }}>
                            <ChevronLeft size={16}/>
                          </button>
                          <span style={{ width:28, height:28, borderRadius:8, border:BORDER, display:'flex', alignItems:'center', justifyContent:'center', fontSize:12, fontWeight:700, color:C.navy }}>{pageNum}</span>
                          <button type="button" disabled={pageNum >= pageCount} onClick={() => setGroupPage(pageNum + 1)}
                            style={{ border:'none', background:'none', cursor: pageNum >= pageCount ? 'default' : 'pointer', color: pageNum >= pageCount ? C.faint : C.muted, display:'flex' }}>
                            <ChevronRight size={16}/>
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )
            })}
          </div>

          <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between', paddingTop:14, marginTop:4, borderTop:BORDER, flexShrink:0 }}>
            <label style={{ display:'flex', alignItems:'center', gap:9, cursor:'pointer' }}>
              <input type="checkbox" checked={allState.allSelected} ref={el => { if (el) el.indeterminate = allState.someSelected }}
                onChange={() => onChange(allState.allSelected ? [] : vehicles.map(v => v.vehicle_id))} style={{ cursor:'pointer' }}/>
              <span style={{ fontSize:13, fontWeight:700, color:C.navy }}>Select all</span>
            </label>
            <button type="button" onClick={() => setOpen(false)}
              style={{ padding:'9px 20px', borderRadius:9, border:`1.5px solid ${C.accent}`, background:'white', color:C.accent, fontWeight:700, fontSize:12.5, cursor:'pointer' }}>
              Close
            </button>
          </div>
        </div>,
        document.body
      )}
    </div>
  )
}

const fieldLabel = { fontSize:11.5, fontWeight:700, color:C.muted, marginBottom:6, display:'block' }
const selectStyle = { width:'100%', padding:'9px 11px', border:BORDER, borderRadius:8, background:'white', fontSize:12.5, color:C.navy, fontWeight:600, cursor:'pointer' }
const inputStyle  = { width:'100%', padding:'9px 11px', border:BORDER, borderRadius:8, background:'white', fontSize:12.5, color:C.navy, outline:'none', boxSizing:'border-box' }

// Custom dropdown for the "Type" field — a plain <select> can't support a
// right-click, so this renders the options itself. Right-clicking a
// user-created type (not the two built-ins, not "+ Create new type…")
// opens a small delete confirmation instead of a browser context menu.
function TypeDropdown({ value, label, options, customKeys, onSelect, onDeleteType }) {
  const [open, setOpen] = useState(false)
  const [pos, setPos]   = useState({ top:0, left:0, width:0 })
  const [deleteTarget, setDeleteTarget] = useState(null) // { key, label } | null
  const [hoverKey, setHoverKey] = useState(null)
  const btnRef = useRef(null)
  const popRef = useRef(null)

  const openList = () => {
    const r = btnRef.current.getBoundingClientRect()
    setPos({ top: r.bottom + 4, left: r.left, width: r.width })
    setOpen(true)
  }

  useEffect(() => {
    const onClickOutside = e => {
      if (btnRef.current?.contains(e.target)) return
      if (popRef.current && !popRef.current.contains(e.target)) setOpen(false)
    }
    document.addEventListener('mousedown', onClickOutside)
    return () => document.removeEventListener('mousedown', onClickOutside)
  }, [])

  return (
    <div style={{ position:'relative' }}>
      <button type="button" ref={btnRef} onClick={() => open ? setOpen(false) : openList()}
        style={{ ...selectStyle, display:'flex', alignItems:'center', justifyContent:'space-between', textAlign:'left' }}>
        <span>{label}</span>
        <ChevronDown size={14} color={C.muted} style={{ transition:'transform .15s', transform: open ? 'rotate(180deg)' : 'none' }}/>
      </button>

      {open && createPortal(
        <>
          <style>{`
            @keyframes kvhTypeDropdownIn {
              from { opacity:0; transform:translateY(-6px) scale(.98); }
              to   { opacity:1; transform:translateY(0) scale(1); }
            }
          `}</style>
          <div ref={popRef}
            style={{
              position:'fixed', top:pos.top, left:pos.left, width:pos.width, minWidth:220, background:'white', border:BORDER, borderRadius:10,
              boxShadow:'0 12px 32px rgba(15,23,42,.18)', zIndex:10050, padding:6, maxHeight:320, overflowY:'auto',
              transformOrigin:'top center', animation:'kvhTypeDropdownIn 150ms cubic-bezier(.16,1,.3,1)',
            }}>
            {options.map(opt => {
              const isCustom = customKeys.has(opt.key)
              const active = opt.key === value
              const hovered = hoverKey === opt.key && !active
              return (
                <div key={opt.key}
                  onClick={() => { onSelect(opt.key); setOpen(false) }}
                  onMouseEnter={() => setHoverKey(opt.key)} onMouseLeave={() => setHoverKey(null)}
                  onContextMenu={e => {
                    if (!isCustom) return
                    e.preventDefault()
                    setDeleteTarget({ id: opt.id, key: opt.key, label: opt.label })
                  }}
                  style={{
                    display:'flex', alignItems:'center', justifyContent:'space-between', gap:8,
                    padding:'8px 10px', borderRadius:7, cursor:'pointer', fontSize:12.5, fontWeight: active ? 700 : 600,
                    background: active ? C.accent : (hovered ? C.bg : 'transparent'), color: active ? 'white' : C.navy,
                    transition:'background .1s',
                  }}>
                  <span>{opt.label}</span>
                </div>
              )
            })}
          </div>
        </>,
        document.body
      )}

      {deleteTarget && createPortal(
        <div style={{ position:'fixed', inset:0, background:'rgba(15,23,42,.45)', display:'flex', alignItems:'center', justifyContent:'center', zIndex:10060 }}
          onClick={() => setDeleteTarget(null)}>
          <div onClick={e => e.stopPropagation()}
            style={{ background:'white', borderRadius:14, padding:24, width:360, maxWidth:'90vw', boxShadow:'0 20px 56px rgba(15,23,42,.3)' }}>
            <div style={{ display:'flex', alignItems:'center', gap:10, marginBottom:10 }}>
              <div style={{ width:36, height:36, borderRadius:999, background:'#FEE2E2', display:'flex', alignItems:'center', justifyContent:'center', flexShrink:0 }}>
                <Trash2 size={17} color={C.red}/>
              </div>
              <div style={{ fontSize:15, fontWeight:800, color:C.navy }}>Delete report type?</div>
            </div>
            <div style={{ fontSize:13, color:C.muted, lineHeight:1.5, marginBottom:20 }}>
              "{deleteTarget.label}" will be removed from the type list. This can't be undone.
            </div>
            <div style={{ display:'flex', justifyContent:'flex-end', gap:10 }}>
              <button onClick={() => setDeleteTarget(null)} style={{ padding:'9px 18px', borderRadius:9, border:BORDER, background:'white', color:C.navy, fontWeight:700, fontSize:12.5, cursor:'pointer' }}>Cancel</button>
              <button onClick={() => { onDeleteType(deleteTarget.id); setDeleteTarget(null) }} style={{ padding:'9px 18px', borderRadius:9, border:'none', background:C.red, color:'white', fontWeight:700, fontSize:12.5, cursor:'pointer' }}>Delete</button>
            </div>
          </div>
        </div>,
        document.body
      )}
    </div>
  )
}

/* ── "+" creation modal — matches the reference "Report" dialog ──── */
function ReportModal({ vehicles, onClose, onSave }) {
  const [title, setTitle]       = useState('')
  const [from, setFrom]         = useState('')
  const [to, setTo]             = useState('')
  const [type, setType]         = useState('general')
  const [customTypes, setCustomTypes] = useState([])
  const [addingType, setAddingType]   = useState(false)
  const [newTypeName, setNewTypeName] = useState('')
  const [newTypeColumns, setNewTypeColumns] = useState(DEFAULT_COLUMNS)
  const [format, setFormat]     = useState('html')
  const [devices, setDevices]   = useState(vehicles.map(v => v.vehicle_id))
  const [speedLimit, setSpeedLimit] = useState('')
  const [stops, setStops]       = useState('all')
  const [metas, setMetas]       = useState('none')
  const [skipBlank, setSkipBlank] = useState(false)
  const [columns, setColumns]   = useState(DEFAULT_COLUMNS)

  useEffect(() => {
    const today = new Date()
    const start = new Date(today); start.setDate(start.getDate() - 6)
    setFrom(fmtDate(start)); setTo(fmtDate(today))
  }, [])

  useEffect(() => {
    api.reportTypes.list().then(setCustomTypes).catch(() => {})
  }, [])

  const deviceImeis = devices.map(id => vehicles.find(v => v.vehicle_id === id)?.imei).filter(Boolean)
  const canSave = title.trim() && from && to && devices.length > 0

  const typeLabel = TYPE_LABEL[type] || customTypes.find(t => t.key === type)?.label || type

  const availableColumns = COLUMN_DEFS.filter(c => c.key !== 'overLimit' || Number(speedLimit) > 0)
  const toggleNewTypeColumn = key => setNewTypeColumns(prev => prev.includes(key) ? prev.filter(k => k !== key) : [...prev, key])

  const [addingTypeBusy, setAddingTypeBusy] = useState(false)
  const addCustomType = async () => {
    const name = newTypeName.trim()
    if (!name || addingTypeBusy) return
    const key = slugifyType(name)
    // The export columns chosen here become this type's default — picking
    // it again later (this session or a future one) pre-fills them.
    setAddingTypeBusy(true)
    try {
      const saved = await api.reportTypes.create({ key, label: name, columns: newTypeColumns })
      setCustomTypes(prev => [...prev, saved])
      setType(key)
      setColumns(newTypeColumns)
      setNewTypeName('')
      setNewTypeColumns(DEFAULT_COLUMNS)
      setAddingType(false)
    } finally {
      setAddingTypeBusy(false)
    }
  }

  // Picking a previously-created custom type pre-fills the columns it was
  // created with, so the user doesn't have to reconfigure them every time.
  useEffect(() => {
    if (!type.startsWith('custom:')) return
    const saved = customTypes.find(t => t.key === type)
    if (saved?.columns) setColumns(saved.columns)
  }, [type]) // eslint-disable-line

  const save = () => {
    if (!canSave) return
    onSave({
      title: title.trim(),
      type, typeLabel, format,
      devices, deviceCount: devices.length,
      from, to,
      speedLimit: speedLimit === '' ? 0 : Number(speedLimit),
      stops, metas, skipBlank,
      columns: availableColumns.map(c => c.key).filter(k => columns.includes(k)),
      schedule: null,
    })
  }

  return createPortal(
    <div style={{ position:'fixed', inset:0, background:'rgba(15,23,42,.45)', zIndex:10000, display:'flex', alignItems:'center', justifyContent:'center', padding:20 }}
      onMouseDown={e => { if (e.target === e.currentTarget) onClose() }}>
      <div style={{ background:'white', borderRadius:16, width:720, maxWidth:'95vw', maxHeight:'94vh', overflowY:'auto', boxShadow:'0 24px 64px rgba(15,23,42,.35)' }}>
        <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between', padding:'18px 22px', borderBottom:BORDER, position:'sticky', top:0, background:'white', borderRadius:'16px 16px 0 0' }}>
          <div style={{ fontSize:16, fontWeight:800, color:C.navy }}>Report</div>
          <button onClick={onClose} style={{ border:'none', background:'none', cursor:'pointer', color:C.muted, display:'flex' }}><X size={18}/></button>
        </div>

        <div style={{ padding:'20px 22px', display:'flex', flexDirection:'column', gap:16 }}>
          <div>
            <label style={fieldLabel}>Title</label>
            <input value={title} onChange={e => setTitle(e.target.value)} placeholder="e.g. Weekly fleet summary" style={inputStyle}/>
          </div>

          <div>
            <label style={fieldLabel}>Period</label>
            <RangeDatePicker from={from} to={to} onChange={(f,t) => { setFrom(f); setTo(t) }} imeis={deviceImeis}/>
          </div>

          <div style={{ display:'flex', gap:14 }}>
            <div style={{ flex:1 }}>
              <label style={fieldLabel}>Type</label>
              {!addingType ? (
                <TypeDropdown
                  value={type}
                  label={typeLabel}
                  options={[
                    { key:'general', label:'General information' },
                    { key:'route', label:'Route / Trips' },
                    ...customTypes.map(t => ({ id:t.id, key:t.key, label:t.label })),
                    { key:'__new__', label:'+ Create new type…' },
                  ]}
                  customKeys={new Set(customTypes.map(t => t.key))}
                  onSelect={key => key === '__new__' ? setAddingType(true) : setType(key)}
                  onDeleteType={id => {
                    const target = customTypes.find(t => t.id === id)
                    setCustomTypes(prev => prev.filter(t => t.id !== id))
                    api.reportTypes.delete(id).catch(() => {})
                    if (target && type === target.key) { setType('general'); setColumns(DEFAULT_COLUMNS) }
                  }}
                />
              ) : (
                <div style={{ border:BORDER, borderRadius:10, padding:12 }}>
                  <div style={{ display:'flex', gap:6, marginBottom:10 }}>
                    <input autoFocus value={newTypeName} onChange={e => setNewTypeName(e.target.value)}
                      onKeyDown={e => { if (e.key === 'Enter') addCustomType(); if (e.key === 'Escape') setAddingType(false) }}
                      placeholder="New type name…" style={inputStyle}/>
                    <button type="button" onClick={() => { setAddingType(false); setNewTypeName('') }} style={{ ...selectStyle, width:'auto', padding:'9px 10px', color:C.muted }}><X size={13}/></button>
                  </div>
                  <div style={{ fontSize:11, fontWeight:700, color:C.muted, marginBottom:7 }}>Export columns for this type</div>
                  <div style={{ display:'flex', flexWrap:'wrap', gap:9, marginBottom:10 }}>
                    {availableColumns.map(c => (
                      <label key={c.key} style={{ display:'flex', alignItems:'center', gap:5, cursor:'pointer' }}>
                        <input type="checkbox" checked={newTypeColumns.includes(c.key)} onChange={() => toggleNewTypeColumn(c.key)} />
                        <span style={{ fontSize:11.5, color:C.navy, fontWeight:600 }}>{c.label}</span>
                      </label>
                    ))}
                  </div>
                  {newTypeColumns.some(k => k.startsWith('engine')) && (
                    <div style={{ fontSize:11, color:C.muted, lineHeight:1.5, marginBottom:10 }}>
                      Engine hours/work/idle are estimated from GPS movement gaps, not a direct
                      engine signal — the devices don't report ignition state.
                    </div>
                  )}
                  <Btn onClick={addCustomType} style={{ width:'100%', justifyContent:'center' }}>Add type</Btn>
                </div>
              )}
            </div>
            <div style={{ flex:1 }}>
              <label style={fieldLabel}>Format</label>
              <select value={format} onChange={e => setFormat(e.target.value)} style={selectStyle}>
                <option value="html">HTML</option>
                <option value="xlsx">Excel (XLSX)</option>
                <option value="pdf">PDF</option>
              </select>
            </div>
          </div>

          <div>
            <label style={fieldLabel}>Devices</label>
            <DevicePicker vehicles={vehicles} value={devices} onChange={setDevices}/>
          </div>

          <div style={{ display:'flex', gap:14 }}>
            <div style={{ flex:1 }}>
              <label style={fieldLabel}>Speed limit (km/h)</label>
              <input type="number" min="0" value={speedLimit} onChange={e => setSpeedLimit(e.target.value)} placeholder="None" style={inputStyle}/>
            </div>
            <div style={{ flex:1 }}>
              <label style={fieldLabel}>Stops</label>
              <select value={stops} onChange={e => setStops(e.target.value)} style={selectStyle}>
                <option value="all">All stops</option>
                <option value="significant">Significant only</option>
              </select>
            </div>
          </div>

          <div style={{ display:'flex', gap:14 }}>
            <div style={{ flex:1 }}>
              <label style={fieldLabel}>Metas</label>
              <select value={metas} onChange={e => setMetas(e.target.value)} style={selectStyle}>
                <option value="none">None</option>
                <option value="driver">Driver</option>
                <option value="group">Vehicle group</option>
              </select>
            </div>
            <label style={{ flex:1, display:'flex', alignItems:'center', gap:8, marginTop:22, cursor:'pointer' }}>
              <input type="checkbox" checked={skipBlank} onChange={e => setSkipBlank(e.target.checked)} />
              <span style={{ fontSize:12.5, color:C.navy, fontWeight:600 }}>Skip blank results</span>
            </label>
          </div>

        </div>

        <div style={{ display:'flex', justifyContent:'flex-end', gap:10, padding:'16px 22px', borderTop:BORDER }}>
          <button onClick={onClose} style={{ padding:'9px 16px', border:BORDER, borderRadius:8, background:'white', color:C.muted, fontWeight:700, fontSize:12.5, cursor:'pointer' }}>Cancel</button>
          <Btn onClick={save} disabled={!canSave} style={{ opacity: canSave ? 1 : .5 }}>Generate</Btn>
        </div>
      </div>
    </div>,
    document.body
  )
}

/* ── Fetch + compute the rows for one report definition ──────────── */
async function buildReportRows(report, vehicles) {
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
  const fmtDateTime = d => d ? d.toLocaleString('en-GB', { day:'2-digit', month:'2-digit', year:'numeric', hour:'2-digit', minute:'2-digit' }) : '—'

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

/* ── Full-screen viewer: table for every type, plus a route map for
   the "Route / Trips" type (this is where the fleet's original
   route-visualization page lives on, as one report type among others) ── */
function ReportViewer({ report, vehicles, onClose }) {
  const [loading, setLoading] = useState(true)
  const [data, setData]       = useState(null)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    buildReportRows(report, vehicles).then(d => { if (!cancelled) { setData(d); setLoading(false) } })
    return () => { cancelled = true }
  }, []) // eslint-disable-line

  // Map for the Route / Trips type
  const mapRef = useRef(null)
  const gmap   = useRef(null)
  const [mapsReady, setMapsReady] = useState(false)

  useEffect(() => {
    if (report.type !== 'route' || !data || loading) return
    let cancelled = false
    loadGoogleMaps().then(() => {
      if (cancelled || !mapRef.current) return
      if (!gmap.current) {
        gmap.current = new window.google.maps.Map(mapRef.current, {
          center: { lat:11.5564, lng:104.9282 }, zoom: 12,
          streetViewControl:false, fullscreenControl:false, mapTypeControl:true,
          mapTypeControlOptions: { position: window.google.maps.ControlPosition.TOP_LEFT, style: window.google.maps.MapTypeControlStyle.DROPDOWN_MENU },
          styles: [
            { featureType: 'poi',     stylers: [{ visibility: 'off' }] },
            { featureType: 'transit', elementType: 'labels.icon', stylers: [{ visibility: 'off' }] },
          ],
        })
      }
      setMapsReady(true)
      const bounds = new window.google.maps.LatLngBounds()
      let any = false
      data.perVehicle.forEach((r, idx) => {
        const color = vehicleColor(idx)
        r.trips.forEach(trip => {
          const path = trip.points.map(p => ({ lat: parseFloat(p.latitude), lng: parseFloat(p.longitude) }))
          if (path.length < 2) return
          new window.google.maps.Polyline({ path, map: gmap.current, strokeColor: color, strokeOpacity: 0.85, strokeWeight: 4 })
          path.forEach(pt => { bounds.extend(pt); any = true })
        })
        if (r.trips.length) {
          const first = r.trips[0].points[0]
          const lastTrip = r.trips[r.trips.length - 1]
          const last = lastTrip.points[lastTrip.points.length - 1]
          if (first) new window.google.maps.Marker({
            position: { lat: parseFloat(first.latitude), lng: parseFloat(first.longitude) }, map: gmap.current,
            title: `${r.vehicle.name} — start`,
            icon: { path: window.google.maps.SymbolPath.CIRCLE, scale: 6, fillColor: C.green, fillOpacity: 1, strokeColor: 'white', strokeWeight: 2 },
          })
          if (last) new window.google.maps.Marker({
            position: { lat: parseFloat(last.latitude), lng: parseFloat(last.longitude) }, map: gmap.current,
            title: `${r.vehicle.name} — end`, icon: routeArrowIcon(color, parseFloat(last.direction) || 0),
          })
        }
      })
      if (any) gmap.current.fitBounds(bounds)
    })
    return () => { cancelled = true }
  }, [data, loading, report.type])

  const download = () => {
    if (!data) return
    const filename = report.title.replace(/[^\w.-]+/g, '_')
    const subtitle = `${report.typeLabel || TYPE_LABEL[report.type] || report.type} · ${report.from} → ${report.to}`
    if (report.format === 'xlsx') downloadXLSX(`${filename}.xlsx`, data.rows, data.headers, report.title, report.title)
    else if (report.format === 'pdf') downloadPDF(`${filename}.pdf`, report.title, data.headers, data.rows, subtitle)
    else downloadHTML(`${filename}.html`, report.title, data.headers, data.rows)
  }

  return createPortal(
    <div style={{ position:'fixed', inset:0, background:'rgba(15,23,42,.5)', zIndex:10000, display:'flex', alignItems:'center', justifyContent:'center', padding:20 }}
      onMouseDown={e => { if (e.target === e.currentTarget) onClose() }}>
      <div style={{ background:'white', borderRadius:16, width: report.type === 'route' ? 1040 : 760, maxWidth:'96vw', height:'86vh', display:'flex', flexDirection:'column', boxShadow:'0 24px 64px rgba(15,23,42,.35)', overflow:'hidden' }}>
        <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between', padding:'16px 20px', borderBottom:BORDER, flexShrink:0 }}>
          <div>
            <div style={{ fontSize:15.5, fontWeight:800, color:C.navy }}>{report.title}</div>
            <div style={{ fontSize:11.5, color:C.muted }}>{report.typeLabel || TYPE_LABEL[report.type] || report.type} · {report.from} → {report.to}</div>
          </div>
          <div style={{ display:'flex', gap:8 }}>
            <Btn onClick={download} disabled={!data}><Download size={13}/> Download ({FORMAT_LABEL[report.format]})</Btn>
            <button onClick={onClose} style={{ border:'none', background:'none', cursor:'pointer', color:C.muted, display:'flex' }}><X size={18}/></button>
          </div>
        </div>

        {loading ? (
          <div style={{ flex:1, display:'flex', alignItems:'center', justifyContent:'center', gap:10, color:C.muted }}>
            <Spinner size={16}/> Building report…
          </div>
        ) : (
          <div style={{ flex:1, display:'flex', overflow:'hidden' }}>
            <div style={{ width: report.type === 'route' ? 380 : '100%', flexShrink:0, overflowY:'auto', padding:16, borderRight: report.type === 'route' ? BORDER : 'none' }}>
              {data.rows.length === 0 ? (
                <div style={{ textAlign:'center', color:C.faint, fontSize:12.5, padding:30 }}>No data in this period for the selected devices.</div>
              ) : (
                <table style={{ width:'100%', borderCollapse:'collapse', fontSize:12 }}>
                  <thead>
                    <tr>{data.headers.map(h => <th key={h} style={{ textAlign:'left', padding:'8px 6px', borderBottom:'2px solid '+C.border, color:C.muted, fontSize:11, whiteSpace:'nowrap' }}>{h}</th>)}</tr>
                  </thead>
                  <tbody>
                    {data.rows.map((r, i) => (
                      <tr key={i} style={{ background: i % 2 ? C.bg : 'white' }}>
                        {r.map((v, j) => <td key={j} style={{ padding:'8px 6px', borderBottom:BORDER, color:C.navy, whiteSpace:'nowrap' }}>{v}</td>)}
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
            {report.type === 'route' && (
              <div style={{ flex:1, position:'relative' }}>
                <div ref={mapRef} style={{ position:'absolute', inset:0 }}/>
                {!mapsReady && <div style={{ position:'absolute', inset:0, display:'flex', alignItems:'center', justifyContent:'center', color:C.muted, fontSize:13, background:'#F8FAFC' }}>Loading map…</div>}
              </div>
            )}
          </div>
        )}
      </div>
    </div>,
    document.body
  )
}

export default function Reports() {
  const { data: vehiclesRaw } = useApi(api.vehicles.list)
  const myGroups = restrictedGroups()
  const vehicles = useMemo(() => (vehiclesRaw || []).filter(v => !myGroups.length || myGroups.includes(v.group || 'Ungrouped')), [vehiclesRaw]) // eslint-disable-line

  const [tab, setTab]         = useState('generated') // generated | scheduled
  const [reports, setReports] = useState([])
  const [reportsLoaded, setReportsLoaded] = useState(false)
  const [search, setSearch]   = useState('')
  const [searchFocus, setSearchFocus] = useState(false)
  const [typeFilter, setTypeFilter] = useState('')
  const [showModal, setShowModal]   = useState(false)
  const [viewing, setViewing]       = useState(null)
  const [openMenu, setOpenMenu]     = useState(null)
  const [menuPos, setMenuPos]       = useState({ top:0, left:0 })
  const [generating, setGenerating] = useState(null)
  const [confirmDelete, setConfirmDelete] = useState(null)

  const openRowMenu = (e, id) => {
    if (openMenu === id) { setOpenMenu(null); return }
    const r = e.currentTarget.getBoundingClientRect()
    const menuW = 170, menuH = 140
    const left = Math.min(r.right - menuW, window.innerWidth - menuW - 8)
    const top  = Math.min(r.bottom + 4, window.innerHeight - menuH - 8)
    setMenuPos({ top: Math.max(8, top), left: Math.max(8, left) })
    setOpenMenu(id)
  }

  useEffect(() => {
    api.reports.list()
      .then(list => setReports(list.map(fromApiReport)))
      .catch(() => {})
      .finally(() => setReportsLoaded(true))
  }, [])

  const addReport = async reportDraft => {
    setShowModal(false)
    const saved = await api.reports.create(toApiReport(reportDraft))
    const report = fromApiReport(saved)
    setReports(prev => [report, ...prev])
    if (report.schedule) { setTab('scheduled'); return }
    if (report.format === 'xlsx' || report.format === 'pdf') {
      setTab('generated')
      setGenerating(report.id)
      try {
        const data = await buildReportRows(report, vehicles)
        const filename = report.title.replace(/[^\w.-]+/g, '_')
        const subtitle = `${report.typeLabel || TYPE_LABEL[report.type] || report.type} · ${report.from} → ${report.to}`
        if (report.format === 'xlsx') await downloadXLSX(`${filename}.xlsx`, data.rows, data.headers, report.title, report.title)
        else await downloadPDF(`${filename}.pdf`, report.title, data.headers, data.rows, subtitle)
      } finally {
        setGenerating(null)
      }
    } else {
      setViewing(report)
      setTab('generated')
    }
  }

  const removeReport = id => {
    setReports(prev => prev.filter(r => r.id !== id))
    api.reports.delete(id).catch(() => {})
  }

  const runNow = async report => {
    setOpenMenu(null)
    setGenerating(report.id)
    try {
      const data = await buildReportRows(report, vehicles)
      const filename = report.title.replace(/[^\w.-]+/g, '_')
      const subtitle = `${report.typeLabel || TYPE_LABEL[report.type] || report.type} · ${report.from} → ${report.to}`
      if (report.format === 'xlsx') await downloadXLSX(`${filename}.xlsx`, data.rows, data.headers, report.title, report.title)
      else if (report.format === 'pdf') await downloadPDF(`${filename}.pdf`, report.title, data.headers, data.rows, subtitle)
      else downloadHTML(`${filename}.html`, report.title, data.headers, data.rows)
    } finally {
      setGenerating(null)
    }
  }

  const list = reports
    .filter(r => (tab === 'scheduled') === !!r.schedule)
    .filter(r => !search || r.title.toLowerCase().includes(search.toLowerCase()))
    .filter(r => !typeFilter || r.type === typeFilter)

  // Type filter options: the two built-ins plus any custom types that
  // actually appear among saved reports (so stale/unused ones don't linger).
  const typeOptions = [
    ['general', 'General information'], ['route', 'Route / Trips'],
    ...[...new Map(reports.filter(r => r.type?.startsWith('custom:')).map(r => [r.type, r.typeLabel || r.type])).entries()],
  ]

  const deviceSummary = r => {
    if (r.deviceCount === vehicles.length) return 'All devices'
    const names = r.devices.map(id => vehicles.find(v => v.vehicle_id === id)?.name).filter(Boolean)
    return names.length <= 2 ? names.join(', ') || `${r.deviceCount} device(s)` : `${names[0]}, +${names.length - 1} more`
  }

  const scheduleSummary = r => {
    if (!r.schedule) return '—'
    const { freq, time, weekday, monthday } = r.schedule
    if (freq === 'daily')   return `Daily at ${time}`
    if (freq === 'weekly')  return `${WEEKDAY_NAMES[weekday]}s at ${time}`
    return `Day ${monthday} of month at ${time}`
  }

  const Row = ({ r }) => {
    const [hover, setHover] = useState(false)
    const badge = FORMAT_BADGE[r.format] || { fg:C.mid, bg:C.bg }
    return (
      <tr onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)}
        style={{ borderBottom:BORDER, background: hover ? C.bg : 'transparent', transition:'background .12s' }}>
        <td style={{ padding:'13px 16px', fontSize:13, fontWeight:700, color:C.navy }}>
          <span style={{ cursor: r.schedule ? 'default' : 'pointer', textDecoration: r.schedule ? 'none' : 'underline', textDecorationColor:C.accentB }}
            onClick={() => !r.schedule && setViewing(r)}>{r.title}</span>
        </td>
        <td style={{ padding:'13px 16px', fontSize:12.5, color:C.mid }}>{r.typeLabel || TYPE_LABEL[r.type] || r.type}</td>
        <td style={{ padding:'13px 16px' }}>
          <span style={{ display:'inline-flex', alignItems:'center', gap:6, padding:'3px 10px', borderRadius:999, fontSize:11.5, fontWeight:700, color:badge.fg, background:badge.bg }}>
            <span style={{ width:6, height:6, borderRadius:999, background:badge.fg, flexShrink:0 }}/>
            {FORMAT_LABEL[r.format]}
          </span>
        </td>
        <td style={{ padding:'13px 16px', fontSize:12.5, color:C.mid }}>{deviceSummary(r)}</td>
        <td style={{ padding:'13px 16px', fontSize:12.5, color:C.mid }}>{tab === 'scheduled' ? scheduleSummary(r) : '—'}</td>
        <td style={{ padding:'13px 16px', textAlign:'right', position:'relative' }}>
          {generating === r.id ? <Spinner size={14}/> : (
            <button onClick={e => openRowMenu(e, r.id)}
              style={{ border:'none', background: hover ? 'white' : 'none', boxShadow: hover ? '0 1px 4px rgba(15,23,42,.1)' : 'none', cursor:'pointer', color:C.muted, display:'inline-flex', padding:6, borderRadius:7, transition:'background .12s, box-shadow .12s' }}>
              <Settings size={15}/>
            </button>
          )}
        </td>
      </tr>
    )
  }

  return (
    <div style={{ width:'100%', height:'100%', overflow:'auto', background:C.bg, fontFamily:"'Inter','Kantumruy Pro',system-ui,-apple-system,sans-serif" }}>
      <div style={{ width:'100%', padding:'28px 32px 60px' }}>

        <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between', marginBottom:22 }}>
          <div>
            <div style={{ fontSize:22, fontWeight:800, color:C.navy, letterSpacing:-.2 }}>Reports</div>
            <div style={{ fontSize:12.5, color:C.muted, marginTop:3 }}>Generate, download and schedule fleet reports</div>
          </div>
          <Btn onClick={() => setShowModal(true)} style={{ background:C.accent, color:'white', boxShadow:`0 2px 8px ${C.accent}30` }}>
            <Plus size={15}/> New report
          </Btn>
        </div>

        <div style={{ display:'flex', gap:6, borderBottom:BORDER, marginBottom:20 }}>
          {[['generated','Generated reports'],['scheduled','Scheduled reports']].map(([val, lbl]) => (
            <button key={val} onClick={() => setTab(val)}
              style={{ padding:'10px 16px', border:'none', background:'none', cursor:'pointer', fontSize:13, fontWeight:700,
                color: tab === val ? C.accent : C.muted, borderBottom: tab === val ? `2.5px solid ${C.accent}` : '2.5px solid transparent', marginBottom:-1, transition:'color .12s' }}>
              {lbl}
            </button>
          ))}
        </div>

        <div style={{ display:'flex', gap:10, marginBottom:18 }}>
          <div style={{ display:'flex', alignItems:'center', gap:8, background:'white', borderRadius:10, padding:'9px 12px', border: searchFocus ? `1.5px solid ${C.accent}` : BORDER, flex:1, maxWidth:320, transition:'border-color .12s' }}>
            <Search size={13} color={C.faint}/>
            <input value={search} onChange={e => setSearch(e.target.value)}
              onFocus={() => setSearchFocus(true)} onBlur={() => setSearchFocus(false)}
              placeholder="Search reports…"
              style={{ flex:1, border:'none', outline:'none', fontSize:12.5, color:C.navy, background:'transparent' }}/>
            {search && <button onClick={() => setSearch('')} style={{ background:'none', border:'none', cursor:'pointer', color:C.faint, display:'flex' }}><X size={12}/></button>}
          </div>
          <select value={typeFilter} onChange={e => setTypeFilter(e.target.value)} style={{ ...selectStyle, width:200 }}>
            <option value="">Select type...</option>
            {typeOptions.map(([val, lbl]) => <option key={val} value={val}>{lbl}</option>)}
          </select>
        </div>

        <div style={{ background:'white', borderRadius:14, border:BORDER, overflow:'hidden' }}>
          <table style={{ width:'100%', borderCollapse:'collapse' }}>
            <thead>
              <tr style={{ background:C.bg }}>
                {['Title','Type','Format','Devices', tab === 'scheduled' ? 'Schedule' : 'Geofences', ''].map(h => (
                  <th key={h} style={{ textAlign:'left', padding:'12px 16px', fontSize:11.5, fontWeight:700, color:C.muted, borderBottom:BORDER }}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {!reportsLoaded && (
                <tr><td colSpan={6} style={{ padding:'56px 16px', textAlign:'center' }}><Spinner size={18}/></td></tr>
              )}
              {reportsLoaded && list.length === 0 && (
                <tr><td colSpan={6} style={{ padding:'56px 16px' }}>
                  <div style={{ display:'flex', flexDirection:'column', alignItems:'center', gap:8, textAlign:'center' }}>
                    <div style={{ width:40, height:40, borderRadius:999, background:C.bg, display:'flex', alignItems:'center', justifyContent:'center', marginBottom:2 }}>
                      <FileText size={18} color={C.faint}/>
                    </div>
                    <div style={{ fontSize:14, fontWeight:700, color:C.navy }}>
                      {tab === 'scheduled' ? 'No scheduled reports' : 'No reports yet'}
                    </div>
                    <div style={{ fontSize:12.5, color:C.muted, maxWidth:280 }}>
                      {tab === 'scheduled'
                        ? 'Scheduling isn’t available when creating a report right now.'
                        : 'Create your first report to get started.'}
                    </div>
                    {tab !== 'scheduled' && (
                      <Btn onClick={() => setShowModal(true)} style={{ background:C.accent, color:'white', marginTop:6 }}>
                        <Plus size={14}/> New report
                      </Btn>
                    )}
                  </div>
                </td></tr>
              )}
              {list.map(r => <Row key={r.id} r={r}/>)}
            </tbody>
          </table>
        </div>
      </div>

      {showModal && <ReportModal vehicles={vehicles} onClose={() => setShowModal(false)} onSave={addReport}/>}
      {viewing   && <ReportViewer report={viewing} vehicles={vehicles} onClose={() => setViewing(null)}/>}

      {openMenu != null && (() => {
        const r = reports.find(x => x.id === openMenu)
        if (!r) return null
        return createPortal(
          <>
            <div onClick={() => setOpenMenu(null)} style={{ position:'fixed', inset:0, zIndex:10040 }}/>
            <div style={{ position:'fixed', top:menuPos.top, left:menuPos.left, background:'white', border:BORDER, borderRadius:10, boxShadow:'0 10px 30px rgba(15,23,42,.18)', zIndex:10050, minWidth:170, overflow:'hidden' }}>
              {!r.schedule && (
                <button onClick={() => { setOpenMenu(null); setViewing(r) }}
                  style={{ width:'100%', display:'flex', alignItems:'center', gap:8, padding:'10px 14px', border:'none', background:'none', cursor:'pointer', fontSize:12.5, color:C.navy, textAlign:'left' }}>
                  <Eye size={13}/> View
                </button>
              )}
              <button onClick={() => runNow(r)}
                style={{ width:'100%', display:'flex', alignItems:'center', gap:8, padding:'10px 14px', border:'none', background:'none', cursor:'pointer', fontSize:12.5, color:C.navy, textAlign:'left' }}>
                <Play size={13}/> {r.schedule ? 'Run now' : 'Download'}
              </button>
              <button onClick={() => { setOpenMenu(null); setConfirmDelete(r) }}
                style={{ width:'100%', display:'flex', alignItems:'center', gap:8, padding:'10px 14px', border:'none', background:'none', cursor:'pointer', fontSize:12.5, color:C.red, textAlign:'left' }}>
                <Trash2 size={13}/> Delete
              </button>
            </div>
          </>,
          document.body
        )
      })()}

      {confirmDelete && createPortal(
        <div style={{ position:'fixed', inset:0, background:'rgba(15,23,42,.45)', display:'flex', alignItems:'center', justifyContent:'center', zIndex:10060 }}
          onClick={() => setConfirmDelete(null)}>
          <div onClick={e => e.stopPropagation()}
            style={{ background:'white', borderRadius:14, padding:24, width:360, maxWidth:'90vw', boxShadow:'0 20px 56px rgba(15,23,42,.3)' }}>
            <div style={{ display:'flex', alignItems:'center', gap:10, marginBottom:10 }}>
              <div style={{ width:36, height:36, borderRadius:999, background:'#FEE2E2', display:'flex', alignItems:'center', justifyContent:'center', flexShrink:0 }}>
                <Trash2 size={17} color={C.red}/>
              </div>
              <div style={{ fontSize:15, fontWeight:800, color:C.navy }}>Delete report?</div>
            </div>
            <div style={{ fontSize:13, color:C.muted, lineHeight:1.5, marginBottom:20 }}>
              "{confirmDelete.title}" will be permanently removed. This can't be undone.
            </div>
            <div style={{ display:'flex', justifyContent:'flex-end', gap:10 }}>
              <button onClick={() => setConfirmDelete(null)}
                style={{ padding:'9px 18px', borderRadius:9, border:BORDER, background:'white', color:C.navy, fontWeight:700, fontSize:12.5, cursor:'pointer' }}>
                Cancel
              </button>
              <button onClick={() => { removeReport(confirmDelete.id); setConfirmDelete(null) }}
                style={{ padding:'9px 18px', borderRadius:9, border:'none', background:C.red, color:'white', fontWeight:700, fontSize:12.5, cursor:'pointer' }}>
                Delete
              </button>
            </div>
          </div>
        </div>,
        document.body
      )}
    </div>
  )
}
