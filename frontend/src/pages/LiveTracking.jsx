import { useState, useEffect, useRef, useCallback } from 'react'
import {
  Car, Navigation, Wifi, WifiOff, Battery, Gauge,
  MapPin, X, RefreshCw, Users, Search,
  ChevronLeft, ChevronRight, ChevronDown, User, Layers, Clock, AlertTriangle,
} from 'lucide-react'
import carIconUrl   from '../assets/vehicle-icons/car.png'
import motorIconUrl from '../assets/vehicle-icons/motor.png'
import { api } from '../api/client.js'
import { restrictedGroups, getCurrentUser } from '../lib/currentUser.js'
import { loadGoogleMaps } from '../lib/googleMapsLoader.js'
import { MarkerClusterer } from '@googlemaps/markerclusterer'
import { SuperClusterAlgorithm } from '@googlemaps/markerclusterer'

const T = {
  sidebarBg: '#FFFFFF',
  blue:      '#1B6BB5',
  blueD:     '#0F3460',
  blueL:     '#EFF6FF',
  green:     '#16A34A',
  greenL:    '#DCFCE7',
  amber:     '#D97706',
  amberL:    '#FEF3C7',
  grey:      '#94A3B8',
  greyL:     '#F1F5F9',
  red:       '#DC2626',
  navy:      '#0F172A',
  muted:     '#64748B',
  faint:     '#94A3B8',
  border:    '#E2E8F0',
  bg:        '#F8FAFC',
}

const STATUS = {
  moving:      { color:T.green, bg:T.greenL, dot:'#22C55E', label:'Moving'      },
  stopped:     { color:T.amber, bg:T.amberL, dot:'#F59E0B', label:'Stopped'     },
  stopped_long:{ color:T.red,   bg:'#FEE2E2', dot:'#EF4444', label:'Stopped 24h+' },
  offline:     { color:T.grey,  bg:T.greyL,  dot:'#CBD5E1', label:'Offline'     },
}
const st = s => STATUS[s] || STATUS.offline

// The single color-coded status key every part of this page uses for
// display. The backend's live_status is authoritative for all four tiers:
// green while actually moving, grey only for a vehicle that has never sent
// a single GPS fix, amber for a recent stop or a brief silence, escalating
// to red once that stop/silence has lasted 24h+ (both computed server-side
// in VehicleSerializer.get_live_status, from actual GPS freshness --
// falls back to the raw `status` field for any older API response that
// doesn't have live_status yet).
function dispStatus(v) {
  return v.live_status || v.status || 'offline'
}

// "Stopped 7s" / "Stopped 23m" / "Stopped 1h 12m" / "Stopped 2d 4h" — how
// long the vehicle has held its current status, from Vehicle.status_since.
// Real seconds under a minute (not a vague "<1m") so it visibly ticks up
// live, second by second, right after a vehicle stops.
function sinceLabel(iso) {
  if (!iso) return ''
  const ms = Date.now() - new Date(iso).getTime()
  if (!isFinite(ms) || ms < 0) return ''
  const secs = Math.floor(ms / 1000)
  if (secs < 60) return `${secs}s`
  const mins = Math.floor(secs / 60)
  if (mins < 60) return `${mins}m`
  const hrs = Math.floor(mins / 60)
  if (hrs < 24) return `${hrs}h ${mins % 60}m`
  const days = Math.floor(hrs / 24)
  return `${days}d ${hrs % 24}h`
}

function resetTimeLabel(date) {
  const time = date.toLocaleTimeString([], { hour:'numeric', minute:'2-digit' })
  const sameDay = date.toDateString() === new Date().toDateString()
  if (sameDay) return `Resets at ${time}`
  return `Resets at ${time}, ${date.toLocaleDateString([], { month:'short', day:'numeric' })}`
}

function countdownLabel(date) {
  const secs = Math.max(0, Math.round((date.getTime() - Date.now()) / 1000))
  if (secs <= 0) return 'any moment'
  const h = Math.floor(secs / 3600)
  const m = Math.floor((secs % 3600) / 60)
  const s = secs % 60
  if (h > 0) return `${h}h ${m}m ${s}s`
  if (m > 0) return `${m}m ${s}s`
  return `${s}s`
}

function animateMarker(marker, lat, lng, ms = 450) {
  const cur  = marker.getPosition()
  const from = { lat: cur.lat(), lng: cur.lng() }
  const t0   = performance.now()
  const ease = t => t < .5 ? 2*t*t : -1+(4-2*t)*t
  const step = now => {
    const p = Math.min((now-t0)/ms, 1)
    marker.setPosition({ lat: from.lat+(lat-from.lat)*ease(p), lng: from.lng+(lng-from.lng)*ease(p) })
    if (p < 1) requestAnimationFrame(step)
  }
  requestAnimationFrame(step)
}

// GPS noise: a parked device still reports a few meters of drift on every
// fix, which used to make the "stationary" pin visibly wobble left/right on
// every 5s sync. Below this radius, and only while not actually moving, we
// just keep showing the last displayed point instead of chasing the noise.
const JITTER_METERS = 15
function haversineMeters(lat1, lng1, lat2, lng2) {
  const R = 6371000, toRad = d => d * Math.PI / 180
  const dLat = toRad(lat2 - lat1), dLng = toRad(lng2 - lng1)
  const a = Math.sin(dLat/2)**2 + Math.cos(toRad(lat1))*Math.cos(toRad(lat2))*Math.sin(dLng/2)**2
  return 2 * R * Math.asin(Math.sqrt(a))
}

// Reverse geocoding: turns a vehicle's raw lat/lng into a short human
// address ("Street, City") using the same Google Maps JS API already
// loaded for the map, via its client-side Geocoder. Cached by a coarse
// (~11m) rounding of the coordinates so a stationary vehicle's tiny GPS
// jitter doesn't trigger a fresh lookup on every poll.
const geocodeCache = {}
function reverseGeocode(lat, lng, cb) {
  if (lat == null || lng == null || !window.google?.maps?.Geocoder) return
  const key = `${(+lat).toFixed(4)},${(+lng).toFixed(4)}`
  if (geocodeCache[key]) { cb(geocodeCache[key]); return }
  if (geocodeCache[key] === null) return // lookup already in flight / failed, don't hammer it
  geocodeCache[key] = null
  const geocoder = new window.google.maps.Geocoder()
  geocoder.geocode({ location: { lat: +lat, lng: +lng } }, (results, status) => {
    if (status === 'OK' && results?.[0]) {
      // Prefer a short, human result over the full formatted address --
      // skip the "plus code"/plain country-only results Google sometimes
      // returns first.
      const best = results.find(r => !/^[A-Z0-9]{4,}\+[A-Z0-9]{2,}/.test(r.formatted_address)) || results[0]
      geocodeCache[key] = best.formatted_address
      cb(best.formatted_address)
    } else {
      delete geocodeCache[key]
    }
  })
}

// Smooth navigation-arrow marker (the classic rounded "compass needle" /
// paper-plane look used by most GPS trackers), rotated to the vehicle's
// heading, colored by status with a white outline. `type` is accepted but
// unused -- no separate car/moto silhouette anymore, per feedback.
function mkIcon(status, course = 0, type = 'car') {
  const color = st(status).color
  const size  = status === 'moving' ? 26 : 20
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 24 24">
    <g transform="rotate(${course} 12 12)">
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

// Below this zoom level, individual floating labels are hidden since
// their pins are clustered together anyway.
const CLUSTER_LABEL_ZOOM = 12

// Zoomed-out cluster badge -- concentric teal rings with the count in the
// middle, matching the requested reference look. Used by MarkerClusterer
// in place of its (plain, unstyled) default bubble.
const clusterRenderer = {
  render({ count, position }) {
    const size = count < 10 ? 84 : count < 50 ? 104 : 124
    const c = '#0EA5B5'
    const rOuter = size/2 - 3, rMid = size/2 - 18, rCore = size/2 - 32
    // Native SVG SMIL <animate> tags, not CSS -- these keep animating even
    // though the icon is a plain data-URI image inside a Marker, not a DOM
    // overlay: the outer rings breathe outward and fade, the core stays put
    // and solid so the count stays readable. A slight per-ring delay keeps
    // it from reading as one flat blink.
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
      <circle cx="${size/2}" cy="${size/2}" r="${rOuter}" fill="${c}" fill-opacity="0.22">
        <animate attributeName="r" values="${rOuter};${rOuter+10};${rOuter}" dur="2.6s" repeatCount="indefinite"/>
        <animate attributeName="fill-opacity" values="0.22;0.04;0.22" dur="2.6s" repeatCount="indefinite"/>
      </circle>
      <circle cx="${size/2}" cy="${size/2}" r="${rMid}" fill="${c}" fill-opacity="0.4">
        <animate attributeName="r" values="${rMid};${rMid+8};${rMid}" dur="2.6s" begin="0.3s" repeatCount="indefinite"/>
        <animate attributeName="fill-opacity" values="0.4;0.15;0.4" dur="2.6s" begin="0.3s" repeatCount="indefinite"/>
      </circle>
      <circle cx="${size/2}" cy="${size/2}" r="${rCore}" fill="${c}" stroke="white" stroke-width="2.5">
        <animate attributeName="r" values="0;${rCore*1.15};${rCore}" dur="0.32s" fill="freeze"/>
        <animate attributeName="r" values="${rCore};${rCore*1.06};${rCore}" dur="2.6s" begin="0.32s" repeatCount="indefinite"/>
      </circle>
    </svg>`
    return new window.google.maps.Marker({
      position,
      icon: {
        url: 'data:image/svg+xml;charset=UTF-8,' + encodeURIComponent(svg),
        scaledSize: new window.google.maps.Size(size, size),
        anchor: new window.google.maps.Point(size / 2, size / 2),
      },
      label: { text: String(count), color: 'white', fontSize: '22px', fontWeight: '700' },
      zIndex: 1000 + count,
    })
  },
}

// HTML content for the on-map info bubble that floats above a vehicle's pin
// at all times — driver name, status, vehicle + plate, and live
// coordinates, right where the user is looking instead of only in the
// sidebar / bottom-right card. This is the *inner* card only; VehicleLabel
// (below) wraps it in a positioned, animated container with a pointer tail
// — it deliberately does NOT use google.maps.InfoWindow, whose fixed white
// chrome and oversized default close button can't be restyled away.
// Which custom icon represents each vehicle type. Only "Motor" gets the
// motorcycle silhouette — every other type (Car, and any custom type
// someone adds) falls back to the car silhouette. Rendered as a CSS mask
// so the status color still tints the shape, same as the old dot did.
function typeIconHtml(type, color) {
  const url = (type || '').toLowerCase() === 'motor' ? motorIconUrl : carIconUrl
  const mask = `-webkit-mask-image:url('${url}');mask-image:url('${url}');-webkit-mask-size:contain;mask-size:contain;-webkit-mask-repeat:no-repeat;mask-repeat:no-repeat;-webkit-mask-position:center;mask-position:center;`
  return `<span style="display:inline-block;width:13px;height:13px;background-color:${color};${mask}"></span>`
}

function mkInfoHtml(v) {
  const ds = dispStatus(v)
  const s = st(ds)
  // Only stopped/offline vehicles get a duration; a moving vehicle shows its
  // live speed instead — whichever is the one number that matters right now.
  const info = ds === 'moving'
    ? `${Math.round(v.speed || 0)} kph`
    : (sinceLabel(v.status_since) || s.label)
  // Compact single-line pill: plate(name) (speed/duration), colored by the
  // vehicle's current status -- the dot and the trailing number both pick
  // up the status color, so a glance at the map tells you moving (green)
  // from stopped (yellow) from stopped 24h+ (red) from offline (grey)
  // without opening the card.
  return `
      <div style="display:flex;align-items:center;gap:6px;white-space:nowrap">
        <span class="${ds==='moving'?'kvh-dot-live':''}" style="display:flex;align-items:center;justify-content:center;border-radius:50%;flex-shrink:0;line-height:0">${typeIconHtml(v.type, s.dot)}</span>
        <span style="font-size:12px;font-weight:800;color:#0F172A;letter-spacing:-.1px">${v.plate || ''}</span>
        ${v.owner && v.owner !== 'Unassigned' ? `<span style="font-size:11px;font-weight:600;color:#475569">${v.owner}</span>` : ''}
        <span style="font-size:11.5px;font-weight:800;color:${s.color}">(${info})</span>
      </div>
  `
}

// Custom floating label overlay — replaces google.maps.InfoWindow so we get
// full control of the look (rounded card, drop shadow, pointer tail, no
// default close button) and smooth animated repositioning as the vehicle
// moves. Built lazily since google.maps.OverlayView only exists once the
// Maps JS API has loaded.
let VehicleLabelClass = null
function getVehicleLabelClass() {
  if (VehicleLabelClass) return VehicleLabelClass
  class VehicleLabel extends window.google.maps.OverlayView {
    constructor(map, position, html, color) {
      super()
      this.position = position
      this.div   = null   // positioned wrapper (no visual style)
      this.card  = null   // persistent .kvh-bubble element — created once,
                           // so its entrance animation plays only on first
                           // fix for this vehicle, not on every data refresh
      this.html  = html
      this.color = color || '#1B6BB5'
      this.setMap(map)
    }
    onAdd() {
      const div = document.createElement('div')
      div.style.position = 'absolute'
      // No transition by default — draw() fires on every map pan/zoom too
      // (Maps calls it whenever the projection changes), and animating that
      // makes the bubble visibly lag behind the pin while dragging the map.
      // Position only eases when update() hands it a genuinely new GPS fix.
      div.style.transition = 'none'
      div.style.zIndex = '45'

      const card = document.createElement('div')
      card.className = 'kvh-bubble'
      card.innerHTML = this.html
      div.appendChild(card)

      // Solid, color-matched line (with a white halo so it reads against any
      // map imagery) from the bubble down to its real pin, plus a small dot
      // right at the pin — only shown once this label has been lifted above
      // a neighboring one (see setLift). Makes it unmistakable which pin a
      // stacked label belongs to.
      const connector = document.createElement('div')
      connector.style.position = 'absolute'
      connector.style.width = '3px'
      connector.style.borderRadius = '2px'
      connector.style.background = this.color
      connector.style.boxShadow = '0 0 0 1.5px rgba(255,255,255,.95)'
      connector.style.pointerEvents = 'none'
      connector.style.zIndex = '44'
      connector.style.display = 'none'

      const anchorDot = document.createElement('div')
      anchorDot.style.position = 'absolute'
      anchorDot.style.width = '9px'
      anchorDot.style.height = '9px'
      anchorDot.style.borderRadius = '50%'
      anchorDot.style.background = this.color
      anchorDot.style.border = '2px solid white'
      anchorDot.style.boxShadow = '0 1px 4px rgba(0,0,0,.35)'
      anchorDot.style.pointerEvents = 'none'
      anchorDot.style.zIndex = '44'
      anchorDot.style.display = 'none'

      this.div       = div
      this.card      = card
      this.connector = connector
      this.anchorDot = anchorDot
      this.lift      = 0
      this.applyTransform()
      this.getPanes().floatPane.appendChild(connector)
      this.getPanes().floatPane.appendChild(anchorDot)
      this.getPanes().floatPane.appendChild(div)
      this.draw()
    }
    applyTransform() {
      if (!this.div) return
      this.div.style.transform = `translate(-50%, calc(-100% - ${15 + this.lift}px))`
    }
    draw() {
      if (!this.div) return
      const proj = this.getProjection()
      if (!proj) return
      const pt = proj.fromLatLngToDivPixel(new window.google.maps.LatLng(this.position))
      if (!pt) return
      this.div.style.left = pt.x + 'px'
      this.div.style.top = pt.y + 'px'
      if (this.div) this.div.style.display = this.visible === false ? 'none' : ''
      const showStack = this.lift > 6 && this.visible !== false
      if (this.connector) {
        this.connector.style.left = pt.x + 'px'
        this.connector.style.transform = 'translateX(-50%)'
        if (showStack) {
          this.connector.style.display = 'block'
          this.connector.style.top = (pt.y - 15 - this.lift) + 'px'
          this.connector.style.height = (this.lift + 10) + 'px'
        } else {
          this.connector.style.display = 'none'
        }
      }
      if (this.anchorDot) {
        this.anchorDot.style.left = pt.x + 'px'
        this.anchorDot.style.top  = pt.y + 'px'
        this.anchorDot.style.transform = 'translate(-50%, -50%)'
        this.anchorDot.style.display = showStack ? 'block' : 'none'
      }
    }
    // Raises this label `px` above its normal spot (stacking it clear of a
    // neighboring label at the same screen position) and grows the dashed
    // connector down to the real pin to match.
    setLift(px) {
      if (this.lift === px) return
      this.lift = px
      this.applyTransform()
      this.draw()
    }
    update(position, html) {
      this.position = position
      if (this.card) this.card.innerHTML = html
      if (this.div) {
        this.div.style.transition = 'left .45s cubic-bezier(.4,0,.2,1), top .45s cubic-bezier(.4,0,.2,1)'
        clearTimeout(this._transTimer)
        this._transTimer = setTimeout(() => { if (this.div) this.div.style.transition = 'none' }, 480)
      }
      this.draw()
    }
    // Lightweight text-only refresh for the once-a-second "stopped Xs" tick
    // -- unlike update(), doesn't touch position or restart the move
    // transition, since nothing but the duration text actually changed.
    retext(html) {
      if (this.card) this.card.innerHTML = html
    }
    // Show/hide the floating bubble without destroying it -- used by the
    // sidebar's per-vehicle checkboxes so unchecked vehicles keep their map
    // pin but stop cluttering the map with a label.
    setVisible(visible) {
      this.visible = visible
      this.draw()
    }
    onRemove() {
      clearTimeout(this._transTimer)
      if (this.div?.parentNode) this.div.parentNode.removeChild(this.div)
      if (this.connector?.parentNode) this.connector.parentNode.removeChild(this.connector)
      if (this.anchorDot?.parentNode) this.anchorDot.parentNode.removeChild(this.anchorDot)
      this.div = null
      this.card = null
      this.connector = null
      this.anchorDot = null
    }
  }
  VehicleLabelClass = VehicleLabel
  return VehicleLabelClass
}

// Pulsing green ring behind a moving vehicle — a google.maps.Circle whose
// radius/opacity we animate manually (CSS keyframes don't apply to Maps'
// canvas-rendered overlays like they did to Leaflet's DOM-based markers).
function makePulse(map, lat, lng) {
  const circle = new window.google.maps.Circle({
    map, center: { lat, lng }, radius: 15,
    fillColor: '#16A34A', fillOpacity: 0.22, strokeOpacity: 0, clickable: false, zIndex: 1,
  })
  const t0 = performance.now()
  const DUR = 1800
  let raf
  const tick = now => {
    const p = ((now - t0) % DUR) / DUR
    circle.setRadius(15 + p * 55)
    circle.setOptions({ fillOpacity: 0.22 * (1 - p) })
    raf = requestAnimationFrame(tick)
  }
  raf = requestAnimationFrame(tick)
  return {
    setCenter: (lat, lng) => circle.setCenter({ lat, lng }),
    stop: () => { cancelAnimationFrame(raf); circle.setMap(null) },
  }
}

export default function LiveTracking() {
  const [vehicles, setVehicles] = useState([])
  const [selected, setSelected] = useState(null)
  // Reverse-geocoded address for whichever vehicle is selected -- re-looked
  // up only when its (rounded) position actually changes, not on every 5s
  // poll, to keep from spamming the Geocoder API.
  const [selAddress, setSelAddress] = useState('')
  useEffect(() => {
    if (!selected?.lat || !selected?.lng || parseFloat(selected.lat) === 0) {
      setSelAddress('')
      return
    }
    reverseGeocode(selected.lat, selected.lng, addr => setSelAddress(addr))
  }, [selected?.imei, selected?.vehicle_id, selected?.lat && (+selected.lat).toFixed(4), selected?.lng && (+selected.lng).toFixed(4)])
  const [search,   setSearch]   = useState('')
  const [filter,   setFilter]   = useState('all')
  const [loading,  setLoading]  = useState(true)
  const [open,     setOpen]     = useState(true)
  const [lastSync, setLastSync] = useState(null)
  const [limitAlert, setLimitAlert] = useState(null)
  const [mapReady, setMapReady] = useState(false)
  // Current map zoom -- below CLUSTER_LABEL_ZOOM, individual vehicle
  // labels/pulses are suppressed since their pins are clustered together
  // anyway (a stack of 31 floating labels over one cluster bubble would
  // just be noise).
  const [zoomLevel, setZoomLevel] = useState(13)
  const zoomLevelRef = useRef(13)
  useEffect(() => {
    zoomLevelRef.current = zoomLevel
    Object.keys(infoWins.current).forEach(imei => {
      infoWins.current[imei]?.setVisible(zoomLevel >= CLUSTER_LABEL_ZOOM && !hiddenLabelsRef.current.has(imei) && !prevGrouped.current.has(imei))
    })
  }, [zoomLevel])
  // Which vehicles' pins + floating map labels are checked "on" in the
  // sidebar (Traccar-style multi-select) -- unchecking a vehicle removes
  // its marker from the map entirely, not just its label. Empty set means
  // "show everything", so a fresh session looks exactly as before.
  // hiddenLabels is a Set keyed by vehicle imei -- but a vehicle with no GPS
  // device attached has no imei (null/''), so every such vehicle would share
  // the SAME key and toggling one would silently toggle all of them. Devices
  // with a real imei still use it (markers are keyed by it elsewhere); only
  // the no-device case falls back to the vehicle's own unique vehicle_id.
  const labelKey = v => v.imei || `vid-${v.vehicle_id}`
  // Which vehicles' checkboxes are shown is remembered per logged-in user
  // (not just per browser), so switching staff accounts on the same PC
  // doesn't inherit someone else's selection.
  const hiddenLabelsStorageKey = () => {
    const u = getCurrentUser()
    return `kvh_hidden_labels_${u?.username || 'guest'}`
  }
  const [hiddenLabels, setHiddenLabels] = useState(() => {
    try {
      const saved = localStorage.getItem(hiddenLabelsStorageKey())
      return saved ? new Set(JSON.parse(saved)) : new Set()
    } catch { return new Set() }
  })
  const hiddenLabelsRef = useRef(hiddenLabels)
  useEffect(() => {
    hiddenLabelsRef.current = hiddenLabels
    try { localStorage.setItem(hiddenLabelsStorageKey(), JSON.stringify([...hiddenLabels])) } catch {}
    Object.keys(infoWins.current).forEach(imei => {
      infoWins.current[imei]?.setVisible(zoomLevelRef.current >= CLUSTER_LABEL_ZOOM && !hiddenLabels.has(imei) && !prevGrouped.current.has(imei))
    })
    // Pull a just-hidden vehicle's pin off the map (and out of clustering),
    // and put a just-unhidden one back. addMarker/removeMarker are both
    // no-ops if the marker's already in the state they're asked for, so
    // this is safe to run on every toggle without tracking extra state.
    Object.keys(markers.current).forEach(imei => {
      if (hiddenLabels.has(imei)) clusterer.current?.removeMarker(markers.current[imei])
      else clusterer.current?.addMarker(markers.current[imei])
    })
  }, [hiddenLabels])
  const toggleLabel = (imei) => {
    setHiddenLabels(prev => {
      const next = new Set(prev)
      if (next.has(imei)) next.delete(imei); else next.add(imei)
      return next
    })
  }
  // Fleet groups/folders (Vehicle.group) collapsed in the sidebar -- empty
  // set means every group starts expanded.
  const [collapsedGroups, setCollapsedGroups] = useState(() => new Set())
  const toggleGroupCollapsed = (name) => {
    setCollapsedGroups(prev => {
      const next = new Set(prev)
      if (next.has(name)) next.delete(name); else next.add(name)
      return next
    })
  }
  // Empty groups/folders created ahead of assigning any vehicle to them --
  // kept client-side since Vehicle.group is just a free-text field with no
  // backing "Group" table of its own. Merged into groupNames below so a
  // freshly-created group shows up (with a 0 count) even before any
  // vehicle is moved into it.
  const [customGroups, setCustomGroups] = useState(() => {
    try { return JSON.parse(localStorage.getItem('kvh_custom_groups') || '[]') } catch { return [] }
  })
  useEffect(() => {
    try { localStorage.setItem('kvh_custom_groups', JSON.stringify(customGroups)) } catch {}
  }, [customGroups])
  // Create/rename/delete all go through one styled modal (groupModal) in
  // place of window.prompt()/window.confirm() -- those native dialogs look
  // like a browser/OS alert (literally showing the site's raw IP), not
  // part of the app.
  const [groupModal, setGroupModal] = useState(null) // { mode:'create'|'rename'|'delete', oldName?, name? }
  const [groupModalInput, setGroupModalInput] = useState('')
  const [groupModalBusy, setGroupModalBusy] = useState(false)
  const closeGroupModal = () => { if (!groupModalBusy) { setGroupModal(null); setGroupModalInput('') } }
  const createGroup = () => { setGroupModalInput(''); setGroupModal({ mode:'create' }) }
  const renameGroup = (oldName) => { setGroupModalInput(oldName); setGroupModal({ mode:'rename', oldName }) }
  const deleteGroup = (name) => { if (name !== 'Ungrouped') setGroupModal({ mode:'delete', name }) }
  // Rename every vehicle currently in `oldName` to `newName` (and update the
  // custom-groups bookkeeping), via the same update endpoint the Vehicles
  // page edit form already uses -- no new backend route needed.
  const confirmGroupModal = async () => {
    if (!groupModal) return
    const name = groupModalInput.trim()
    setGroupModalBusy(true)
    try {
      if (groupModal.mode === 'create') {
        if (name) setCustomGroups(prev => prev.includes(name) ? prev : [...prev, name])
      } else if (groupModal.mode === 'rename') {
        const { oldName } = groupModal
        if (name && name !== oldName) {
          const members = vehicles.filter(v => (v.group || 'Ungrouped') === oldName)
          await Promise.all(members.map(v => api.vehicles.update(v.imei || v.vehicle_id, { group: name })))
          setVehicles(prev => prev.map(v => (v.group || 'Ungrouped') === oldName ? { ...v, group: name } : v))
          setCustomGroups(prev => prev.map(g => g === oldName ? name : g))
        }
      } else if (groupModal.mode === 'delete') {
        const { name: delName } = groupModal
        const members = vehicles.filter(v => (v.group || 'Ungrouped') === delName)
        await Promise.all(members.map(v => api.vehicles.update(v.imei || v.vehicle_id, { group: 'Ungrouped' })))
        setVehicles(prev => prev.map(v => (v.group || 'Ungrouped') === delName ? { ...v, group: 'Ungrouped' } : v))
        setCustomGroups(prev => prev.filter(g => g !== delName))
      }
      setGroupModal(null)
      setGroupModalInput('')
    } finally {
      setGroupModalBusy(false)
    }
  }
  // Group-header "select all" checkbox -- shows/hides every member's map
  // label at once; indeterminate while the group is mixed.
  const [openGroupMenu, setOpenGroupMenu] = useState(null)
  const groupLabelState = (members) => {
    const keys = members.map(v => labelKey(v))
    const hiddenCount = keys.filter(id => hiddenLabels.has(id)).length
    return { allHidden: hiddenCount === keys.length && keys.length > 0, someHidden: hiddenCount > 0 && hiddenCount < keys.length }
  }
  const toggleGroupLabels = (members) => {
    const keys = members.map(v => labelKey(v))
    const { allHidden } = groupLabelState(members)
    setHiddenLabels(prev => {
      const next = new Set(prev)
      keys.forEach(id => { if (allHidden) next.delete(id); else next.add(id) })
      return next
    })
  }
  // Ticks once a second so every on-screen "stopped Xs"/"moving Xs" duration
  // visibly counts up in real time, independent of the 5s data-poll cycle.
  const [tick, setTick] = useState(0)
  useEffect(() => {
    const id = setInterval(() => setTick(t => t + 1), 1000)
    return () => clearInterval(id)
  }, [])

  const mapRef     = useRef(null)
  const gmap       = useRef(null)
  const markers    = useRef({})
  const pulses     = useRef({})
  const infoWins   = useRef({})   // one VehicleLabel overlay per vehicle, always visible
  const trailLines = useRef({})   // one forward-only route polyline per currently-moving vehicle
  const trailPoints = useRef({})  // accumulated live points per vehicle, keyed by imei
  const seededTrails = useRef(new Set()) // imeis whose trail has already had its recent-history head-start fetched, so a moving vehicle's trail is visible immediately on page load (not just built up live from scratch) without re-fetching on every 5s poll
  const clusterer   = useRef(null) // MarkerClusterer instance -- owns show/hide of every vehicle marker
  const prevGrouped = useRef(new Set()) // imeis that were folded into a cluster badge as of the last redraw -- used to animate a vehicle "dropping out" the moment it un-clusters
  const vehiclesRef = useRef([])  // latest fleet data, read from map event listeners/timers
  useEffect(() => { vehiclesRef.current = vehicles }, [vehicles])

  // Re-stamp every floating label's text once a second so a stopped/offline
  // vehicle's "Xs"/"Xm" duration visibly ticks up live, without waiting for
  // the next 5s GPS poll and without re-animating the pin's position.
  useEffect(() => {
    vehiclesRef.current.forEach(v => {
      const win = infoWins.current[v.imei]
      if (win) win.retext(mkInfoHtml(v))
    })
  }, [tick])

  // Route trail: every vehicle gets its own trail automatically the instant
  // it's moving -- no click needed, so it's already there the moment you
  // open the app. It starts EMPTY the moment a vehicle starts moving (no
  // earlier history) and is built up live, point by point, in syncMarkers
  // as fresh GPS fixes arrive. The instant that vehicle stops, its trail is
  // removed, so the next time it moves it starts a clean new line rather
  // than reusing an old route.

  // When two or more vehicles are close enough together on screen that their
  // always-on labels would collide, don't hide anyone's info — stack the
  // labels instead, each one lifted clear of the last, so every vehicle's
  // real details stay visible no matter how far you zoom out. A dashed
  // line ties a lifted label back down to its actual pin.
  const declutterLabels = useCallback(() => {
    const entries = Object.entries(infoWins.current)
    if (entries.length === 0) return
    const proj = entries[0][1]?.getProjection?.()
    if (!proj) return

    const pts = entries.map(([imei, label]) => {
      const v = vehiclesRef.current.find(v => v.imei === imei)
      if (!v || !v.lat || parseFloat(v.lat) === 0) return null
      const p = proj.fromLatLngToDivPixel(new window.google.maps.LatLng(parseFloat(v.lat), parseFloat(v.lng)))
      return p ? { imei, v, x: p.x, y: p.y } : null
    }).filter(Boolean)

    // Union-find: group any vehicles whose pins are within CLUSTER_PX of
    // each other on screen (chains through intermediate members too).
    const CLUSTER_PX = 70
    const parent = {}
    pts.forEach(p => { parent[p.imei] = p.imei })
    const find  = id => parent[id] === id ? id : (parent[id] = find(parent[id]))
    const union = (a, b) => { const ra = find(a), rb = find(b); if (ra !== rb) parent[ra] = rb }
    for (let i = 0; i < pts.length; i++) {
      for (let j = i + 1; j < pts.length; j++) {
        if (Math.hypot(pts[i].x - pts[j].x, pts[i].y - pts[j].y) < CLUSTER_PX) union(pts[i].imei, pts[j].imei)
      }
    }
    const groups = {}
    pts.forEach(p => { const r = find(p.imei); (groups[r] = groups[r] || []).push(p) })

    // Roughly one bubble's height + a small gap — enough vertical room
    // that a stacked label clears the one below it.
    const LIFT_STEP = 58
    Object.values(groups).forEach(members => {
      // Stable order (by imei) so stacking order doesn't flicker between refreshes
      members.sort((a, b) => a.imei.localeCompare(b.imei))
      members.forEach((m, i) => infoWins.current[m.imei]?.setLift(i * LIFT_STEP))
    })
  }, [])
  // Remember the user's last map-type choice (satellite vs roadmap) per
  // browser, and default to satellite on first visit. Wrapped in try/catch
  // since localStorage can throw or be unavailable in some contexts.
  const [sat, setSat] = useState(() => {
    try {
      const saved = localStorage.getItem('kvh_map_sat')
      return saved === null ? true : saved === '1'
    } catch { return true }
  })
  const toggleSat = () => {
    setSat(s => {
      const next = !s
      try { localStorage.setItem('kvh_map_sat', next ? '1' : '0') } catch {}
      return next
    })
  }

  const fetch = useCallback(async () => {
    try {
      const d = await api.vehicles.list()
      setVehicles(d); setLastSync(new Date()); setLoading(false); setLimitAlert(null); return d
    } catch (err) {
      setLoading(false)
      // A 429 from the per-user request-limit throttle reads like
      // "Request was throttled. Expected available in 3600 seconds." --
      // surface that here instead of just failing live tracking silently,
      // since this page polls every 5s and is usually the first thing a
      // limited user notices breaking. Turn the "seconds left" into an
      // actual reset time/date so it reads like "Resets at 12:00 AM"
      // instead of a countdown of raw seconds.
      const msg = err?.message || ''
      if (/throttled/i.test(msg)) {
        const m = msg.match(/available in (\d+) second/i)
        setLimitAlert(m ? new Date(Date.now() + Number(m[1]) * 1000) : true)
      }
      return []
    }
  }, [])

  const syncMarkers = useCallback((data) => {
    if (!gmap.current || !window.google?.maps) return
    data.forEach(v => {
      const rawLat = parseFloat(v.lat||0), rawLng = parseFloat(v.lng||0)
      if (!rawLat && !rawLng) return
      const isMoving = dispStatus(v) === 'moving'

      // Smooth out GPS jitter while stationary: only adopt the new fix if
      // it's actually moving, or it moved more than the noise floor.
      let lat = rawLat, lng = rawLng
      const existing = markers.current[v.imei]
      if (existing && !isMoving) {
        const cur = existing.getPosition()
        const movedMeters = haversineMeters(cur.lat(), cur.lng(), rawLat, rawLng)
        if (movedMeters < JITTER_METERS) { lat = cur.lat(); lng = cur.lng() }
      }

      // Route trail: automatic for every moving vehicle, no selection
      // needed. Start a fresh line the first time a vehicle is seen moving
      // this session; feed it live points while moving (skipping
      // near-identical fixes so it doesn't fill up with overlapping
      // points). It deliberately stays on the map once the vehicle stops
      // -- showing where it drove, not just where it's driving right now
      // -- and only disappears on a page refresh/reload, which naturally
      // clears all of this in-memory state. If it starts moving again
      // later in the same session, new points keep extending this same
      // line rather than starting a disconnected new one.
      if (isMoving) {
        if (!trailLines.current[v.imei]) {
          const color = st(dispStatus(v)).color
          trailLines.current[v.imei] = new window.google.maps.Polyline({
            path: [], map: gmap.current,
            strokeColor: color, strokeOpacity: 0.9, strokeWeight: 4,
            icons: [{ icon: { path: window.google.maps.SymbolPath.FORWARD_CLOSED_ARROW, scale: 4, strokeColor: color }, offset: '100%' }],
          })
          trailPoints.current[v.imei] = []
          // Give the trail a head start from its last ~15 minutes of real
          // fixes, so a vehicle that was already moving before this page
          // was opened shows its recent path right away instead of a blank
          // line that only grows from this moment forward.
          if (!seededTrails.current.has(v.imei)) {
            seededTrails.current.add(v.imei)
            api.vehicles.recentTrack(v.imei).then(logs => {
              if (!trailLines.current[v.imei] || !Array.isArray(logs) || logs.length === 0) return
              const seedPts = logs.map(l => ({ lat: parseFloat(l.latitude), lng: parseFloat(l.longitude) }))
              trailPoints.current[v.imei] = [...seedPts, ...trailPoints.current[v.imei]]
              trailLines.current[v.imei].setPath(trailPoints.current[v.imei])
            }).catch(() => {})
          }
        }
        const pts = trailPoints.current[v.imei]
        const last = pts[pts.length - 1]
        if (!last || haversineMeters(last.lat, last.lng, lat, lng) >= 5) {
          pts.push({ lat, lng })
          trailLines.current[v.imei].setPath(pts)
        }
      }

      const icon = mkIcon(dispStatus(v), v.course||0, v.type)
      if (markers.current[v.imei]) {
        animateMarker(markers.current[v.imei], lat, lng)
        markers.current[v.imei].setIcon(icon)
      } else {
        // No `map` here -- the clusterer owns showing/hiding this marker
        // (individually when zoomed in, folded into a cluster badge when
        // zoomed out) via clusterer.addMarker() below.
        const m = new window.google.maps.Marker({ position:{lat,lng}, icon, title:v.name })
        m.__imei = v.imei
        m.addListener('click', ()=>{
          const cur = markers.current[v.imei].getPosition()
          setSelected(v)
          gmap.current.panTo({ lat: cur.lat(), lng: cur.lng() })
          gmap.current.setZoom(18)
        })
        markers.current[v.imei] = m
        if (!hiddenLabelsRef.current.has(v.imei)) clusterer.current?.addMarker(m)

        // Custom floating label, shown automatically as soon as the marker
        // exists — no click needed — gliding smoothly with the pin.
        const LabelCls = getVehicleLabelClass()
        infoWins.current[v.imei] = new LabelCls(gmap.current, { lat, lng }, mkInfoHtml(v), st(dispStatus(v)).color)
        infoWins.current[v.imei].setVisible(zoomLevelRef.current >= CLUSTER_LABEL_ZOOM && !hiddenLabelsRef.current.has(v.imei) && !prevGrouped.current.has(v.imei))
      }
      // Keep the always-visible label in sync with live position/data
      if (infoWins.current[v.imei]) {
        infoWins.current[v.imei].update({ lat, lng }, mkInfoHtml(v))
        infoWins.current[v.imei].setVisible(zoomLevelRef.current >= CLUSTER_LABEL_ZOOM && !hiddenLabelsRef.current.has(v.imei) && !prevGrouped.current.has(v.imei))
      }
      if (isMoving) {
        if (pulses.current[v.imei]) pulses.current[v.imei].setCenter(lat,lng)
        else pulses.current[v.imei] = makePulse(gmap.current, lat, lng)
      } else if (!isMoving && pulses.current[v.imei]) {
        pulses.current[v.imei].stop(); delete pulses.current[v.imei]
      }
    })
  }, [])

  const initMap = useCallback(() => {
    if (!mapRef.current || gmap.current || !window.google?.maps) return
    const map = new window.google.maps.Map(mapRef.current, {
      center: { lat:11.5564, lng:104.9282 }, zoom: 13,
      streetViewControl: false, mapTypeControl: false, fullscreenControl: false,
      // Stops Google's own default highlight (a colored building-footprint
      // overlay) from appearing whenever a click lands near a POI/building
      // underneath one of our vehicle markers. That highlight has no public
      // API to dismiss it -- it only clears when the user clicks elsewhere
      // on the map -- so closing our own vehicle detail panel can never
      // close it. Disabling clickable icons here stops it from ever
      // triggering in the first place.
      clickableIcons: false,
      // Hide Google's own point-of-interest pins (hospitals, shops,
      // landmarks, transit stops) -- those are base-map clutter that's
      // easy to mistake for one of our own vehicle markers, especially
      // the red ones.
      styles: [
        { featureType: 'poi',     stylers: [{ visibility: 'off' }] },
        { featureType: 'transit', elementType: 'labels.icon', stylers: [{ visibility: 'off' }] },
      ],
    })
    gmap.current = map
    clusterer.current = new MarkerClusterer({ map, markers: [], renderer: clusterRenderer, algorithm: new SuperClusterAlgorithm({ radius: 90, maxZoom: 14 }) })
    // When zooming in splits a cluster badge back into its individual
    // vehicles, give each newly-revealed marker a quick "drop" motion so
    // it reads as popping out of the group instead of just appearing.
    clusterer.current.addListener('clusteringend', (mc) => {
      const nowGrouped = new Set()
      mc.clusters.forEach(c => {
        if (c.count > 1) c.markers.forEach(m => { if (m.__imei) nowGrouped.add(m.__imei) })
      })
      let dropIndex = 0
      prevGrouped.current.forEach(imei => {
        if (!nowGrouped.has(imei)) {
          const m = markers.current[imei]
          if (m && window.google?.maps?.Animation) {
            const delay = dropIndex * 80
            dropIndex++
            setTimeout(() => {
              if (markers.current[imei] !== m) return
              m.setAnimation(window.google.maps.Animation.DROP)
              setTimeout(() => { if (markers.current[imei] === m) m.setAnimation(null) }, 700)
            }, delay)
          }
        }
      })
      prevGrouped.current = nowGrouped
      Object.keys(infoWins.current).forEach(imei => {
        infoWins.current[imei]?.setVisible(zoomLevelRef.current >= CLUSTER_LABEL_ZOOM && !hiddenLabelsRef.current.has(imei) && !nowGrouped.has(imei))
      })
    })
    map.addListener('zoom_changed', () => setZoomLevel(map.getZoom()))
    setZoomLevel(map.getZoom())
    setMapReady(true)
  }, [])

  useEffect(()=>{
    let cancelled = false
    loadGoogleMaps().then(()=>{ if(!cancelled) initMap() }).catch(err=>console.error(err))
    return ()=>{ cancelled = true }
  }, [initMap])
  useEffect(()=>{
    if (!gmap.current) return
    const id = gmap.current.addListener('idle', () => setTimeout(declutterLabels, 30))
    return () => id.remove()
  }, [mapReady, declutterLabels])
  useEffect(()=>{
    if (!mapReady) return
    syncMarkers(vehicles)
    setTimeout(declutterLabels, 60)
  }, [mapReady, vehicles, declutterLabels])
  // Map type: satellite/hybrid toggle button
  useEffect(()=>{
    if(!gmap.current) return
    gmap.current.setMapTypeId(sat?'hybrid':'roadmap')
  },[sat,mapReady])
  useEffect(()=>{
    if(!selected) return
    const f=vehicles.find(v=>v.vehicle_id===selected.vehicle_id)
    if(f) setSelected(f)
  },[vehicles])
  useEffect(()=>{
    fetch()
    const id=setInterval(async()=>{const d=await fetch();syncMarkers(d);setTimeout(declutterLabels,60)},5000)
    return()=>clearInterval(id)
  },[fetch,syncMarkers,declutterLabels])

  const focus = v => {
    // Nothing to show or pan to for a vehicle with no GPS fix yet -- opening
    // its detail panel would just read "Waiting for GPS signal..." with a
    // blank map, so clicking one of these in the list does nothing.
    if (!v.lat || parseFloat(v.lat) === 0) return
    setSelected(v)
    // Selecting a vehicle always shows it on the map too, even if it was
    // previously unchecked -- selecting and hiding shouldn't fight each
    // other.
    setHiddenLabels(prev => { if (!prev.has(labelKey(v))) return prev; const next = new Set(prev); next.delete(labelKey(v)); return next })
    if(gmap.current){
      gmap.current.panTo({ lat:parseFloat(v.lat), lng:parseFloat(v.lng) })
      gmap.current.setZoom(18)
    }
  }

  // Deselecting a vehicle (closing its detail panel, or clicking its
  // already-selected row again) also hides it from the map -- tying
  // "closed" and "hidden" together the way the sidebar checkbox does.
  const deselect = v => {
    setSelected(null)
    if (v) setHiddenLabels(prev => { if (prev.has(labelKey(v))) return prev; const next = new Set(prev); next.add(labelKey(v)); return next })
  }

  // Zoom/pan to frame every vehicle that currently has a GPS fix, so the
  // whole fleet is visible in one glance instead of hunting around the map.
  const fitAll = () => {
    if (!gmap.current || !window.google?.maps) return
    const withFix = vehicles.filter(v => v.lat && parseFloat(v.lat) !== 0)
    if (withFix.length === 0) return
    if (withFix.length === 1) {
      gmap.current.panTo({ lat:parseFloat(withFix[0].lat), lng:parseFloat(withFix[0].lng) })
      gmap.current.setZoom(18)
      return
    }
    const bounds = new window.google.maps.LatLngBounds()
    withFix.forEach(v => bounds.extend({ lat:parseFloat(v.lat), lng:parseFloat(v.lng) }))
    gmap.current.fitBounds(bounds, { top:60, right:60, bottom:60, left:open?60:60 })
  }

  const list        = vehicles.filter(v=>(filter==='all'||dispStatus(v)===filter)&&(!search||v.name?.toLowerCase().includes(search.toLowerCase())||v.plate?.toLowerCase().includes(search.toLowerCase())||v.owner?.toLowerCase().includes(search.toLowerCase())))
  // Fleet groups/folders, in first-seen order with "Ungrouped" always last
  // so a fleet that hasn't set up custom groups yet looks unchanged.
  const groupNames = (() => {
    const myGroups = restrictedGroups()
    const seen = []
    list.forEach(v => { const g = v.group || 'Ungrouped'; if (!seen.includes(g)) seen.push(g) })
    // Include empty custom groups too (not yet carrying any vehicle) so a
    // freshly-created group stays visible until something is assigned to it --
    // but only ones this user is actually allowed to see, if they're restricted.
    customGroups.forEach(g => { if (!seen.includes(g) && (!myGroups.length || myGroups.includes(g))) seen.push(g) })
    seen.sort((a,b) => a==='Ungrouped' ? 1 : b==='Ungrouped' ? -1 : a.localeCompare(b))
    return seen
  })()
  const moving      = vehicles.filter(v=>dispStatus(v)==='moving').length
  const stopped     = vehicles.filter(v=>dispStatus(v)==='stopped').length
  const stoppedLong = vehicles.filter(v=>dispStatus(v)==='stopped_long').length
  const offline     = vehicles.filter(v=>dispStatus(v)==='offline').length

  // One vehicle-list row — shared by the flat list (a status filter is
  // active) and the grouped view (Moving/Stopped/Offline sections, shown
  // when filter is "All" so a busy fleet is easier to scan at a glance).
  // "YYYY-MM-DD HH:MM:SS" in the browser's local time -- sv-SE's locale
  // formatting happens to produce exactly that layout.
  const rowTimestamp = iso => iso ? new Date(iso).toLocaleString('sv-SE') : ''

  const renderRow = v => {
    const ds   = dispStatus(v)
    const s    = st(ds)
    const isSel= selected?.vehicle_id != null && selected.vehicle_id === v.vehicle_id
    const hasFix = v.lat && parseFloat(v.lat) !== 0
    return (
      <div key={v.imei}
        className={isSel?'':'kvh-vrow'}
        onClick={()=>{ if (!isSel) focus(v) }}
        style={{ display:'flex', alignItems:'center', gap:10, padding:'10px 10px', marginBottom:3, borderRadius:10, cursor: hasFix ? 'pointer' : 'default',
          background: isSel ? T.blueL : 'white',
          border:     isSel ? `1.5px solid ${T.blue}` : '1.5px solid '+T.border,
        }}>

        {/* Show/hide this vehicle on the map entirely -- both its pin and
            its floating label -- to declutter the map on request. */}
        <input
          type="checkbox"
          checked={!hiddenLabels.has(labelKey(v))}
          onClick={e => e.stopPropagation()}
          onChange={() => hiddenLabels.has(labelKey(v)) ? focus(v) : deselect(v)}
          title="Show on map"
          style={{ flexShrink:0, width:16, height:16, cursor:'pointer', accentColor:T.blue }}
        />

        {/* Plate(name) + last-update timestamp */}
        <div style={{ flex:1, minWidth:0 }}>
          <div style={{ fontWeight:700, fontSize:13.5, color:T.navy, overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' }}>
            {v.plate}
            {v.owner && v.owner !== 'Unassigned' && <span style={{ fontWeight:500, color:T.muted }}> · {v.owner}</span>}
          </div>
          <div style={{ fontSize:10.5, color:T.faint, marginTop:2 }}>
            {rowTimestamp(v.last_update) || 'No GPS signal'}
          </div>
        </div>

        {/* Speed + status dot (color-coded, no text label) */}
        <div style={{ display:'flex', alignItems:'center', gap:6, flexShrink:0 }}>
          <span style={{ fontSize:12.5, fontWeight:700, color:T.muted }}>{Math.round(v.speed||0)} kph</span>
          <span style={{ width:9, height:9, borderRadius:'50%', background:s.dot, display:'inline-block', flexShrink:0 }} title={s.label}/>
        </div>

      </div>
    )
  }

  return (
    <div style={{ position:'relative', width:'100%', height:'100%', fontFamily:"'Inter','Kantumruy Pro',system-ui,-apple-system,sans-serif", overflow:'hidden', display:'flex' }}>
      <style>{`
        @keyframes kvhP    { 0%{transform:scale(.4);opacity:.8} 100%{transform:scale(2.6);opacity:0} }
        @keyframes kvhSpin { to{transform:rotate(360deg)} }
        @keyframes kvhSlide{ from{opacity:0;transform:translateY(10px)} to{opacity:1;transform:none} }
        .kvh-sc::-webkit-scrollbar{width:3px}
        .kvh-sc::-webkit-scrollbar-thumb{background:#CBD5E1;border-radius:3px}
        .kvh-vrow:hover{ background:#F8FAFC !important; border-color:#E2E8F0 !important; transform:translateY(-1px); box-shadow:0 4px 14px rgba(15,23,42,.08) !important; }
        .kvh-vrow{ transition:all .15s ease; }

        /* Floating vehicle label (VehicleLabel overlay) — bouncy entrance,
           no Google chrome, a soft shadow + dashed divider, and a small
           pointer tail aimed straight at the pin below it. */
        @keyframes kvhBubbleIn {
          0%   { opacity:0; transform:scale(.7) translateY(8px); }
          55%  { opacity:1; transform:scale(1.06) translateY(-3px); }
          80%  { transform:scale(.98) translateY(0); }
          100% { opacity:1; transform:scale(1) translateY(0); }
        }
        @keyframes kvhDotLive {
          0%,100% { box-shadow:0 0 0 0 rgba(34,197,94,.5); }
          50%     { box-shadow:0 0 0 4px rgba(34,197,94,0); }
        }
        .kvh-bubble {
          position:relative;
          font-family:'Inter','Kantumruy Pro',system-ui,-apple-system,sans-serif;
          min-width:128px;
          background:#fff;
          border-radius:10px;
          padding:7px 9px 6px;
          border:1px solid rgba(226,232,240,.9);
          box-shadow:0 10px 28px rgba(15,23,42,.16), 0 2px 6px rgba(15,23,42,.07);
          animation:kvhBubbleIn .38s cubic-bezier(.34,1.56,.64,1);
          cursor:default;
        }
        .kvh-bubble::after{
          content:'';
          position:absolute; left:50%; bottom:-6px;
          width:11px; height:11px; margin-left:-5.5px;
          background:#fff;
          border-right:1px solid rgba(226,232,240,.9);
          border-bottom:1px solid rgba(226,232,240,.9);
          transform:rotate(45deg);
          border-radius:0 0 2px 0;
        }
        .kvh-dot-live{ animation:kvhDotLive 1.6s ease-out infinite; }
      `}</style>

      {/* Your account hit its API request limit -- live tracking can't
          refresh until it resets. Shown here (not just a toast) because
          this is the page where that becomes obvious first. */}
      {limitAlert && (
        <div style={{
          position:'absolute', top:16, left:'50%', transform:'translateX(-50%)', zIndex:100,
          display:'flex', alignItems:'center', gap:10, maxWidth:480,
          background:'#FEF2F2', border:'1.5px solid #FCA5A5', color:'#991B1B',
          borderRadius:12, padding:'11px 16px', fontSize:13, fontWeight:600,
          boxShadow:'0 10px 28px rgba(15,23,42,.16)',
        }}>
          <AlertTriangle size={17} style={{ flexShrink:0 }} />
          <span style={{ flex:1 }}>
            Request limit reached — live tracking is paused.
            {limitAlert instanceof Date && (
              <>
                {' '}Back in <strong>{countdownLabel(limitAlert)}</strong>
                {' '}<span style={{ opacity:.75, fontWeight:500 }}>({resetTimeLabel(limitAlert)})</span>
              </>
            )}
          </span>
          <button onClick={() => setLimitAlert(null)}
            style={{ background:'none', border:'none', cursor:'pointer', color:'#991B1B', display:'flex', flexShrink:0, padding:2 }}>
            <X size={15} />
          </button>
        </div>
      )}

      {/* ════════════════════════════════════════════════════
          SIDEBAR
      ════════════════════════════════════════════════════ */}
      <div style={{ width:open?300:0, flexShrink:0, transition:'width .28s cubic-bezier(.4,0,.2,1)', overflow:'hidden', zIndex:20, boxShadow:open?'2px 0 20px rgba(0,0,0,.07)':'' }}>
        <div style={{ width:300, height:'100%', background:'white', display:'flex', flexDirection:'column', overflow:'hidden', borderRight:'1px solid '+T.border }}>

          {/* ── Status stat pills ────────────────────────── */}
          <div style={{ padding:'16px 18px 14px', borderBottom:'1px solid '+T.border, flexShrink:0 }}>
            <div style={{ display:'grid', gridTemplateColumns:'repeat(4,1fr)', gap:6 }}>
              {[
                ['MOVING',  moving,      T.green, T.greenL, '#BBF7D0', 'moving'      ],
                ['STOPPED', stopped,     T.amber, T.amberL, '#FDE68A', 'stopped'     ],
                ['24H+',    stoppedLong, T.red,   '#FEE2E2', '#FECACA','stopped_long'],
                ['OFFLINE', offline,     T.grey,  T.greyL,  '#E2E8F0', 'offline'     ],
              ].map(([l,v,c,bg,bd,id])=>(
                <button key={l} onClick={()=>setFilter(filter===id?'all':id)}
                  style={{ borderRadius:10, padding:'10px 4px', textAlign:'center', border:`1.5px solid ${filter===id?c:bd}`, cursor:'pointer', background:filter===id?c:bg, transition:'all .15s' }}>
                  <div style={{ fontWeight:800, fontSize:18, lineHeight:1, color:filter===id?'white':c }}>{v}</div>
                  <div style={{ fontSize:8.5, color:filter===id?'rgba(255,255,255,.75)':T.muted, marginTop:4, fontWeight:700, letterSpacing:.3 }}>{l}</div>
                </button>
              ))}
            </div>
          </div>

          {/* ── Search + filter tabs ──────────────────────── */}
          <div style={{ padding:'12px 14px 10px', flexShrink:0 }}>
            <div style={{ display:'flex', alignItems:'center', gap:8, background:T.bg, borderRadius:10, padding:'9px 12px', border:'1.5px solid '+T.border, marginBottom:10 }}>
              <Search size={14} color={T.faint}/>
              <input value={search} onChange={e=>setSearch(e.target.value)} placeholder="Search driver, vehicle, plate…"
                style={{ flex:1, border:'none', outline:'none', fontSize:13, color:T.navy, background:'transparent' }}/>
              {search && <button onClick={()=>setSearch('')} style={{ background:'none', border:'none', cursor:'pointer', color:T.faint, display:'flex' }}><X size={12}/></button>}
            </div>
            <div style={{ display:'flex', background:T.bg, borderRadius:9, padding:3, border:'1px solid '+T.border }}>
              {[['all','All'],['moving','Moving'],['stopped','Stopped'],['stopped_long','24h+'],['offline','Offline']].map(([id,l])=>(
                <button key={id} onClick={()=>setFilter(id)}
                  style={{ flex:1, padding:'6px 3px', borderRadius:7, border:'none', cursor:'pointer', fontSize:11, fontWeight:filter===id?700:400, background:filter===id?T.navy:'transparent', color:filter===id?'white':T.muted, transition:'all .15s', whiteSpace:'nowrap', boxShadow:filter===id?'0 1px 4px rgba(0,0,0,.15)':'none' }}>
                  {l}
                </button>
              ))}
            </div>
          </div>

          {/* Divider */}
          <div style={{ height:1, background:T.border, flexShrink:0 }}/>

          {/* Label row */}
          <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between', padding:'10px 18px 6px', flexShrink:0 }}>
            <span style={{ fontSize:10, fontWeight:700, color:T.faint, letterSpacing:1, textTransform:'uppercase' }}>Vehicles</span>
            <div style={{ display:'flex', alignItems:'center', gap:10 }}>
              <span style={{ fontSize:11, color:T.faint }}>{list.length} shown</span>
              <button onClick={createGroup} title="Create group"
                style={{ display:'flex', alignItems:'center', gap:4, border:'none', background:'none', cursor:'pointer', color:T.blue, fontSize:11, fontWeight:700, padding:0 }}>
                <Layers size={13}/>+
              </button>
            </div>
          </div>

          {/* ── Vehicle list ─────────────────────────────── */}
          <div className="kvh-sc" style={{ flex:1, overflowY:'auto', padding:'2px 10px 10px' }}>
            {loading && vehicles.length === 0 ? (
              [0,1,2,3].map(i=>(
                <div key={i} style={{ display:'flex', gap:10, padding:'12px 10px', marginBottom:4, borderRadius:10, background:T.bg, border:'1px solid '+T.border }}>
                  <div style={{ width:42, height:42, borderRadius:12, background:'#E2E8F0', flexShrink:0 }}/>
                  <div style={{ flex:1 }}>
                    <div style={{ height:13, background:'#E2E8F0', borderRadius:5, marginBottom:8 }}/>
                    <div style={{ height:10, background:'#F1F5F9', borderRadius:5, width:'55%' }}/>
                  </div>
                </div>
              ))
            ) : list.length === 0 ? (
              <div style={{ textAlign:'center', padding:'36px 16px' }}>
                <User size={32} color="#CBD5E1" style={{ margin:'0 auto 10px' }}/>
                <div style={{ fontSize:13, color:T.faint }}>{search?`No results for "${search}"`:'No vehicles found'}</div>
              </div>
            ) : (
              groupNames.map(gname => {
                const groupList = list.filter(v => (v.group || 'Ungrouped') === gname)
                if (groupList.length === 0 && !customGroups.includes(gname)) return null
                const collapsed = collapsedGroups.has(gname)
                const { allHidden, someHidden } = groupLabelState(groupList)
                return (
                  <div key={gname} style={{ marginBottom:6 }}>
                    {/* Fleet group/folder header -- click to collapse/expand */}
                    <div style={{ display:'flex', alignItems:'center', gap:6, padding:'8px 6px', borderRadius:8, position:'relative' }}>
                      <input type="checkbox" checked={!allHidden} ref={el => { if (el) el.indeterminate = someHidden }}
                        onClick={e=>e.stopPropagation()} onChange={()=>toggleGroupLabels(groupList)}
                        disabled={groupList.length===0}
                        title="Show/hide all labels in this group"
                        style={{ width:14, height:14, cursor: groupList.length ? 'pointer' : 'default', accentColor:T.blue, flexShrink:0 }}/>
                      <div onClick={()=>toggleGroupCollapsed(gname)} style={{ display:'flex', alignItems:'center', gap:6, cursor:'pointer', userSelect:'none', flex:1, minWidth:0 }}>
                        {collapsed ? <ChevronRight size={13} color={T.muted}/> : <ChevronDown size={13} color={T.muted}/>}
                        <Layers size={12} color={T.muted}/>
                        <span style={{ fontSize:11.5, fontWeight:800, color:T.navy, overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' }}>{gname}</span>
                        <span style={{ fontSize:11, color:T.faint, flexShrink:0 }}>({groupList.length})</span>
                      </div>
                      <button onClick={e=>{e.stopPropagation(); setOpenGroupMenu(openGroupMenu===gname?null:gname)}}
                        style={{ border:'none', background:'none', cursor:'pointer', color:T.faint, padding:'2px 4px', flexShrink:0 }}>⋮</button>
                      {openGroupMenu===gname && (
                        <div onClick={e=>e.stopPropagation()}
                          style={{ position:'absolute', top:'100%', right:4, zIndex:20, background:'white', border:'1px solid '+T.border, borderRadius:8, boxShadow:'0 4px 16px rgba(0,0,0,.12)', overflow:'hidden', minWidth:120 }}>
                          <button onClick={()=>{renameGroup(gname); setOpenGroupMenu(null)}}
                            style={{ display:'block', width:'100%', textAlign:'left', padding:'8px 12px', border:'none', background:'none', cursor:'pointer', fontSize:12, color:T.navy }}>Rename</button>
                          {gname !== 'Ungrouped' && (
                            <button onClick={()=>{deleteGroup(gname); setOpenGroupMenu(null)}}
                              style={{ display:'block', width:'100%', textAlign:'left', padding:'8px 12px', border:'none', background:'none', cursor:'pointer', fontSize:12, color:T.red }}>Delete</button>
                          )}
                        </div>
                      )}
                    </div>
                    {!collapsed && groupList.length === 0 && (
                      <div style={{ fontSize:11, color:T.faint, padding:'4px 10px 8px' }}>No vehicles yet</div>
                    )}
                    {!collapsed && groupList.length > 0 && groupList.map(renderRow)}
                  </div>
                )
              })
            )}
          </div>

          {/* ── Footer ───────────────────────────────────── */}
          <div style={{ padding:'12px 16px', borderTop:'1px solid '+T.border, display:'flex', alignItems:'center', justifyContent:'space-between', flexShrink:0, background:T.bg }}>
            <div style={{ display:'flex', alignItems:'center', gap:6 }}>
              <div style={{ width:7, height:7, borderRadius:'50%', background:T.green }}/>
              <span style={{ color:T.faint, fontSize:11 }}>Auto-sync every 5s</span>
            </div>
            <button onClick={()=>fetch()}
              style={{ display:'flex', alignItems:'center', gap:5, padding:'6px 14px', background:T.navy, border:'none', borderRadius:9, cursor:'pointer', color:'white', fontSize:12, fontWeight:700 }}>
              <RefreshCw size={11}/> Sync
            </button>
          </div>
        </div>
      </div>

      {/* ════════════════════════════════════════════════════
          MAP
      ════════════════════════════════════════════════════ */}
      <div style={{ flex:1, position:'relative', overflow:'hidden' }}>
        <div ref={mapRef} style={{ position:'absolute', inset:0 }}/>

        {/* Sidebar toggle */}
        <button onClick={()=>setOpen(p=>!p)}
          style={{ position:'absolute', top:'50%', left:12, transform:'translateY(-50%)', zIndex:40, width:22, height:50, borderRadius:9, background:'white', border:'1px solid '+T.border, display:'flex', alignItems:'center', justifyContent:'center', cursor:'pointer', color:T.muted, boxShadow:'0 2px 10px rgba(0,0,0,.1)' }}>
          {open ? <ChevronLeft size={14}/> : <ChevronRight size={14}/>}
        </button>

        {/* ── Map toolbar: satellite toggle + fit-all-vehicles ──── */}
        {mapReady && (
          <div style={{ position:'absolute', left:16, bottom:20, zIndex:40, display:'flex', flexDirection:'column', gap:8 }}>
            <button onClick={toggleSat} title={sat?'Satellite view on':'Switch to satellite view'}
              style={{ width:42, height:42, borderRadius:10, border:'none', background:sat?T.blue:'white', color:sat?'white':T.navy, boxShadow:'0 2px 10px rgba(0,0,0,.18)', display:'flex', alignItems:'center', justifyContent:'center', cursor:'pointer', transition:'transform .15s' }}
              onMouseEnter={e=>e.currentTarget.style.transform='scale(1.06)'} onMouseLeave={e=>e.currentTarget.style.transform='scale(1)'}>
              <Layers size={17}/>
            </button>
            <button onClick={fitAll} title="Fit all vehicles in view"
              style={{ width:42, height:42, borderRadius:10, border:'none', background:'white', color:T.navy, boxShadow:'0 2px 10px rgba(0,0,0,.18)', display:'flex', alignItems:'center', justifyContent:'center', cursor:'pointer', transition:'transform .15s' }}
              onMouseEnter={e=>e.currentTarget.style.transform='scale(1.06)'} onMouseLeave={e=>e.currentTarget.style.transform='scale(1)'}>
              <Navigation size={16}/>
            </button>
          </div>
        )}

        {/* ── Selected vehicle dispatch ticket ─────────────────── */}
        {selected && (() => {
          const selDs = dispStatus(selected)
          const s = st(selDs)
          const hasDriver = selected.owner && selected.owner !== 'Unassigned'
          const hasFix = selected.lat && parseFloat(selected.lat) !== 0
          return (
            <div style={{ position:'absolute', bottom:20, right:20, zIndex:40, width:324, maxWidth:'calc(100vw - 360px)', animation:'kvhSlide .22s ease' }}>
              <div style={{ background:'white', borderRadius:14, overflow:'hidden', boxShadow:'0 10px 36px rgba(15,23,42,.18)', display:'flex' }}>

                {/* Status spine — the one accent this card spends its
                    boldness on. It runs the full height and is the only
                    place status color appears as a block, rather than
                    tinting every section separately. */}
                <div style={{ width:5, flexShrink:0, background:s.color }}/>

                <div style={{ flex:1, minWidth:0, padding:'16px 18px' }}>

                  {/* Identity row */}
                  <div style={{ display:'flex', alignItems:'flex-start', gap:11 }}>
                    <div style={{ width:38, height:38, borderRadius:10, background:T.bg, display:'flex', alignItems:'center', justifyContent:'center', flexShrink:0, fontSize:13, fontWeight:800, color:T.navy }}>
                      {hasDriver
                        ? selected.owner.trim().split(' ').map(w=>w[0]).slice(0,2).join('').toUpperCase()
                        : <Car size={18} color={T.navy}/>
                      }
                    </div>
                    <div style={{ flex:1, minWidth:0 }}>
                      <div style={{ color:T.navy, fontWeight:800, fontSize:15.5, letterSpacing:-.1, overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' }}>
                        {hasDriver ? selected.owner : 'No driver assigned'}
                      </div>
                      <div style={{ color:T.muted, fontSize:12, marginTop:1, overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' }}>
                        {selected.name} · {selected.plate}
                      </div>
                    </div>
                    <button onClick={()=>deselect(selected)}
                      style={{ width:26, height:26, borderRadius:7, background:'none', border:'none', display:'flex', alignItems:'center', justifyContent:'center', cursor:'pointer', color:T.faint, flexShrink:0, marginTop:-2, marginRight:-4 }}>
                      <X size={15}/>
                    </button>
                  </div>

                  {/* Speed — the hero number, baseline-set against the
                      status word so the two read as one sentence rather
                      than a separate tinted box. */}
                  <div style={{ display:'flex', alignItems:'baseline', gap:7, marginTop:14 }}>
                    <Gauge size={15} color={s.color} style={{ marginBottom:3 }}/>
                    <span style={{ fontSize:34, fontWeight:800, color:T.navy, lineHeight:1, fontVariantNumeric:'tabular-nums' }}>{Math.round(selected.speed||0)}</span>
                    <span style={{ fontSize:13, color:T.muted }}>km/h</span>
                    <span style={{ marginLeft:'auto', fontSize:12.5, fontWeight:700, color:s.color }}>
                      {s.label}{selDs !== 'moving' && sinceLabel(selected.status_since) ? ' · ' + sinceLabel(selected.status_since) : ''}
                    </span>
                  </div>

                  <div style={{ height:1, background:T.border, margin:'14px 0' }}/>

                  {/* Battery + signal — one inline line, not two boxes */}
                  <div style={{ display:'flex', alignItems:'center', gap:14 }}>
                    <div style={{ display:'flex', alignItems:'center', gap:6 }}>
                      <Battery size={14} color={selected.battery!=null && selected.battery<20?T.red:T.muted}/>
                      <span style={{ fontSize:13.5, fontWeight:700, color:selected.battery==null?T.faint:selected.battery<20?T.red:T.navy, fontVariantNumeric:'tabular-nums' }}>{selected.battery==null ? '—' : `${selected.battery}%`}</span>
                    </div>
                    <div style={{ width:1, height:14, background:T.border }}/>
                    <div style={{ display:'flex', alignItems:'center', gap:6 }}>
                      <Wifi size={14} color={T.muted}/>
                      <div style={{ display:'flex', gap:2 }}>
                        {[1,2,3,4].map(i=>(
                          <div key={i} style={{ width:3, height:3+i*1.8, borderRadius:1, background:i<=(selected.signal||0)?T.blue:T.border, alignSelf:'flex-end' }}/>
                        ))}
                      </div>
                      <span style={{ fontSize:12, color:T.muted }}>{selected.signal==null ? '—' : `${selected.signal}/4`}</span>
                    </div>
                  </div>

                  <div style={{ height:1, background:T.border, margin:'14px 0' }}/>

                  {/* Address / time — a quiet two-line list, not boxed
                      cards with uppercase eyebrows. */}
                  {hasFix ? (
                    <div style={{ display:'flex', flexDirection:'column', gap:9 }}>
                      <div onClick={()=>window.open(`https://www.google.com/maps/search/?api=1&query=${selected.lat},${selected.lng}`, '_blank', 'noopener')}
                        title="Open in Google Maps"
                        style={{ display:'flex', alignItems:'flex-start', gap:9, cursor:'pointer' }}>
                        <MapPin size={14} color={T.muted} style={{ marginTop:1.5, flexShrink:0 }}/>
                        <span style={{ fontSize:12.5, color:T.navy, lineHeight:1.35 }}>
                          {selAddress || `${Number(selected.lat).toFixed(6)}, ${Number(selected.lng).toFixed(6)}`}
                        </span>
                      </div>
                      <div style={{ display:'flex', alignItems:'center', gap:9 }}>
                        <Clock size={14} color={T.muted} style={{ flexShrink:0 }}/>
                        <span style={{ fontSize:12.5, color:T.muted }}>
                          GPS: {selected.last_update ? new Date(selected.last_update).toLocaleString() : '—'}
                          {/* Ticks up live (via the same 1s `tick` that drives the status
                              duration) so this reads as "9m ago" and keeps counting even
                              between 5s data polls -- instead of looking frozen whenever
                              the vehicle's last real GPS fix is a few minutes old. */}
                          {selected.last_update && sinceLabel(selected.last_update) && (
                            <span style={{ color:T.faint }}> &middot; {sinceLabel(selected.last_update)} ago</span>
                          )}
                        </span>
                      </div>
                      {/* When the tracker last contacted the server at all. A
                          parked tracker stays connected without sending new GPS
                          fixes, so this is what shows the device is alive. */}
                      {selected.last_seen && (
                        <div style={{ display:'flex', alignItems:'center', gap:9 }}>
                          <Wifi size={14} color={T.muted} style={{ flexShrink:0 }}/>
                          <span style={{ fontSize:12.5, color:T.muted }}>
                            Device: {new Date(selected.last_seen).toLocaleString()}
                            {sinceLabel(selected.last_seen) && (
                              <span style={{ color:T.faint }}> &middot; {sinceLabel(selected.last_seen)} ago</span>
                            )}
                          </span>
                        </div>
                      )}
                    </div>
                  ) : (
                    <div style={{ display:'flex', alignItems:'center', gap:9 }}>
                      <WifiOff size={14} color={T.amber}/>
                      <span style={{ fontSize:12.5, color:T.amber, fontWeight:600 }}>Waiting for GPS signal…</span>
                    </div>
                  )}
                </div>
              </div>
            </div>
          )
        })()}
      </div>

      {/* Create/rename/delete group -- one styled modal replacing
          window.prompt()/window.confirm() for every group action. */}
      {groupModal && (
        <div onClick={closeGroupModal}
          style={{ position:'fixed', inset:0, background:'rgba(15,23,42,.45)', display:'flex', alignItems:'center', justifyContent:'center', zIndex:200 }}>
          <div onClick={e=>e.stopPropagation()}
            style={{ width:360, background:'white', borderRadius:16, boxShadow:'0 24px 64px rgba(15,23,42,.3)', overflow:'hidden' }}>
            <div style={{ padding:'20px 22px 0' }}>
              <h2 style={{ margin:'0 0 4px', fontSize:16, fontWeight:800, color:T.navy }}>
                {groupModal.mode==='create' ? 'New group' : groupModal.mode==='rename' ? `Rename "${groupModal.oldName}"` : `Delete "${groupModal.name}"?`}
              </h2>
              <p style={{ margin:'0 0 16px', fontSize:12.5, color:T.muted }}>
                {groupModal.mode==='create' && 'Give your fleet group a name -- you can assign vehicles to it afterward.'}
                {groupModal.mode==='rename' && 'Every vehicle in this group will move to the new name.'}
                {groupModal.mode==='delete' && 'Its vehicles will move back to Ungrouped. This can’t be undone.'}
              </p>
            </div>
            {groupModal.mode !== 'delete' && (
              <div style={{ padding:'0 22px 20px' }}>
                <label style={{ display:'block', fontSize:11, fontWeight:700, color:T.muted, marginBottom:7, textTransform:'uppercase', letterSpacing:.4 }}>Group name</label>
                <input autoFocus value={groupModalInput} onChange={e=>setGroupModalInput(e.target.value)}
                  onKeyDown={e=>{ if (e.key==='Enter') confirmGroupModal(); if (e.key==='Escape') closeGroupModal() }}
                  placeholder="e.g. Delivery, Staff Cars"
                  style={{ width:'100%', padding:'11px 13px', border:'1.5px solid '+T.border, borderRadius:10, fontSize:13.5, outline:'none', background:T.bg, boxSizing:'border-box' }}/>
              </div>
            )}
            <div style={{ padding:'14px 22px', borderTop:'1px solid '+T.border, display:'flex', justifyContent:'flex-end', gap:8, background:T.bg }}>
              <button onClick={closeGroupModal} disabled={groupModalBusy}
                style={{ padding:'9px 16px', borderRadius:10, border:'1.5px solid '+T.border, background:'white', fontSize:13, fontWeight:700, color:T.navy, cursor:'pointer' }}>
                Cancel
              </button>
              <button onClick={confirmGroupModal} disabled={groupModalBusy || (groupModal.mode !== 'delete' && !groupModalInput.trim())}
                style={{ padding:'9px 18px', borderRadius:10, border:'none',
                  background: groupModal.mode==='delete' ? T.red : T.blue, color:'white', fontSize:13, fontWeight:700,
                  boxShadow: groupModal.mode==='delete' ? '0 2px 8px rgba(220,38,38,.35)' : '0 2px 8px rgba(27,107,181,.35)',
                  cursor:'pointer', opacity: groupModalBusy ? 0.6 : 1 }}>
                {groupModalBusy ? 'Saving…' : groupModal.mode==='create' ? 'Create group' : groupModal.mode==='rename' ? 'Save' : 'Delete group'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}