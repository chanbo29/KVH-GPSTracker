import { useState, useEffect, useMemo, useRef } from 'react'
import { createPortal } from 'react-dom'
import ExcelJS     from 'exceljs'
import { useApi }  from '../hooks/useApi.js'
import { api }     from '../api/client.js'
import { C } from '../constants/colors.js'
import { loadGoogleMaps } from '../lib/googleMapsLoader.js'
import Btn         from '../components/ui/Btn.jsx'
import { Spinner }  from '../components/Loading.jsx'
import { loadCustomGroups } from '../lib/customGroups.js'
import { restrictedGroups } from '../lib/currentUser.js'
import {
  Download, Car, ChevronLeft, ChevronRight, ChevronDown, RefreshCw,
  Search, X, Layers, Calendar, Locate,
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

async function downloadXLSX(filename, rows, headers, sheetName = 'Report') {
  const wb = new ExcelJS.Workbook()
  const ws = wb.addWorksheet(sheetName, { views: [{ state: 'frozen', ySplit: 1 }] })

  ws.columns = headers.map((h, i) => ({
    header: h,
    key: `c${i}`,
    width: Math.max(h.length, ...rows.map(r => String(r[i] ?? '').length)) + 4,
  }))

  // Write every value as text so date-like strings (e.g. '2026-12-06')
  // are never auto-parsed/reformatted by Excel.
  rows.forEach(r => ws.addRow(r.map(v => (v == null ? '' : String(v)))))

  const thinBorder = {
    top:    { style: 'thin', color: { argb: 'FFD0D7E2' } },
    left:   { style: 'thin', color: { argb: 'FFD0D7E2' } },
    bottom: { style: 'thin', color: { argb: 'FFD0D7E2' } },
    right:  { style: 'thin', color: { argb: 'FFD0D7E2' } },
  }

  const headerRow = ws.getRow(1)
  headerRow.eachCell(cell => {
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' } }
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1D4ED8' } }
    cell.alignment = { vertical: 'middle', horizontal: 'center' }
    cell.border = thinBorder
  })
  headerRow.height = 20

  ws.eachRow({ includeEmpty: false }, (row, rowNumber) => {
    if (rowNumber === 1) return
    row.eachCell({ includeEmpty: true }, cell => {
      cell.border = thinBorder
      cell.alignment = { vertical: 'middle' }
    })
    if (rowNumber % 2 === 0) {
      row.eachCell({ includeEmpty: true }, cell => {
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF3F6FB' } }
      })
    }
  })

  ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: headers.length } }

  const buf = await wb.xlsx.writeBuffer()
  const blob = new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })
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
const WEEKDAY_LABELS  = ['Su','Mo','Tu','We','Th','Fr','Sa']
const isoOf  = (y, m, d) => y + '-' + String(m + 1).padStart(2, '0') + '-' + String(d).padStart(2, '0')
const daysBetween = (a, b) => Math.round((new Date(b) - new Date(a)) / 86400000) + 1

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
  const btnRef  = useRef(null)
  const popRef  = useRef(null)

  const openPicker = () => {
    const r = btnRef.current.getBoundingClientRect()
    // Keep the 420px-wide popover on screen even when the trigger sits
    // near the right edge of the viewport.
    const left = Math.min(r.left, window.innerWidth - 436)
    setPos({ top: r.bottom + 8, left: Math.max(8, left) })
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
    setPendingFrom(from); setPendingTo(to)
    const base = to || from || fmtDate(new Date())
    let m = parseInt(base.slice(5, 7), 10) - 2   // one month before the "to" month
    let y = parseInt(base.slice(0, 4), 10)
    while (m < 0) { m += 12; y -= 1 }
    setViewY(y); setViewM(m)
  }, [open]) // eslint-disable-line

  // Mark days that have recorded GPS data (like the History page's picker)
  // with a small dot, across both visible months, for every selected vehicle.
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
    setViewM(m); setViewY(y)
  }

  const pick = iso => {
    if (!pendingFrom || (pendingFrom && pendingTo)) { setPendingFrom(iso); setPendingTo(null); return }
    // Second click -- commit right away, no separate Apply step needed.
    const f = iso < pendingFrom ? iso : pendingFrom
    const t = iso < pendingFrom ? pendingFrom : iso
    setPendingFrom(f); setPendingTo(t)
    onChange(f, t)
    setOpen(false)
  }

  const applyDates = (f, t) => { setPendingFrom(f); setPendingTo(t); onChange(f, t); setOpen(false) }
  const preset = (f, t) => applyDates(f, t)

  const todayIso = fmtDate(new Date())
  const rangeEnd = pendingTo || hover

  const renderMonth = (y, m) => {
    const startWeekday = new Date(y, m, 1).getDay()
    const daysInMonth  = new Date(y, m + 1, 0).getDate()
    const cells = Array(startWeekday).fill(null).concat(Array.from({ length: daysInMonth }, (_, i) => i + 1))
    return (
      <div style={{ flex:1 }}>
        <div style={{ textAlign:'center', fontSize:13.5, fontWeight:700, color:C.navy, marginBottom:12 }}>{MONTH_SHORT[m]} {y}</div>
        <div style={{ display:'grid', gridTemplateColumns:'repeat(7,1fr)', marginBottom:4 }}>
          {WEEKDAY_LABELS.map(w => <div key={w} style={{ textAlign:'center', fontSize:10.5, fontWeight:600, color:C.faint }}>{w}</div>)}
        </div>
        <div style={{ display:'grid', gridTemplateColumns:'repeat(7,1fr)' }}>
          {cells.map((d, i) => {
            if (d == null) return <div key={i} style={{ height:42 }}/>
            const iso      = isoOf(y, m, d)
            const isFuture = iso > todayIso
            const isStart  = iso === pendingFrom
            const isEnd    = iso === pendingTo
            const inRange  = pendingFrom && rangeEnd && iso > (pendingFrom < rangeEnd ? pendingFrom : rangeEnd) && iso < (pendingFrom < rangeEnd ? rangeEnd : pendingFrom)
            const isToday  = iso === todayIso
            const hasData  = availableDays.has(iso)
            return (
              <div key={i} style={{ position:'relative', height:42 }}
                onMouseEnter={() => !isFuture && setHover(iso)}>
                {(inRange || ((isStart || isEnd) && pendingFrom && rangeEnd)) && (
                  <div style={{ position:'absolute', top:5, bottom:5, left: isStart ? '50%' : 0, right: isEnd ? '50%' : 0, background:C.accentL }}/>
                )}
                <button disabled={isFuture} onClick={() => pick(iso)} title={hasData ? 'Data recorded' : undefined}
                  style={{
                    position:'relative', zIndex:1, width:'100%', height:'100%', display:'flex', flexDirection:'column', alignItems:'center', justifyContent:'flex-start', gap:3, paddingTop:3,
                    border:'none', cursor: isFuture ? 'default' : 'pointer', background:'transparent',
                  }}>
                  <span style={{
                    display:'flex', alignItems:'center', justifyContent:'center', width:28, height:28, borderRadius:'50%',
                    background: (isStart || isEnd) ? C.accent : 'transparent',
                    color: isFuture ? '#CBD5E1' : (isStart || isEnd) ? 'white' : C.navy,
                    fontWeight: (isStart || isEnd || isToday) ? 700 : 400, fontSize:13,
                    border: isToday && !isStart && !isEnd ? `1.5px solid ${C.accent}` : 'none',
                  }}>{d}</span>
                  <span style={{ width:6, height:6, borderRadius:'50%', background: hasData ? ((isStart || isEnd) ? 'white' : C.accent) : 'transparent' }}/>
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
      <button ref={btnRef} onClick={() => open ? setOpen(false) : openPicker()}
        style={{ display:'flex', alignItems:'center', gap:8, width:'100%', padding:'8px 10px', border:BORDER, borderRadius:8, background:'white', cursor:'pointer', fontSize:12, color:C.navy, fontWeight:600 }}>
        <Calendar size={13} color={C.muted}/>
        <span style={{ flex:1, textAlign:'left' }}>{from || '—'} <span style={{ color:C.faint, fontWeight:400 }}>→</span> {to || '—'}</span>
      </button>

      {open && createPortal(
        <div ref={popRef} onMouseLeave={() => setHover(null)}
          style={{ position:'fixed', top:pos.top, left:pos.left, background:'white', borderRadius:16, boxShadow:'0 16px 48px rgba(15,23,42,.22)', zIndex:9999, padding:'18px 20px 16px', width:420, maxHeight:'calc(100vh - 32px)', overflowY:'auto' }}>

          <div style={{ display:'flex', gap:8, marginBottom:16, flexWrap:'wrap' }}>
            {(() => {
              const today = new Date()
              const d = n => { const x = new Date(today); x.setDate(x.getDate() - n); return fmtDate(x) }
              const monthStart = new Date(today.getFullYear(), today.getMonth(), 1)
              const lastMonthStart = new Date(today.getFullYear(), today.getMonth() - 1, 1)
              const lastMonthEnd   = new Date(today.getFullYear(), today.getMonth(), 0)
              return [
                ['Today',      [d(0), d(0)]],
                ['Yesterday',  [d(1), d(1)]],
                ['Last 7 days',[d(6), d(0)]],
                ['Last 30 days',[d(29), d(0)]],
                ['This month', [fmtDate(monthStart), d(0)]],
                ['Last month', [fmtDate(lastMonthStart), fmtDate(lastMonthEnd)]],
              ]
            })().map(([label, [f, t]]) => (
              <button key={label} onClick={() => preset(f, t)}
                style={{ padding:'6px 10px', borderRadius:20, border:BORDER, background:C.bg, color:C.muted, fontSize:11, fontWeight:600, cursor:'pointer' }}>
                {label}
              </button>
            ))}
          </div>

          <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between', marginBottom:4 }}>
            <button onClick={() => shiftMonths(-1)} style={{ width:26, height:26, border:'none', background:'none', cursor:'pointer', display:'flex', alignItems:'center', justifyContent:'center', color:C.faint, borderRadius:8 }}>
              <ChevronLeft size={16}/>
            </button>
            <div style={{ fontSize:11.5, color:C.faint }}>{pendingFrom && !pendingTo ? 'Pick an end date' : pendingFrom && pendingTo ? daysBetween(pendingFrom, pendingTo) + ' days' : 'Pick a start date'}</div>
            <button onClick={() => shiftMonths(1)} style={{ width:26, height:26, border:'none', background:'none', cursor:'pointer', display:'flex', alignItems:'center', justifyContent:'center', color:C.faint, borderRadius:8 }}>
              <ChevronRight size={16}/>
            </button>
          </div>

          <div style={{ display:'flex', gap:18 }}>
            {renderMonth(viewY, viewM)}
            {renderMonth(nextY, nextM)}
          </div>

          <div style={{ display:'flex', alignItems:'center', justifyContent:'flex-end', marginTop:14, paddingTop:14, borderTop:BORDER }}>
            <button onClick={() => setOpen(false)} style={{ border:'none', background:'none', color:C.muted, fontSize:12.5, fontWeight:600, cursor:'pointer' }}>Close</button>
          </div>
        </div>,
        document.body
      )}
    </div>
  )
}

export default function Reports() {
  const { data: vehicles } = useApi(api.vehicles.list)

  const [dateFrom,  setDateFrom]  = useState('')
  const [dateTo,    setDateTo]    = useState('')
  const [reloadKey, setReloadKey] = useState(0)
  const [sidebarOpen, setSidebarOpen] = useState(true)

  const [loadingReport,  setLoadingReport]  = useState(false)
  const [tripsByVehicle, setTripsByVehicle] = useState({}) // imei -> trips[]

  // Default to the last 7 days on first load.
  useEffect(() => {
    if (!dateFrom && !dateTo) {
      const today = new Date()
      const from = new Date(today); from.setDate(from.getDate() - 6)
      setDateFrom(fmtDate(from)); setDateTo(fmtDate(today))
    }
  }, []) // eslint-disable-line

  const dates = useMemo(() => dateRangeList(dateFrom, dateTo), [dateFrom, dateTo])

  /* ── Fetch + reconstruct trips for every vehicle across the selected range ── */
  useEffect(() => {
    if (!vehicles.length || !dates.length) { setTripsByVehicle({}); return }
    let cancelled = false
    setLoadingReport(true)
    ;(async () => {
      const results = await Promise.all(vehicles.map(async v => {
        const dayLogs = await Promise.all(dates.map(d => api.vehicles.history(v.imei, d).catch(() => [])))
        const logs = dayLogs.flat().sort((a,b) => new Date(a.timestamp) - new Date(b.timestamp))
        return [v.vehicle_id, computeTrips(logs)]
      }))
      if (!cancelled) {
        setTripsByVehicle(Object.fromEntries(results))
        setLoadingReport(false)
      }
    })()
    return () => { cancelled = true }
  }, [vehicles, dates.join(','), reloadKey]) // eslint-disable-line

  /* ── Per-vehicle totals for the sidebar list + export ──────────── */
  const vehicleReport = useMemo(() => vehicles.map(v => {
    const trips = tripsByVehicle[v.vehicle_id] || []
    const distanceKm = Math.round(trips.reduce((a,t) => a + t.distanceKm, 0))
    return { vehicle_id: v.vehicle_id, imei: v.imei, name: v.name, plate: v.plate, trips: trips.length, distanceKm, distance: distanceKm + ' km' }
  }), [vehicles, tripsByVehicle])

  /* ── Search + fleet groups (same grouping Live Tracking uses) ──── */
  const [search, setSearch] = useState('')
  const [collapsedGroups, setCollapsedGroups] = useState(() => new Set())
  const toggleGroupCollapsed = name => setCollapsedGroups(prev => {
    const next = new Set(prev)
    next.has(name) ? next.delete(name) : next.add(name)
    return next
  })
  const [customGroups] = useState(() => loadCustomGroups())

  /* ── Vehicle selection ──────────────────────────────────────────── */
  const [selectedMapVehicles, setSelectedMapVehicles] = useState([])
  const didInitSelection = useRef(false)
  useEffect(() => {
    if (vehicles.length && !didInitSelection.current) {
      didInitSelection.current = true
      setSelectedMapVehicles(vehicles.map(v => v.vehicle_id))
    }
  }, [vehicles])
  const toggleMapVehicle   = id => setSelectedMapVehicles(p => p.includes(id) ? p.filter(x => x !== id) : [...p, id])
  const selectAllVehicles  = () => setSelectedMapVehicles(vehicles.map(v => v.vehicle_id))
  const clearVehicles      = () => setSelectedMapVehicles([])
  const isolateVehicle     = id => setSelectedMapVehicles([id])
  const [hoverRow, setHoverRow] = useState(null)
  const groupSelectState = members => {
    const n = members.filter(v => selectedMapVehicles.includes(v.vehicle_id)).length
    return { allSelected: n === members.length && members.length > 0, someSelected: n > 0 && n < members.length }
  }
  const toggleGroupVehicles = members => {
    const { allSelected } = groupSelectState(members)
    const ids = members.map(v => v.vehicle_id)
    setSelectedMapVehicles(prev => allSelected ? prev.filter(id => !ids.includes(id)) : [...new Set([...prev, ...ids])])
  }

  // Search-filtered vehicle list, then grouped into the fleet's own
  // groups/folders (first-seen order, "Ungrouped" always last) -- the
  // same arrangement Live Tracking's sidebar uses.
  const list = vehicles.filter(v => !search ||
    v.name?.toLowerCase().includes(search.toLowerCase()) ||
    v.plate?.toLowerCase().includes(search.toLowerCase()))
  const groupNames = (() => {
    const myGroups = restrictedGroups()
    const seen = []
    list.forEach(v => { const g = v.group || 'Ungrouped'; if (!seen.includes(g)) seen.push(g) })
    customGroups.forEach(g => { if (!seen.includes(g) && (!myGroups.length || myGroups.includes(g))) seen.push(g) })
    seen.sort((a,b) => a==='Ungrouped' ? 1 : b==='Ungrouped' ? -1 : a.localeCompare(b))
    return seen
  })()

  /* ── Map — same full-bleed sidebar + map layout and style as Live Tracking ── */
  const [mapsReady, setMapsReady] = useState(false)
  const mapRef        = useRef(null)
  const gmap           = useRef(null)
  const polylinesRef   = useRef({})
  const markersRef     = useRef([])
  const lastBoundsRef  = useRef(null)

  useEffect(() => {
    if (!mapRef.current || gmap.current) return
    let cancelled = false
    loadGoogleMaps().then(() => {
      if (cancelled || !mapRef.current) return
      gmap.current = new window.google.maps.Map(mapRef.current, {
        center: { lat:11.5564, lng:104.9282 }, zoom: 12,
        streetViewControl:false, fullscreenControl:false,
        mapTypeControl:true,
        mapTypeControlOptions: { position: window.google.maps.ControlPosition.TOP_LEFT, style: window.google.maps.MapTypeControlStyle.DROPDOWN_MENU },
        // Same declutter as Live Tracking's own map: hide Google's POI
        // pins and transit icons so they're never mistaken for route
        // markers, without recoloring the base map itself.
        styles: [
          { featureType: 'poi',     stylers: [{ visibility: 'off' }] },
          { featureType: 'transit', elementType: 'labels.icon', stylers: [{ visibility: 'off' }] },
        ],
      })
      setMapsReady(true)
    }).catch(err => console.error(err))
    return () => { cancelled = true }
  }, [])

  // Draw one polyline per trip, per selected vehicle, plus a start marker
  // (green dot) and an end marker (the same rotated arrow pin Live
  // Tracking uses, colored per vehicle) — every road the vehicle drove.
  useEffect(() => {
    if (!mapsReady || !gmap.current) return
    Object.values(polylinesRef.current).flat().forEach(pl => pl.setMap(null))
    polylinesRef.current = {}
    markersRef.current.forEach(m => m.setMap(null))
    markersRef.current = []
    const bounds = new window.google.maps.LatLngBounds()
    let any = false
    vehicles.forEach((v, idx) => {
      if (!selectedMapVehicles.includes(v.vehicle_id)) return
      const trips = tripsByVehicle[v.vehicle_id]
      if (!trips || !trips.length) return
      const color = vehicleColor(idx)
      const lines = []
      trips.forEach(trip => {
        const path = trip.points.map(p => ({ lat: parseFloat(p.latitude), lng: parseFloat(p.longitude) }))
        if (path.length < 2) return
        lines.push(new window.google.maps.Polyline({
          path, map: gmap.current, strokeColor: color, strokeOpacity: 0.85, strokeWeight: 4,
        }))
        path.forEach(pt => { bounds.extend(pt); any = true })
      })
      polylinesRef.current[v.vehicle_id] = lines

      const firstPt = trips[0].points[0]
      const lastTrip = trips[trips.length - 1]
      const lastPt = lastTrip.points[lastTrip.points.length - 1]
      if (firstPt) {
        markersRef.current.push(new window.google.maps.Marker({
          position: { lat: parseFloat(firstPt.latitude), lng: parseFloat(firstPt.longitude) },
          map: gmap.current, title: `${v.name} — route start`,
          icon: { path: window.google.maps.SymbolPath.CIRCLE, scale: 6, fillColor: C.green, fillOpacity: 1, strokeColor: 'white', strokeWeight: 2 },
        }))
      }
      if (lastPt) {
        markersRef.current.push(new window.google.maps.Marker({
          position: { lat: parseFloat(lastPt.latitude), lng: parseFloat(lastPt.longitude) },
          map: gmap.current, title: `${v.name} — route end`,
          icon: routeArrowIcon(color, parseFloat(lastPt.direction) || 0),
        }))
      }
    })
    lastBoundsRef.current = any ? bounds : null
    if (any) gmap.current.fitBounds(bounds)
  }, [tripsByVehicle, selectedMapVehicles, mapsReady, vehicles])

  const recenter = () => { if (lastBoundsRef.current) gmap.current.fitBounds(lastBoundsRef.current) }

  // Whether any of the currently selected vehicles actually have GPS
  // history in this date range, so a silent blank map doesn't look broken.
  const anyRouteData = selectedMapVehicles.some(id => (tripsByVehicle[id] || []).length > 0)

  return (
    <div style={{ position:'relative', width:'100%', height:'100%', fontFamily:"'Inter','Kantumruy Pro',system-ui,-apple-system,sans-serif", overflow:'hidden', display:'flex' }}>

      {/* ════════ SIDEBAR ════════ */}
      <div style={{ width: sidebarOpen ? 300 : 0, flexShrink:0, transition:'width .25s cubic-bezier(.4,0,.2,1)', overflow:'hidden', zIndex:20, boxShadow: sidebarOpen ? '2px 0 20px rgba(0,0,0,.07)' : 'none' }}>
        <div style={{ width:300, height:'100%', background:'white', display:'flex', flexDirection:'column', overflow:'hidden', borderRight:BORDER }}>

          <div style={{ padding:'18px 18px 14px', borderBottom:BORDER, flexShrink:0 }}>
            <div style={{ display:'flex', alignItems:'center', gap:8 }}>
              <div style={{ color:C.navy, fontSize:17, fontWeight:800 }}>Report Vehicle Route</div>
              {loadingReport && <Spinner size={15}/>}
            </div>
            <div style={{ color:C.muted, fontSize:12, marginTop:2 }}>Every road a vehicle has driven</div>
          </div>

          <div style={{ padding:'14px 18px', borderBottom:BORDER, flexShrink:0 }}>
            <div style={{ color:C.muted, fontSize:11, marginBottom:6, display:'flex', justifyContent:'space-between', alignItems:'center' }}>
              <span>Date range</span>
              <button onClick={() => setReloadKey(k => k+1)} title="Refresh"
                style={{ border:'none', background:'none', cursor:'pointer', color:C.muted, display:'flex', padding:0 }}>
                <RefreshCw size={12} style={{ animation: loadingReport ? 'kvh-spin .8s linear infinite' : 'none' }}/>
              </button>
            </div>
            <RangeDatePicker from={dateFrom} to={dateTo} onChange={(f,t) => { setDateFrom(f); setDateTo(t) }}
              imeis={selectedMapVehicles.map(id => (vehicles || []).find(v => v.vehicle_id === id)?.imei).filter(Boolean)} />
          </div>

          <div style={{ padding:'12px 18px 10px', flexShrink:0 }}>
            <div style={{ display:'flex', alignItems:'center', gap:8, background:C.bg, borderRadius:10, padding:'8px 11px', border:'1.5px solid '+C.border, marginBottom:10 }}>
              <Search size={13} color={C.faint}/>
              <input value={search} onChange={e=>setSearch(e.target.value)} placeholder="Search vehicle, plate…"
                style={{ flex:1, border:'none', outline:'none', fontSize:12.5, color:C.navy, background:'transparent' }}/>
              {search && <button onClick={()=>setSearch('')} style={{ background:'none', border:'none', cursor:'pointer', color:C.faint, display:'flex' }}><X size={11}/></button>}
            </div>
            <div style={{ display:'flex', justifyContent:'space-between', alignItems:'center' }}>
              <span style={{ color:C.navy, fontWeight:700, fontSize:12.5 }}>Vehicles</span>
              <div style={{ display:'flex', gap:10 }}>
                <span onClick={selectAllVehicles} style={{ color:C.accent, fontSize:11, fontWeight:600, cursor:'pointer' }}>All</span>
                <span onClick={clearVehicles} style={{ color:C.muted, fontSize:11, fontWeight:600, cursor:'pointer' }}>None</span>
              </div>
            </div>
          </div>

          <div style={{ flex:1, overflowY:'auto', padding:'0 10px 10px' }}>
            {list.length === 0 ? (
              <div style={{ textAlign:'center', padding:30, color:'#94A3B8', fontSize:12 }}>
                {search ? `No results for "${search}"` : 'No vehicles registered'}
              </div>
            ) : groupNames.map(gname => {
              const groupList = list.filter(v => (v.group || 'Ungrouped') === gname)
              if (groupList.length === 0 && !customGroups.includes(gname)) return null
              const collapsed = collapsedGroups.has(gname)
              const { allSelected, someSelected } = groupSelectState(groupList)
              return (
                <div key={gname} style={{ marginBottom:4 }}>
                  <div style={{ display:'flex', alignItems:'center', gap:6, padding:'8px 6px' }}>
                    <input type="checkbox" checked={allSelected} ref={el => { if (el) el.indeterminate = someSelected }}
                      onClick={e=>e.stopPropagation()} onChange={()=>toggleGroupVehicles(groupList)}
                      disabled={groupList.length===0}
                      title="Select/deselect every vehicle in this group"
                      style={{ width:14, height:14, cursor: groupList.length ? 'pointer' : 'default', accentColor:C.accent, flexShrink:0 }}/>
                    <div onClick={()=>toggleGroupCollapsed(gname)} style={{ display:'flex', alignItems:'center', gap:6, cursor:'pointer', userSelect:'none', flex:1, minWidth:0 }}>
                      {collapsed ? <ChevronRight size={13} color={C.muted}/> : <ChevronDown size={13} color={C.muted}/>}
                      <Layers size={12} color={C.muted}/>
                      <span style={{ fontSize:11.5, fontWeight:800, color:C.navy, overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' }}>{gname}</span>
                      <span style={{ fontSize:11, color:C.faint, flexShrink:0 }}>({groupList.length})</span>
                    </div>
                  </div>
                  {!collapsed && groupList.length === 0 && (
                    <div style={{ fontSize:11, color:C.faint, padding:'4px 10px 8px' }}>No vehicles yet</div>
                  )}
                  {!collapsed && groupList.map(v => {
                    const idx = vehicles.findIndex(x => x.vehicle_id === v.vehicle_id)
                    const checked = selectedMapVehicles.includes(v.vehicle_id)
                    const row = vehicleReport.find(r => r.vehicle_id === v.vehicle_id)
                    const hasData = (row?.trips || 0) > 0
                    return (
                      <label key={v.vehicle_id} style={{ display:'flex', alignItems:'center', gap:10, padding:'8px 10px', marginBottom:2, borderRadius:8, cursor:'pointer' }}
                        onMouseEnter={e => { e.currentTarget.style.background = C.bg; setHoverRow(v.vehicle_id) }}
                        onMouseLeave={e => { e.currentTarget.style.background = 'transparent'; setHoverRow(null) }}>
                        <input type="checkbox" checked={checked} onChange={() => toggleMapVehicle(v.vehicle_id)} style={{ cursor:'pointer' }} />
                        <span style={{ width:10, height:10, borderRadius:'50%', background: hasData ? vehicleColor(idx) : '#E2E8F0', flexShrink:0 }} />
                        <div style={{ flex:1, minWidth:0 }}>
                          <div style={{ color: hasData ? C.navy : C.faint, fontSize:12.5, fontWeight:600, overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' }}>
                            <Car size={11} color={hasData ? C.muted : C.faint} style={{ marginRight:5, verticalAlign:-1 }} />{v.name}
                          </div>
                          <div style={{ color:C.muted, fontSize:11 }}>{row?.distance || '0 km'} · {row?.trips || 0} trips</div>
                        </div>
                        {hoverRow === v.vehicle_id && hasData && (
                          <button type="button"
                            onClick={e => { e.preventDefault(); e.stopPropagation(); isolateVehicle(v.vehicle_id) }}
                            title="Show only this vehicle's route"
                            style={{ flexShrink:0, border:'none', background:C.accentL, color:C.accent, fontSize:10.5, fontWeight:700, borderRadius:6, padding:'4px 8px', cursor:'pointer' }}>
                            Only
                          </button>
                        )}
                      </label>
                    )
                  })}
                </div>
              )
            })}
          </div>

          <div style={{ padding:'12px 18px', borderTop:BORDER, flexShrink:0 }}>
            <Btn onClick={() => downloadXLSX('vehicle_route_report.xlsx',
              vehicleReport.filter(v => selectedMapVehicles.includes(v.vehicle_id))
                .map(v => [v.name, v.plate, dateFrom, dateTo, v.distance, v.trips]),
              ['Vehicle','Plate','Date From','Date To','Total Distance','Trips'])}
              style={{ width:'100%', justifyContent:'center' }}>
              <Download size={13} /> Export (Excel)
            </Btn>
          </div>
        </div>
      </div>

      {/* ════════ MAP ════════ */}
      <div style={{ flex:1, position:'relative', overflow:'hidden' }}>
        <div ref={mapRef} style={{ position:'absolute', inset:0 }}/>

        <button onClick={() => setSidebarOpen(p => !p)}
          style={{ position:'absolute', top:'50%', left:12, transform:'translateY(-50%)', zIndex:40, width:22, height:50, borderRadius:9, background:'white', border:BORDER, display:'flex', alignItems:'center', justifyContent:'center', cursor:'pointer', color:C.muted, boxShadow:'0 2px 10px rgba(0,0,0,.1)' }}>
          {sidebarOpen ? <ChevronLeft size={14}/> : <ChevronRight size={14}/>}
        </button>

        {mapsReady && anyRouteData && (
          <button onClick={recenter} title="Re-center on the selected routes"
            style={{ position:'absolute', top:14, right:14, zIndex:40, display:'flex', alignItems:'center', gap:6, padding:'8px 12px', borderRadius:9, background:'white', border:BORDER, cursor:'pointer', color:C.navy, fontSize:12, fontWeight:600, boxShadow:'0 2px 10px rgba(0,0,0,.1)' }}>
            <Locate size={13} color={C.accent}/> Re-center
          </button>
        )}

        {!mapsReady && (
          <div style={{ position:'absolute', inset:0, display:'flex', alignItems:'center', justifyContent:'center', color:C.muted, fontSize:13, background:'#F8FAFC' }}>
            Loading map…
          </div>
        )}

        {mapsReady && loadingReport && (
          <div style={{ position:'absolute', top:14, left:'50%', transform:'translateX(-50%)', zIndex:40, display:'flex', alignItems:'center', gap:8, background:'white', border:BORDER, borderRadius:20, padding:'8px 16px', fontSize:12, color:C.navy, fontWeight:600, boxShadow:'0 2px 10px rgba(0,0,0,.1)' }}>
            <Spinner size={13}/> Loading routes…
          </div>
        )}

        {mapsReady && !loadingReport && selectedMapVehicles.length === 0 && (
          <div style={{ position:'absolute', top:14, left:46, background:'white', border:BORDER, borderRadius:8, padding:'8px 12px', fontSize:12, color:C.muted, boxShadow:'0 2px 8px rgba(0,0,0,.08)' }}>
            Tick a vehicle on the left to see its route
          </div>
        )}
        {mapsReady && !loadingReport && selectedMapVehicles.length > 0 && !anyRouteData && (
          <div style={{ position:'absolute', top:14, left:46, right:14, background:'white', border:BORDER, borderRadius:8, padding:'10px 14px', fontSize:12.5, color:C.navy, boxShadow:'0 2px 8px rgba(0,0,0,.08)' }}>
            No GPS history found for the selected vehicle(s) in this date range — try a wider range.
          </div>
        )}
      </div>

      <style>{`@keyframes kvh-spin { to { transform: rotate(360deg) } }`}</style>
    </div>
  )
}
