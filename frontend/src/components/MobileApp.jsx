import { useState, useEffect, useRef } from 'react'
import {
  Home, Map, Car, Bell, MoreHorizontal, LogOut,
  ChevronRight, ChevronLeft, Navigation, Wifi, WifiOff,
  Battery, Gauge, MapPin, Clock, Shield, User, Search,
  AlertTriangle, Check, X, Activity, Plus, Trash2,
  Phone, Play, Pause, SkipBack, SkipForward,
  Eye, EyeOff, BarChart2, Cpu, Hexagon, Settings,
  Wrench, Droplets, CheckCircle, AlertCircle,
  Languages, Edit, Users, Layers, LocateFixed, ChevronDown,
  Receipt, Package, FileText, Download, Calendar,
} from 'lucide-react'
import { useApi } from '../hooks/useApi.js'
import { api }    from '../api/client.js'
import { t }      from '../constants/i18n.js'
import { loadGoogleMaps } from '../lib/googleMapsLoader.js'
import { useConfirm, useToast } from './ui/UIProvider.jsx'
// Same report data/export engine the desktop Reports page uses (trip
// computation, XLSX/PDF/HTML export, saved-report (de)serialization,
// column defs) — kept in one shared module so the two screens can never
// drift out of sync. See lib/reportBuilder.js.
import {
  fmtDate, downloadXLSX, downloadPDF, downloadHTML,
  fromApiReport, toApiReport, TYPE_LABEL, FORMAT_LABEL,
  slugifyType, COLUMN_DEFS, DEFAULT_COLUMNS, buildReportRows,
} from '../lib/reportBuilder.js'

const C = {
  bg:     '#F1F5F9',
  card:   '#FFFFFF',
  navy:   '#0F172A',
  blue:   '#1B6BB5',
  blueD:  '#0F3460',
  blueL:  '#EFF6FF',
  green:  '#059669',
  greenL: '#ECFDF5',
  red:    '#DC2626',
  redL:   '#FEF2F2',
  amber:  '#D97706',
  amberL: '#FFFBEB',
  muted:  '#64748B',
  faint:  '#94A3B8',
  border: '#E2E8F0',
}

const sv = s => s==='moving'||s==='online'
const sc = s => sv(s)?C.green:s==='stopped'?C.amber:C.faint
const sb = s => sv(s)?C.greenL:s==='stopped'?C.amberL:'#F8FAFC'
/** Translates a raw status word (moving/stopped/offline/online/active) for display. */
const tStatus = s => t('status.'+String(s||'').toLowerCase()) !== 'status.'+String(s||'').toLowerCase()
  ? t('status.'+String(s||'').toLowerCase())
  : s
/** On phone we lead with the assigned driver's name, not the vehicle's own name/model. */
const dName = v => (v.owner && v.owner!=='Unassigned') ? v.owner : t('mobile.unassigned')
// Mirrors the desktop app's dispStatus(): trust the backend's staleness-
// aware live_status field when present, falling back to the raw stored
// status. Without this, a vehicle that went quiet hours ago but was last
// seen 'moving' would show as Moving forever on mobile while the desktop
// (which already applies this fallback) correctly shows it as Stopped.
const vStatus = v => (v && v['live_status']) || (v && v['status']) || 'offline'

// "Stopped 23m" / "1h 12m" / "2d 4h" — how long a vehicle has held its
// current status, from status_since. Only meaningful for a vehicle that
// isn't moving.
function sinceLabel(iso) {
  if (!iso) return ''
  const ms = Date.now() - new Date(iso).getTime()
  if (!isFinite(ms) || ms < 0) return ''
  const mins = Math.floor(ms / 60000)
  if (mins < 1) return '<1m'
  if (mins < 60) return `${mins}m`
  const hrs = Math.floor(mins / 60)
  if (hrs < 24) return `${hrs}h ${mins % 60}m`
  const days = Math.floor(hrs / 24)
  return `${days}d ${hrs % 24}h`
}
const sinceSuffix = v => {
  if (!v || vStatus(v) === 'moving') return ''
  const since = sinceLabel(v.status_since)
  return since ? ' · ' + since : ''
}

// Compact on-map bubble for the mobile live map — same info as the desktop
// bubble (name, status+duration, vehicle/plate, coords) but sized for a
// phone screen. Lazy class since OverlayView only exists once Maps loads.
let MobileLabelClass = null
function getMobileLabelClass() {
  if (MobileLabelClass) return MobileLabelClass
  class MobileLabel extends window.google.maps.OverlayView {
    constructor(map, position, html) {
      super()
      this.position = position
      this.div = null; this.card = null; this.html = html
      this.setMap(map)
    }
    onAdd() {
      const div = document.createElement('div')
      div.style.position = 'absolute'
      div.style.transform = 'translate(-50%, calc(-100% - 12px))'
      // No transition by default — draw() also fires on every map pan/zoom,
      // and animating that makes the bubble lag behind the pin while
      // dragging the map. Only ease when update() gets a real new GPS fix.
      div.style.transition = 'none'
      div.style.zIndex = '45'
      const card = document.createElement('div')
      card.className = 'kvh-m-bubble'
      card.style.position = 'relative'
      card.innerHTML = this.html
      div.appendChild(card)
      this.div = div; this.card = card
      this.getPanes().floatPane.appendChild(div)
      this.draw()
    }
    draw() {
      if (!this.div) return
      const proj = this.getProjection()
      if (!proj) return
      const pt = proj.fromLatLngToDivPixel(new window.google.maps.LatLng(this.position))
      if (!pt) return
      this.div.style.left = pt.x + 'px'
      this.div.style.top = pt.y + 'px'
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
    onRemove() {
      clearTimeout(this._transTimer)
      if (this.div?.parentNode) this.div.parentNode.removeChild(this.div)
      this.div = null; this.card = null
    }
  }
  MobileLabelClass = MobileLabel
  return MobileLabelClass
}
function mkMobileBubbleHtml(v) {
  const hasDriver = v.owner && v.owner !== 'Unassigned'
  const hasFix = v.lat && parseFloat(v.lat) !== 0
  const coords = hasFix ? `${Number(v.lat).toFixed(5)}, ${Number(v.lng).toFixed(5)}` : 'No GPS'
  const dotCls = vStatus(v) === 'moving' ? 'kvh-m-dot-live' : ''
  return `
    <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;margin-bottom:4px">
      <span style="font-weight:800;font-size:10.5px;color:#0F172A;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:80px">${hasDriver ? v.owner : dName(v)}</span>
      <span style="display:flex;align-items:center;gap:3px;background:${sb(vStatus(v))};padding:2px 5px;border-radius:20px;flex-shrink:0">
        <span class="${dotCls}" style="width:4px;height:4px;border-radius:50%;background:${sc(vStatus(v))}"></span>
        <span style="font-size:7px;font-weight:700;color:${sc(vStatus(v))};text-transform:uppercase">${tStatus(vStatus(v))}${sinceSuffix(v)}</span>
      </span>
    </div>
    <div style="font-size:8.5px;color:#64748B;font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;margin-bottom:3px">${v.plate || ''}</div>
    <div style="font-size:8px;color:#1B6BB5;font-family:ui-monospace,Menlo,monospace;font-weight:600;white-space:nowrap">${coords}</div>
  `
}

/* ── Loading components ─────────────────────────────────────── */
const PULSE_CSS = `
@keyframes kvh-pulse { 0%,100%{opacity:1} 50%{opacity:.4} }
@keyframes kvh-spin  { from{transform:rotate(0deg)} to{transform:rotate(360deg)} }
@keyframes kvh-slideUp { from{opacity:0; transform:translateY(14px)} to{opacity:1; transform:translateY(0)} }
@keyframes kvh-fadeIn  { from{opacity:0} to{opacity:1} }
.kvh-pulse { animation: kvh-pulse 1.5s ease-in-out infinite }
.kvh-spin  { animation: kvh-spin  0.8s linear infinite }
@keyframes kvh-mBubbleIn { 0%{opacity:0; transform:scale(.7) translateY(4px)} 100%{opacity:1; transform:scale(1) translateY(0)} }
@keyframes kvh-mDotLive  { 0%,100%{box-shadow:0 0 0 0 rgba(34,197,94,.5)} 50%{box-shadow:0 0 0 3px rgba(34,197,94,0)} }
.kvh-m-bubble { animation:kvh-mBubbleIn .3s cubic-bezier(.34,1.56,.64,1); background:white; border-radius:10px; padding:6px 8px; box-shadow:0 3px 14px rgba(0,0,0,.18); border:1px solid rgba(0,0,0,.06); min-width:108px; max-width:150px }
.kvh-m-bubble::after { content:''; position:absolute; left:50%; bottom:-5px; transform:translateX(-50%) rotate(45deg); width:9px; height:9px; background:white; border-right:1px solid rgba(0,0,0,.06); border-bottom:1px solid rgba(0,0,0,.06) }
.kvh-m-dot-live { animation: kvh-mDotLive 1.6s ease-in-out infinite }
`

const Skel = ({ w='100%', h=14, r=8, style={} }) => (
  <div className="kvh-pulse" style={{ width:w, height:h, borderRadius:r, background:'#E2E8F0', ...style }}/>
)

const Spinner = ({ size=24, color=C.blue }) => (
  <div className="kvh-spin" style={{ width:size, height:size, borderRadius:'50%', border:`3px solid ${color}22`, borderTopColor:color, flexShrink:0 }}/>
)

const VehicleSkel = () => (
  <div style={{ background:C.card, borderRadius:14, border:'1px solid '+C.border, padding:'14px', marginBottom:10 }}>
    <div style={{ display:'flex', alignItems:'center', gap:12, marginBottom:12 }}>
      <Skel w={44} h={44} r={12}/>
      <div style={{ flex:1 }}>
        <Skel h={15} r={6} style={{ marginBottom:8 }}/>
        <Skel w="60%" h={11} r={6}/>
      </div>
      <Skel w={60} h={24} r={20}/>
    </div>
    <div style={{ display:'grid', gridTemplateColumns:'repeat(4,1fr)', gap:6 }}>
      {[0,1,2,3].map(i=><Skel key={i} h={50} r={9}/>)}
    </div>
  </div>
)

const ListSkel = ({ n=4 }) => (
  <>
    {Array.from({length:n}).map((_,i)=>(
      <div key={i} style={{ background:C.card, borderRadius:14, border:'1px solid '+C.border, padding:'14px', marginBottom:10, display:'flex', alignItems:'center', gap:12 }}>
        <Skel w={44} h={44} r={12}/>
        <div style={{ flex:1 }}>
          <Skel h={15} r={6} style={{ marginBottom:8 }}/>
          <Skel w="50%" h={11} r={6}/>
        </div>
      </div>
    ))}
  </>
)

const LoadingBar = ({ show }) => show ? (
  <div className="kvh-pulse" style={{ height:3, background:C.blue, borderRadius:0, flexShrink:0 }}/>
) : <div style={{ height:3, flexShrink:0 }}/>

/* ── Layout wrappers ─────────────────────────────────────────── */
const Screen = ({ children }) => (
  <div style={{ flex:1, overflowY:'auto', overflowX:'hidden', WebkitOverflowScrolling:'touch', paddingBottom:72 }}>
    {children}
  </div>
)

const Bar = ({ title, onBack, action, loading }) => (
  <div style={{ background:C.card, borderBottom:'1px solid '+C.border, flexShrink:0 }}>
    <div style={{ height:56, display:'flex', alignItems:'center', padding:'0 14px', gap:10 }}>
      {onBack && (
        <button onClick={onBack} style={{ width:38, height:38, borderRadius:10, background:C.bg, border:'none', display:'flex', alignItems:'center', justifyContent:'center', cursor:'pointer', flexShrink:0 }}>
          <ChevronLeft size={22} color={C.navy}/>
        </button>
      )}
      <div style={{ flex:1, fontWeight:800, fontSize:17, color:C.navy, overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' }}>{title}</div>
      {loading && <Spinner size={20}/>}
      {action && !loading && action}
    </div>
    <LoadingBar show={loading}/>
  </div>
)

const Sheet = ({ title, onClose, children }) => (
  <div style={{ position:'fixed', inset:0, background:'rgba(0,0,0,.5)', zIndex:300, display:'flex', alignItems:'flex-end' }}>
    <div style={{ background:'white', borderRadius:'20px 20px 0 0', width:'100%', height:'90dvh', display:'flex', flexDirection:'column' }}>
      <div style={{ display:'flex', justifyContent:'center', padding:'10px 0 4px', flexShrink:0 }}>
        <div style={{ width:36, height:4, borderRadius:2, background:C.border }}/>
      </div>
      <div style={{ display:'flex', alignItems:'center', padding:'10px 16px 12px', borderBottom:'1px solid '+C.border, flexShrink:0 }}>
        <div style={{ flex:1, fontWeight:800, fontSize:17, color:C.navy }}>{title}</div>
        <button onClick={onClose} style={{ width:38, height:38, borderRadius:10, background:C.bg, border:'none', display:'flex', alignItems:'center', justifyContent:'center', cursor:'pointer' }}>
          <X size={18} color={C.navy}/>
        </button>
      </div>
      <div style={{ flex:1, overflowY:'auto', WebkitOverflowScrolling:'touch', padding:'16px', paddingBottom:'max(32px,env(safe-area-inset-bottom))' }}>
        {children}
      </div>
    </div>
  </div>
)

const Card = ({ children, style={} }) => (
  <div style={{ background:C.card, borderRadius:14, border:'1px solid '+C.border, overflow:'hidden', ...style }}>{children}</div>
)
const Pill = ({ label, color, bg }) => (
  <span style={{ background:bg, color, fontSize:11, fontWeight:700, padding:'3px 10px', borderRadius:20, flexShrink:0 }}>{label}</span>
)
const IconBox = ({ icon:Icon, color, bg, size=20 }) => (
  <div style={{ width:44, height:44, borderRadius:12, background:bg, display:'flex', alignItems:'center', justifyContent:'center', flexShrink:0 }}>
    <Icon size={size} color={color}/>
  </div>
)
/* Avatar with initials, colored by name — used on the Drivers screen */
const AVATAR_PALETTE = [C.blue,C.green,C.amber,'#7C3AED',C.red,'#0891B2']
const MiniAvatar = ({ name, size=44 }) => {
  const idx = (name?.charCodeAt(0) || 0) % AVATAR_PALETTE.length
  const col = AVATAR_PALETTE[idx]
  const initials = name ? name.trim().split(' ').map(w=>w[0]).slice(0,2).join('').toUpperCase() : '?'
  return (
    <div style={{ width:size, height:size, borderRadius:'50%', background:col+'1A', border:'1.5px solid '+col+'55', display:'flex', alignItems:'center', justifyContent:'center', flexShrink:0, fontWeight:800, fontSize:size*0.36, color:col }}>
      {initials}
    </div>
  )
}
const Row = ({ children, style={} }) => (
  <div style={{ display:'flex', alignItems:'center', gap:12, ...style }}>{children}</div>
)
const IconBtn = ({ icon:Icon, color=C.navy, bg=C.bg, onClick, size=18 }) => (
  <button onClick={onClick} style={{ width:38, height:38, borderRadius:10, background:bg, border:'none', display:'flex', alignItems:'center', justifyContent:'center', cursor:'pointer', flexShrink:0 }}>
    <Icon size={size} color={color}/>
  </button>
)
const SearchBar = ({ value, onChange, placeholder='Search...' }) => (
  <div style={{ display:'flex', gap:8, alignItems:'center', background:C.card, borderRadius:12, padding:'10px 14px', border:'1px solid '+C.border }}>
    <Search size={15} color={C.faint}/>
    <input value={value} onChange={e=>onChange(e.target.value)} placeholder={placeholder}
      style={{ flex:1, border:'none', outline:'none', fontSize:16, color:C.navy, background:'none' }}/>
  </div>
)
const Field = ({ label, hint, children }) => (
  <div style={{ marginBottom:16 }}>
    <div style={{ display:'flex', justifyContent:'space-between', marginBottom:6 }}>
      <label style={{ color:C.muted, fontSize:12, fontWeight:600 }}>{label}</label>
      {hint && <span style={{ color:C.faint, fontSize:11 }}>{hint}</span>}
    </div>
    {children}
  </div>
)
const TInput = ({ value, onChange, placeholder, type='text', mono }) => (
  <input type={type} value={value} onChange={e=>onChange(e.target.value)} placeholder={placeholder}
    style={{ width:'100%', padding:'13px 14px', border:'1px solid '+C.border, borderRadius:10, fontSize:16, color:C.navy, outline:'none', boxSizing:'border-box', fontFamily:mono?'monospace':'inherit', background:'white' }}/>
)
const TSelect = ({ value, onChange, children }) => (
  <select value={value} onChange={e=>onChange(e.target.value)}
    style={{ width:'100%', padding:'13px 14px', border:'1px solid '+C.border, borderRadius:10, fontSize:16, color:C.navy, outline:'none', background:'white', boxSizing:'border-box' }}>
    {children}
  </select>
)
const PrimaryBtn = ({ label, onClick, disabled }) => (
  <button onClick={onClick} disabled={disabled}
    style={{ flex:1, padding:'14px', background:disabled?C.faint:C.blue, color:'white', border:'none', borderRadius:12, fontSize:15, fontWeight:700, cursor:disabled?'not-allowed':'pointer', opacity:disabled?.6:1 }}>
    {label}
  </button>
)
const GhostBtn = ({ label, onClick }) => (
  <button onClick={onClick}
    style={{ flex:1, padding:'14px', background:C.bg, border:'1px solid '+C.border, borderRadius:12, fontSize:15, fontWeight:600, cursor:'pointer', color:C.muted }}>
    {label}
  </button>
)

/* ── Bottom Nav ─────────────────────────────────────────────── */
const TABS = [
  { id:'home',     labelKey:'mobile.home',     Icon:Home           },
  { id:'tracking', labelKey:'mobile.tracking', Icon:Map            },
  { id:'history',  labelKey:'nav.historyTab',  Icon:Activity       },
  { id:'alerts',   labelKey:'nav.alerts',      Icon:Bell           },
  { id:'more',     labelKey:'mobile.more',     Icon:MoreHorizontal },
]
const MAIN = new Set(TABS.map(tab=>tab.id))

function Nav({ active, onNav, unread }) {
  const cur = MAIN.has(active)?active:'more'
  return (
    <div style={{ position:'fixed', bottom:0, left:0, right:0, zIndex:100, background:C.card, borderTop:'1px solid '+C.border, paddingBottom:'max(8px,env(safe-area-inset-bottom))' }}>
      <div style={{ display:'flex', height:52 }}>
        {TABS.map(({ id, labelKey, Icon })=>{
          const label=t(labelKey)
          const on=cur===id
          return (
            <button key={id} onClick={()=>onNav(id)}
              style={{ flex:1, display:'flex', flexDirection:'column', alignItems:'center', justifyContent:'center', border:'none', background:'none', cursor:'pointer', gap:3, position:'relative' }}>
              {id==='alerts' && unread>0 && (
                <div style={{ position:'absolute', top:4, left:'50%', marginLeft:5, background:C.red, color:'white', borderRadius:10, fontSize:9, fontWeight:800, padding:'1px 5px', minWidth:16, textAlign:'center' }}>
                  {unread>9?'9+':unread}
                </div>
              )}
              <div style={{ width:40, height:26, display:'flex', alignItems:'center', justifyContent:'center', borderRadius:13, background:on?C.blueL:'transparent' }}>
                <Icon size={19} color={on?C.blue:C.faint} strokeWidth={on?2.5:1.8}/>
              </div>
              <span style={{ fontSize:10, fontWeight:on?700:400, color:on?C.blue:C.faint, whiteSpace:'nowrap' }}>{label}</span>
            </button>
          )
        })}
      </div>
    </div>
  )
}

/* ════════════════════════════════════════════════════════════
   HOME
════════════════════════════════════════════════════════════ */
function HomeScreen({ user, onNav }) {
  const { data:vehicles, loading:vL, refresh:refreshV } = useApi(api.vehicles.list)
  const { data:alerts,   loading:aL, refresh:refreshA } = useApi(api.alerts.list)
  useEffect(()=>{ const id=setInterval(()=>{ refreshV(); refreshA() },5000); return()=>clearInterval(id) },[refreshV,refreshA])
  const [now, setNow] = useState(new Date())
  useEffect(()=>{ const id=setInterval(()=>setNow(new Date()),1000); return()=>clearInterval(id) },[])
  const loading = vL||aL
  const moving  = vehicles.filter(v=>vStatus(v)==='moving').length
  const stopped = vehicles.filter(v=>vStatus(v)==='stopped').length
  const offline = vehicles.filter(v=>vStatus(v)==='offline').length
  const unread  = alerts.filter(a=>a.status==='unread').length
  const hour    = now.getHours()
  const greet   = hour<12?'Good morning':hour<17?'Good afternoon':'Good evening'
  const unreadAlerts = alerts.filter(a=>a.status==='unread').slice(0,2)
  return (
    <Screen>
      <div style={{ background:C.card, padding:'max(16px,env(safe-area-inset-top)) 18px 0', flexShrink:0 }}>
        <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between', marginBottom:14 }}>
          <div style={{ display:'flex', alignItems:'center', gap:10, minWidth:0 }}>
            <div style={{ width:36, height:36, borderRadius:10, background:C.navy, display:'flex', alignItems:'center', justifyContent:'center', flexShrink:0 }}>
              <Car size={17} color={C.blue}/>
            </div>
            <div style={{ minWidth:0 }}>
              <div style={{ fontSize:10.5, color:C.faint, fontWeight:700, letterSpacing:.4, textTransform:'uppercase' }}>{greet}</div>
              <div style={{ fontSize:16.5, fontWeight:800, color:C.navy, letterSpacing:-.2, overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' }}>{user?.name||'Admin KVH'}</div>
            </div>
          </div>
          <button onClick={()=>onNav('alerts')} style={{ width:40, height:40, borderRadius:12, border:'1px solid '+C.border, background:'white', display:'flex', alignItems:'center', justifyContent:'center', position:'relative', cursor:'pointer', flexShrink:0 }}>
            <Bell size={18} color={C.navy}/>
            {unread>0 && <span style={{ position:'absolute', top:7, right:8, width:8, height:8, borderRadius:'50%', background:C.red, border:'1.5px solid white' }}/>}
          </button>
        </div>

        {loading ? (
          <div style={{ display:'flex', gap:8, marginBottom:16 }}>{[0,1,2].map(i=><Skel key={i} h={58} r={14} style={{ flex:1 }}/>)}</div>
        ) : (
          <div style={{ display:'flex', gap:8, marginBottom:16 }}>
            <div style={{ flex:1, background:C.greenL, borderRadius:14, padding:'12px 10px', textAlign:'center' }}>
              <div style={{ fontSize:21, fontWeight:800, color:C.green, lineHeight:1 }}>{moving}</div>
              <div style={{ fontSize:10, fontWeight:700, color:C.green, marginTop:4, letterSpacing:.3 }}>MOVING</div>
            </div>
            <div style={{ flex:1, background:C.amberL, borderRadius:14, padding:'12px 10px', textAlign:'center' }}>
              <div style={{ fontSize:21, fontWeight:800, color:C.amber, lineHeight:1 }}>{stopped}</div>
              <div style={{ fontSize:10, fontWeight:700, color:C.amber, marginTop:4, letterSpacing:.3 }}>STOPPED</div>
            </div>
            <div style={{ flex:1, background:C.bg, border:'1px solid '+C.border, borderRadius:14, padding:'12px 10px', textAlign:'center' }}>
              <div style={{ fontSize:21, fontWeight:800, color:C.faint, lineHeight:1 }}>{offline}</div>
              <div style={{ fontSize:10, fontWeight:700, color:C.faint, marginTop:4, letterSpacing:.3 }}>OFFLINE</div>
            </div>
          </div>
        )}
      </div>
      <div style={{ padding:'0 14px 16px' }}>
        <div style={{ color:C.navy, fontWeight:700, fontSize:14, marginBottom:10 }}>{t('mobile.quickAccess')}</div>
        <div style={{ display:'grid', gridTemplateColumns:'repeat(4,1fr)', gap:8, marginBottom:20 }}>
          {[
            [t('nav.vehicles'),    Car,       'vehicles',    C.blue,   C.blueL],
            [t('nav.drivers'),     Users,     'drivers',     C.green,  C.greenL],
            [t('nav.geofences'),   Shield,    'geofences',   '#7C3AED','#F5F3FF'],
            [t('nav.maintenance'), Wrench,    'maintenance', C.amber,  C.amberL],
            [t('nav.users'),       User,      'users',       '#334155','#F8FAFC'],
            [t('nav.devices'),     Cpu,       'devices',     '#334155','#F8FAFC'],
            [t('nav.fuel'),        Droplets,  'fuel',        '#0891B2','#ECFEFF'],
            [t('nav.settings'),    Settings,  'settings',    '#334155','#F8FAFC'],
          ].map(([l,Icon,nav,col,bg])=>(
            <button key={l} onClick={()=>onNav(nav)} style={{ background:C.card, border:'1px solid '+C.border, borderRadius:14, padding:'12px 6px', display:'flex', flexDirection:'column', alignItems:'center', gap:6, cursor:'pointer' }}>
              <div style={{ width:44, height:44, borderRadius:13, background:bg, display:'flex', alignItems:'center', justifyContent:'center' }}><Icon size={20} color={col}/></div>
              <span style={{ color:C.navy, fontSize:10.5, fontWeight:600, textAlign:'center', lineHeight:1.15 }}>{l}</span>
            </button>
          ))}
        </div>
        {!loading && unreadAlerts.length > 0 && (
          <div style={{ background:C.card, border:'1px solid '+C.border, borderRadius:16, overflow:'hidden', marginBottom:20 }}>
            <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between', padding:'13px 14px 9px' }}>
              <div style={{ fontSize:13, fontWeight:700, color:C.navy }}>{t('mobile.recentAlerts')}</div>
              <button onClick={()=>onNav('alerts')} style={{ background:'none', border:'none', cursor:'pointer', fontSize:11.5, fontWeight:700, color:C.blue }}>{t('common.seeAll')}</button>
            </div>
            {unreadAlerts.map((a,i)=>(
              <div key={a.alert_id} style={{ display:'flex', alignItems:'center', gap:10, padding:'9px 14px', borderTop: i===0 ? '1px solid #F1F5F9' : 'none' }}>
                <div style={{ width:32, height:32, borderRadius:9, background:a.type==='Overspeed'?C.redL:a.type==='Geofence'?'#F5F3FF':C.blueL, display:'flex', alignItems:'center', justifyContent:'center', flexShrink:0 }}>
                  <AlertTriangle size={15} color={a.type==='Overspeed'?C.red:a.type==='Geofence'?'#7C3AED':C.blue}/>
                </div>
                <div style={{ flex:1, minWidth:0 }}>
                  <div style={{ fontSize:12.5, fontWeight:700, color:C.navy, overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' }}>{a.type} · {a.vehicle||'Vehicle'}</div>
                  <div style={{ fontSize:11, color:C.faint, overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' }}>{a.description||a.location||a.alert_time||''}</div>
                </div>
              </div>
            ))}
          </div>
        )}
        <div style={{ display:'flex', justifyContent:'space-between', alignItems:'center', marginBottom:10 }}>
          <div style={{ color:C.navy, fontWeight:700, fontSize:14 }}>{t('nav.vehicles')}</div>
          <button onClick={()=>onNav('vehicles')} style={{ color:C.blue, fontSize:12, fontWeight:600, background:'none', border:'none', cursor:'pointer' }}>{t('common.seeAll')} →</button>
        </div>
        {loading ? (
          [0,1,2].map(i=>(
            <div key={i} style={{ background:C.card, borderRadius:14, padding:'12px 14px', border:'1px solid '+C.border, marginBottom:8, display:'flex', alignItems:'center', gap:12 }}>
              <Skel w={44} h={44} r={12}/>
              <div style={{ flex:1 }}><Skel h={15} r={6} style={{ marginBottom:7 }}/><Skel w="55%" h={11} r={6}/></div>
              <Skel w={60} h={24} r={20}/>
            </div>
          ))
        ) : (
          <div style={{ display:'flex', flexDirection:'column', gap:8 }}>
            {vehicles.slice(0,4).map(v=>(
              <Card key={v.imei} style={{ padding:'12px 14px' }}>
                <Row>
                  <IconBox icon={Car} color={sc(vStatus(v))} bg={sb(vStatus(v))}/>
                  <div style={{ flex:1, minWidth:0 }}>
                    <div style={{ color:C.navy, fontWeight:700, fontSize:14, overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' }}>{dName(v)}</div>
                    <div style={{ color:C.muted, fontSize:12, overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' }}>{v.name} · {v.plate} · {Math.round(v.speed||0)} km/h</div>
                  </div>
                  <Pill label={tStatus(vStatus(v))+sinceSuffix(v)} color={sc(vStatus(v))} bg={sb(vStatus(v))}/>
                </Row>
              </Card>
            ))}
            {vehicles.length===0 && <Card style={{ padding:24, textAlign:'center' }}><div style={{ color:C.faint }}>{t('mobile.noVehiclesYet')}</div></Card>}
          </div>
        )}
      </div>
    </Screen>
  )
}

/* ════════════════════════════════════════════════════════════
   LIVE TRACKING
════════════════════════════════════════════════════════════ */
function TrackingScreen() {
  const { data:vehicles, loading, refresh } = useApi(api.vehicles.list)
  useEffect(()=>{ const id=setInterval(refresh,5000); return()=>clearInterval(id) },[refresh])
  const [sel,       setSel]       = useState(null)
  const [sheet,     setSheet]     = useState(false)
  const [sheetFilter, setSheetFilter] = useState('all')
  const [ready,     setReady]     = useState(false)
  const [search,    setSearch]    = useState('')
  const mapEl=useRef(null); const gmap=useRef(null); const marks=useRef({}); const bubbles=useRef({})
  const filtered = vehicles
    .filter(v=>sheetFilter==='all'||vStatus(v)===sheetFilter)
    .filter(v=>!search||v.name?.toLowerCase().includes(search.toLowerCase())||v.plate?.includes(search)||v.owner?.toLowerCase().includes(search.toLowerCase()))
  const moving  = vehicles.filter(v=>vStatus(v)==='moving').length
  const stopped = vehicles.filter(v=>vStatus(v)==='stopped').length
  const offline = vehicles.filter(v=>vStatus(v)==='offline').length
  const [sat,setSat]=useState(()=>{try{return localStorage.getItem('kvh_map_sat')!=='0'}catch{return true}})
  const myMarker=useRef(null); const myAccuracy=useRef(null)
  const [locating,setLocating]=useState(false)
  const [locErr,setLocErr]=useState('')
  const mkIcon=(status,course=0)=>{
    const size=status==='moving'?28:22
    const svg=`<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 24 24">
      <g transform="rotate(${course} 12 12)">
        <path d="M12 2L4.5 20.29L5.21 21L12 18L18.79 21L19.5 20.29Z"
          fill="${sc(status)}" stroke="white" stroke-width="1.6" stroke-linejoin="round"/>
      </g>
    </svg>`
    return{
      url:'data:image/svg+xml;charset=UTF-8,'+encodeURIComponent(svg),
      scaledSize:new window.google.maps.Size(size,size),
      anchor:new window.google.maps.Point(size/2,size/2),
    }
  }
  const initMap=()=>{
    if(!mapEl.current||gmap.current||!window.google?.maps)return
    const map=new window.google.maps.Map(mapEl.current,{
      center:{lat:11.5564,lng:104.9282},zoom:13,
      streetViewControl:false,mapTypeControl:false,fullscreenControl:false,
    })
    gmap.current=map
    setReady(true)
  }
  useEffect(()=>{
    let cancelled=false
    loadGoogleMaps().then(()=>{if(!cancelled)initMap()}).catch(err=>console.error(err))
    return()=>{cancelled=true}
  },[])
  useEffect(()=>{
    if(!gmap.current)return
    gmap.current.setMapTypeId(sat?'hybrid':'roadmap')
  },[sat,ready])
  useEffect(()=>{
    if(!ready)return
    vehicles.forEach(v=>{
      if(!v.lat||!v.lng)return
      const pos={lat:v.lat,lng:v.lng}
      if(marks.current[v.imei]){
        marks.current[v.imei].setPosition(pos)
        marks.current[v.imei].setIcon(mkIcon(vStatus(v), v.course||0))
        bubbles.current[v.imei]?.update(pos, mkMobileBubbleHtml(v))
        return
      }
      const m=new window.google.maps.Marker({position:pos,map:gmap.current,icon:mkIcon(vStatus(v),v.course||0),title:dName(v)+' · '+v.plate})
      m.addListener('click',()=>{setSel(v);setSheet(false)})
      marks.current[v.imei]=m
      const LabelCls=getMobileLabelClass()
      bubbles.current[v.imei]=new LabelCls(gmap.current, pos, mkMobileBubbleHtml(v))
    })
  },[vehicles,ready])
  const panTo=v=>{setSel(v);setSheet(false);if(gmap.current&&v.lat&&v.lng){gmap.current.panTo({lat:v.lat,lng:v.lng});gmap.current.setZoom(16)}}
  const fitAll=()=>{
    if(!gmap.current)return
    const pts=vehicles.filter(v=>v.lat&&v.lng)
    if(!pts.length)return
    if(pts.length===1){gmap.current.panTo({lat:pts[0].lat,lng:pts[0].lng});gmap.current.setZoom(16);return}
    const bounds=new window.google.maps.LatLngBounds()
    pts.forEach(v=>bounds.extend({lat:v.lat,lng:v.lng}))
    gmap.current.fitBounds(bounds,64)
  }
  const myDotIcon=()=>({
    url:'data:image/svg+xml;charset=UTF-8,'+encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 22 22"><circle cx="11" cy="11" r="9" fill="rgba(27,107,181,.22)"/><circle cx="11" cy="11" r="6" fill="${C.blue}" stroke="white" stroke-width="2.5"/></svg>`),
    scaledSize:new window.google.maps.Size(22,22),
    anchor:new window.google.maps.Point(11,11),
  })
  const locateMe=()=>{
    if(!navigator.geolocation){setLocErr('Location not supported on this device');return}
    setLocating(true); setLocErr('')
    navigator.geolocation.getCurrentPosition(
      pos=>{
        setLocating(false)
        const loc={lat:pos.coords.latitude,lng:pos.coords.longitude}
        if(gmap.current){
          if(myMarker.current){myMarker.current.setPosition(loc)}
          else{myMarker.current=new window.google.maps.Marker({position:loc,map:gmap.current,icon:myDotIcon(),title:'Your location',zIndex:999})}
          if(myAccuracy.current){myAccuracy.current.setCenter(loc);myAccuracy.current.setRadius(pos.coords.accuracy||30)}
          else{myAccuracy.current=new window.google.maps.Circle({center:loc,radius:pos.coords.accuracy||30,map:gmap.current,fillColor:C.blue,fillOpacity:.1,strokeColor:C.blue,strokeOpacity:.3,strokeWeight:1})}
          gmap.current.panTo(loc); gmap.current.setZoom(16)
        }
      },
      err=>{ setLocating(false); setLocErr(err.code===1?'Location permission denied':'Could not get your location') },
      { enableHighAccuracy:true, timeout:10000, maximumAge:0 }
    )
  }
  const openFilter=key=>{setSheetFilter(key);setSearch('');setSel(null);setSheet(true)}
  return (
    <div style={{ position:'relative', flex:1, display:'flex', flexDirection:'column', overflow:'hidden' }}>
      {loading && <LoadingBar show/>}
      <div ref={mapEl} style={{ flex:1 }}/>

      {/* ── Fleet summary bar + quick status filters ─────────────────── */}
      <div style={{ position:'absolute', top:'max(14px,env(safe-area-inset-top))', left:12, right:12, zIndex:40, display:'flex', flexDirection:'column', alignItems:'center', gap:8 }}>
        <button onClick={()=>{setSheetFilter('all');setSearch('');setSheet(p=>!p)}}
          style={{ background:C.navy, color:'white', border:'none', borderRadius:24, padding:'10px 18px', display:'flex', alignItems:'center', gap:9, cursor:'pointer', boxShadow:'0 4px 16px rgba(0,0,0,.3)', fontSize:13, fontWeight:700 }}>
          {loading ? <Spinner size={14} color="white"/> : <Car size={15} color="white"/>}
          {loading ? t('common.loading') : vehicles.length+' '+t('nav.vehicles')}
          {!loading && <div style={{ width:7, height:7, borderRadius:'50%', background:moving>0?'#86EFAC':C.faint, flexShrink:0 }}/>}
          <ChevronRight size={14} color="rgba(255,255,255,.6)" style={{ transform:sheet?'rotate(-90deg)':'rotate(90deg)', transition:'transform .2s' }}/>
        </button>
        {!loading && vehicles.length>0 && (
          <div style={{ display:'flex', gap:6, overflowX:'auto', maxWidth:'100%', padding:'1px' }}>
            {[['moving',t('status.moving'),moving,C.green],['stopped',t('status.stopped'),stopped,C.amber],['offline',t('status.offline'),offline,C.faint]].map(([key,label,count,col])=>(
              <button key={key} onClick={()=>openFilter(key)}
                style={{ flexShrink:0, display:'flex', alignItems:'center', gap:6, padding:'6px 12px', borderRadius:20, border:'none', cursor:'pointer', background:'white', boxShadow:'0 2px 10px rgba(0,0,0,.15)', fontSize:11, fontWeight:700, color:C.navy }}>
                <div style={{ width:7, height:7, borderRadius:'50%', background:col, flexShrink:0 }}/>
                {label} · {count}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* ── Recenter-on-fleet button ──────────────────────────────────── */}
      {ready && (
        <button onClick={fitAll} title={t('mobile.map')}
          style={{ position:'absolute', right:14, bottom: sel && !sheet ? 'calc(52px + max(8px,env(safe-area-inset-bottom)) + 168px)' : 'calc(52px + max(8px,env(safe-area-inset-bottom)) + 16px)', width:46, height:46, borderRadius:23, background:'white', border:'none', boxShadow:'0 4px 16px rgba(0,0,0,.22)', display:'flex', alignItems:'center', justifyContent:'center', cursor:'pointer', zIndex:39, transition:'bottom .2s ease' }}>
          <Navigation size={19} color={C.blue}/>
        </button>
      )}

      {/* ── Satellite/roadmap toggle ───────────────────────────────────── */}
      {ready && (
        <button onClick={()=>setSat(s=>{const n=!s; try{localStorage.setItem('kvh_map_sat', n?'1':'0')}catch{}; return n})} title={sat?'Satellite view on':'Switch to satellite view'}
          style={{ position:'absolute', right:14, bottom: sel && !sheet ? 'calc(52px + max(8px,env(safe-area-inset-bottom)) + 222px)' : 'calc(52px + max(8px,env(safe-area-inset-bottom)) + 70px)', width:46, height:46, borderRadius:23, background:sat?C.blue:'white', border:'none', boxShadow:'0 4px 16px rgba(0,0,0,.22)', display:'flex', alignItems:'center', justifyContent:'center', cursor:'pointer', zIndex:39, transition:'bottom .2s ease' }}>
          <Layers size={19} color={sat?'white':C.blue}/>
        </button>
      )}

      {/* ── My-location button ──────────────────────────────────────────── */}
      {ready && (
        <button onClick={locateMe} title="Show my location"
          style={{ position:'absolute', right:14, bottom: sel && !sheet ? 'calc(52px + max(8px,env(safe-area-inset-bottom)) + 276px)' : 'calc(52px + max(8px,env(safe-area-inset-bottom)) + 124px)', width:46, height:46, borderRadius:23, background:'white', border:'none', boxShadow:'0 4px 16px rgba(0,0,0,.22)', display:'flex', alignItems:'center', justifyContent:'center', cursor:'pointer', zIndex:39, transition:'bottom .2s ease' }}>
          {locating ? <Spinner size={18} color={C.blue}/> : <LocateFixed size={19} color={C.blue}/>}
        </button>
      )}
      {locErr && (
        <div style={{ position:'absolute', bottom:'max(14px,env(safe-area-inset-bottom))', left:12, right:12, zIndex:60, background:C.navy, color:'white', borderRadius:10, padding:'10px 14px', fontSize:13, textAlign:'center', boxShadow:'0 4px 16px rgba(0,0,0,.3)' }}
          onClick={()=>setLocErr('')}>
          {locErr}
        </div>
      )}

      {/* ── Selected vehicle card ─────────────────────────────────────── */}
      {sel && !sheet && (
        <div style={{ position:'absolute', bottom:'calc(52px + max(8px,env(safe-area-inset-bottom)) + 14px)', left:12, right:12, background:'white', borderRadius:20, boxShadow:'0 8px 32px rgba(0,0,0,.2)', zIndex:40, maxHeight:'calc(100% - 140px)', overflowY:'auto', WebkitOverflowScrolling:'touch', animation:'kvh-slideUp .22s ease' }}>
          <div style={{ padding:16 }}>
            <Row style={{ marginBottom:14 }}>
              <IconBox icon={Car} color={sc(vStatus(sel))} bg={sb(vStatus(sel))} size={22}/>
              <div style={{ flex:1, minWidth:0 }}>
                <div style={{ color:C.navy, fontWeight:800, fontSize:15, overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' }}>{dName(sel)}</div>
                <div style={{ color:C.muted, fontSize:12, overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' }}>{sel.name} · {sel.plate}</div>
              </div>
              <Pill label={tStatus(vStatus(sel))+sinceSuffix(sel)} color={sc(vStatus(sel))} bg={sb(vStatus(sel))}/>
              <button onClick={()=>setSel(null)} aria-label={t('common.close')}
                style={{ width:34, height:34, borderRadius:17, border:'none', background:C.bg, display:'flex', alignItems:'center', justifyContent:'center', cursor:'pointer', flexShrink:0 }}>
                <X size={16} color={C.muted}/>
              </button>
            </Row>
            <div style={{ display:'grid', gridTemplateColumns:'repeat(3,1fr)', gap:8, marginBottom:12 }}>
              {[[t('mobile.speed'),Math.round(sel.speed||0)+' km/h',Gauge],[t('mobile.battery'),sel.battery==null?'—':sel.battery+'%',Battery],[t('mobile.signal'),sel.signal==null?'—':sel.signal+'/4',Wifi]].map(([l,v,Icon])=>(
                <div key={l} style={{ background:C.bg, borderRadius:10, padding:'10px 6px', textAlign:'center' }}>
                  <Icon size={15} color={C.blue} style={{ margin:'0 auto 5px' }}/>
                  <div style={{ color:C.navy, fontWeight:700, fontSize:13 }}>{v}</div>
                  <div style={{ color:C.faint, fontSize:10 }}>{l}</div>
                </div>
              ))}
            </div>
            <button onClick={()=>{if(gmap.current&&sel.lat&&sel.lng){gmap.current.panTo({lat:sel.lat,lng:sel.lng});gmap.current.setZoom(17)}}}
              style={{ width:'100%', padding:'12px', background:C.blueL, color:C.blue, border:'none', borderRadius:12, fontSize:13, fontWeight:700, cursor:'pointer', display:'flex', alignItems:'center', justifyContent:'center', gap:7 }}>
              <Navigation size={14}/> {t('mobile.map')}
            </button>
          </div>
        </div>
      )}

      {/* ── All-vehicles sheet with filters ───────────────────────────── */}
      {sheet && (
        <div style={{ position:'absolute', bottom:'calc(52px + max(8px,env(safe-area-inset-bottom)))', left:0, right:0, background:'white', borderRadius:'20px 20px 0 0', maxHeight:'62%', display:'flex', flexDirection:'column', boxShadow:'0 -8px 32px rgba(0,0,0,.15)', zIndex:40, animation:'kvh-slideUp .22s ease' }}>
          <div style={{ display:'flex', justifyContent:'center', padding:'10px 0 4px' }}><div style={{ width:36, height:4, borderRadius:2, background:C.border }}/></div>
          <div style={{ padding:'0 14px 10px' }}>
            <div style={{ display:'flex', gap:8, alignItems:'center', marginBottom:10 }}>
              <div style={{ flex:1 }}><SearchBar value={search} onChange={setSearch} placeholder={t('mobile.searchVehicles')}/></div>
              <button onClick={()=>setSheet(false)} style={{ background:C.bg, border:'none', borderRadius:10, padding:'9px 14px', cursor:'pointer', color:C.muted, fontSize:13, fontWeight:600, flexShrink:0 }}>{t('common.close')}</button>
            </div>
            <div style={{ display:'flex', gap:7, overflowX:'auto' }}>
              {['all','moving','stopped','offline'].map(f=>(
                <button key={f} onClick={()=>setSheetFilter(f)}
                  style={{ padding:'6px 13px', borderRadius:20, border:sheetFilter===f?'none':'1px solid '+C.border, cursor:'pointer', fontSize:12, fontWeight:600, whiteSpace:'nowrap', background:sheetFilter===f?C.navy:C.card, color:sheetFilter===f?'white':C.muted, flexShrink:0 }}>
                  {t('status.'+f)} ({f==='all'?vehicles.length:vehicles.filter(v=>vStatus(v)===f).length})
                </button>
              ))}
            </div>
          </div>
          <div style={{ overflowY:'auto', flex:1, padding:'4px 14px 24px', borderTop:'1px solid '+C.border, WebkitOverflowScrolling:'touch' }}>
            {loading && <div style={{ display:'flex', justifyContent:'center', padding:20 }}><Spinner/></div>}
            {!loading && filtered.length===0 && (
              <div style={{ textAlign:'center', padding:36, color:C.faint, fontSize:13 }}>{t('mobile.noVehiclesFound')}</div>
            )}
            {filtered.map(v=>(
              <button key={v.imei} onClick={()=>panTo(v)}
                style={{ width:'100%', textAlign:'left', background:'none', border:'none', padding:0, cursor:'pointer' }}>
                <div style={{ display:'flex', alignItems:'center', gap:12, padding:'12px 2px', borderBottom:'1px solid '+C.border }}>
                  <IconBox icon={Car} color={sc(vStatus(v))} bg={sb(vStatus(v))} size={20}/>
                  <div style={{ flex:1, minWidth:0 }}>
                    <div style={{ color:C.navy, fontWeight:700, fontSize:14, overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' }}>{dName(v)}</div>
                    <div style={{ color:C.muted, fontSize:12, overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' }}>{v.name} · {v.plate} · {Math.round(v.speed||0)} km/h</div>
                  </div>
                  <Pill label={tStatus(vStatus(v))+sinceSuffix(v)} color={sc(vStatus(v))} bg={sb(vStatus(v))}/>
                  <ChevronRight size={16} color={C.faint} style={{ flexShrink:0 }}/>
                </div>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}

/* ════════════════════════════════════════════════════════════
   VEHICLES
════════════════════════════════════════════════════════════ */
function VehiclesScreen() {
  const { data:vehicles, loading, refresh } = useApi(api.vehicles.list)
  useEffect(()=>{ const id=setInterval(refresh,5000); return()=>clearInterval(id) },[refresh])
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState('all')
  const filtered = vehicles.filter(v=>(!search||v.name?.toLowerCase().includes(search.toLowerCase())||v.plate?.includes(search)||v.owner?.toLowerCase().includes(search.toLowerCase()))&&(filter==='all'||vStatus(v)===filter))
  return (
    <Screen>
      <div style={{ padding:'12px 14px 6px', position:'sticky', top:0, background:C.bg, zIndex:10 }}>
        <SearchBar value={search} onChange={setSearch} placeholder={t('mobile.searchVehicles')}/>
        <div style={{ display:'flex', gap:7, overflowX:'auto', padding:'10px 0 2px' }}>
          {['all','moving','stopped','offline'].map(f=>(
            <button key={f} onClick={()=>setFilter(f)} style={{ padding:'5px 14px', borderRadius:20, border:filter===f?'none':'1px solid '+C.border, cursor:'pointer', fontSize:12, fontWeight:600, whiteSpace:'nowrap', background:filter===f?C.navy:C.card, color:filter===f?'white':C.muted, flexShrink:0 }}>
              {t('status.'+f)} ({f==='all'?vehicles.length:vehicles.filter(v=>vStatus(v)===f).length})
            </button>
          ))}
          {loading && <div style={{ display:'flex', alignItems:'center', paddingLeft:8 }}><Spinner size={16}/></div>}
        </div>
      </div>
      <div style={{ padding:'6px 14px' }}>
        {loading && filtered.length===0 ? <VehicleSkel/> : (
          <>
            {filtered.map(v=>(
              <Card key={v.imei} style={{ marginBottom:10 }}>
                <div style={{ padding:'14px' }}>
                  <Row style={{ marginBottom:12 }}>
                    <IconBox icon={Car} color={sc(vStatus(v))} bg={sb(vStatus(v))} size={22}/>
                    <div style={{ flex:1, minWidth:0 }}>
                      <div style={{ color:C.navy, fontWeight:800, fontSize:15, overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' }}>{dName(v)}</div>
                      <div style={{ color:C.muted, fontSize:12, overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' }}>{v.name} · {v.plate}</div>
                    </div>
                    <Pill label={tStatus(vStatus(v))+sinceSuffix(v)} color={sc(vStatus(v))} bg={sb(vStatus(v))}/>
                  </Row>
                  <div style={{ display:'grid', gridTemplateColumns:'repeat(4,1fr)', gap:6 }}>
                    {[[t('mobile.speed'),Math.round(v.speed||0)+' km/h',Gauge,v.speed>0?C.green:C.faint],[t('mobile.battery'),v.battery==null?'—':v.battery+'%',Battery,v.battery==null?C.faint:v.battery<20?C.red:C.green],[t('mobile.signal'),v.signal==null?'—':v.signal+'/4',Wifi,C.blue],['IMEI','..'+v.imei?.slice(-4),Cpu,C.muted]].map(([l,val,Icon,col])=>(
                      <div key={l} style={{ background:C.bg, borderRadius:9, padding:'8px 4px', textAlign:'center' }}>
                        <Icon size={13} color={col} style={{ margin:'0 auto 3px' }}/>
                        <div style={{ color:C.navy, fontWeight:700, fontSize:11, overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' }}>{val}</div>
                        <div style={{ color:C.faint, fontSize:9 }}>{l}</div>
                      </div>
                    ))}
                  </div>
                </div>
              </Card>
            ))}
            {!loading && filtered.length===0 && <div style={{ textAlign:'center', padding:40, color:C.faint }}>{t('mobile.noVehiclesFound')}</div>}
          </>
        )}
      </div>
    </Screen>
  )
}

/* ════════════════════════════════════════════════════════════
   ALERTS
════════════════════════════════════════════════════════════ */
function AlertsScreen() {
  const { data:alerts, setData:setAlerts, loading } = useApi(api.alerts.list)
  const unread = alerts.filter(a=>a.status==='unread').length
  const markAll = async()=>{ try{await api.alerts.markAllRead();setAlerts(p=>p.map(a=>({...a,status:'read'})))}catch{} }
  const ac = t => t==='Overspeed'?C.red:t==='Geofence'?C.amber:t==='Night Driving'?'#7C3AED':t==='Offline'?C.faint:C.blue
  const ab = t => t==='Overspeed'?C.redL:t==='Geofence'?C.amberL:t==='Night Driving'?'#F5F3FF':t==='Offline'?'#F8FAFC':C.blueL
  return (
    <Screen>
      <div style={{ background:C.card, borderBottom:'1px solid '+C.border, padding:'14px', display:'flex', alignItems:'center', justifyContent:'space-between' }}>
        <div>
          <div style={{ display:'flex', alignItems:'center', gap:8 }}>
            <div style={{ color:C.navy, fontWeight:800, fontSize:18 }}>Alerts</div>
            {loading && <Spinner size={16}/>}
          </div>
          {unread>0 && <div style={{ color:C.red, fontSize:12, fontWeight:600 }}>{unread} unread</div>}
        </div>
        {unread>0 && (
          <button onClick={markAll} style={{ display:'flex', alignItems:'center', gap:6, padding:'8px 14px', background:C.blueL, border:'none', borderRadius:10, color:C.blue, fontWeight:600, fontSize:13, cursor:'pointer' }}>
            <Check size={14}/> Mark all read
          </button>
        )}
      </div>
      <div style={{ padding:'12px 14px' }}>
        {loading && alerts.length===0 ? <ListSkel n={3}/> : (
          <>
            {alerts.length===0 && (
              <div style={{ textAlign:'center', padding:52 }}>
                <div style={{ width:60, height:60, borderRadius:18, background:C.greenL, display:'flex', alignItems:'center', justifyContent:'center', margin:'0 auto 14px' }}><Check size={28} color={C.green}/></div>
                <div style={{ color:C.navy, fontWeight:700, fontSize:17, marginBottom:6 }}>All Clear!</div>
                <div style={{ color:C.faint, fontSize:13 }}>No alerts at this time.</div>
              </div>
            )}
            {alerts.map(a=>(
              <Card key={a.alert_id} style={{ marginBottom:10, borderLeft:'4px solid '+(a.status==='unread'?ac(a.type):C.border), opacity:a.status==='read'?.7:1 }}>
                <div style={{ padding:'13px' }}>
                  <Row>
                    <div style={{ width:40, height:40, borderRadius:11, background:ab(a.type), display:'flex', alignItems:'center', justifyContent:'center', flexShrink:0 }}>
                      <AlertTriangle size={18} color={ac(a.type)}/>
                    </div>
                    <div style={{ flex:1, minWidth:0 }}>
                      <Row style={{ gap:6, marginBottom:3 }}>
                        <span style={{ color:ac(a.type), fontWeight:700, fontSize:13 }}>{a.type}</span>
                        {a.status==='unread' && <span style={{ width:7, height:7, borderRadius:'50%', background:C.red, display:'inline-block', flexShrink:0 }}/>}
                      </Row>
                      <div style={{ color:C.navy, fontWeight:600, fontSize:14, marginBottom:2, overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' }}>{a.vehicle||'Vehicle'}</div>
                      <div style={{ color:C.muted, fontSize:12 }}>{a.description||a.location||'—'}</div>
                      <div style={{ display:'flex', gap:12, marginTop:5, fontSize:11, color:C.faint }}>
                        <span><Clock size={10}/> {a.alert_time}</span>
                        {a.speed>0 && <span><Gauge size={10}/> {a.speed} km/h</span>}
                      </div>
                    </div>
                  </Row>
                </div>
              </Card>
            ))}
          </>
        )}
      </div>
    </Screen>
  )
}

/* ════════════════════════════════════════════════════════════
   DRIVERS
════════════════════════════════════════════════════════════ */
function DriversScreen({ onBack }) {
  const confirm = useConfirm()
  const toast   = useToast()
  const { data:drivers, setData:setDrivers, loading } = useApi(api.drivers.list)
  const { data:vehicles } = useApi(api.vehicles.list)
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState('all')
  const [sheet,  setSheet]  = useState(null)   // null | 'add' | 'edit' | 'view'
  const [form,   setForm]   = useState({ name:'', phone:'', license:'', status:'active' })
  const [editId, setEditId] = useState(null)
  const [viewing,setViewing]= useState(null)
  const [saving, setSaving] = useState(false)

  const vehicleFor = name => vehicles.find(v=>v.owner===name) || null

  const stats = {
    total:    drivers.length,
    active:   drivers.filter(d=>d.status==='active').length,
    assigned: drivers.filter(d=>vehicleFor(d.name)).length,
  }

  const filtered = drivers.filter(d=>{
    const q = search.toLowerCase()
    const veh = vehicleFor(d.name)
    const matchSearch = !q || d.name?.toLowerCase().includes(q) || d.phone?.includes(q) || veh?.name?.toLowerCase().includes(q)
    const matchFilter = filter==='all' || d.status===filter
    return matchSearch && matchFilter
  })

  const openAdd  = () => { setForm({ name:'', phone:'', license:'', status:'active' }); setEditId(null); setSheet('add') }
  const openEdit = d  => { setForm({ name:d.name||'', phone:d.phone||'', license:d.license||'', status:d.status||'active' }); setEditId(d.driver_id); setSheet('edit') }
  const openView = d  => { setViewing(d); setSheet('view') }
  const close    = () => { setSheet(null); setViewing(null); setEditId(null) }

  const save = async () => {
    if (!form.name.trim()) return
    setSaving(true)
    try {
      if (sheet === 'add') {
        const r = await api.drivers.create({ ...form, name:form.name.trim() })
        setDrivers(p=>[r,...p])
      } else {
        await api.drivers.update(editId, { ...form, name:form.name.trim() })
        setDrivers(p=>p.map(d=>d.driver_id===editId ? { ...d, ...form } : d))
      }
      close()
      toast('Saved successfully.', 'success')
    } catch(e) { toast(e.message, 'error') }
    finally { setSaving(false) }
  }

  const del = async id => {
    if (!(await confirm(t('mobile.confirmDeleteDriver'), { danger: true }))) return
    try { await api.drivers.delete(id); setDrivers(p=>p.filter(d=>d.driver_id!==id)); toast('Deleted.', 'success') }
    catch(e) { toast(e.message, 'error') }
  }

  return (
    <Screen>
      <Bar title={t('nav.drivers')} onBack={onBack} loading={loading} action={<IconBtn icon={Plus} color="white" bg={C.blue} onClick={openAdd}/>}/>

      <div style={{ padding:'12px 14px 0' }}>
        {!loading && drivers.length>0 && (
          <div style={{ display:'grid', gridTemplateColumns:'repeat(3,1fr)', gap:8, marginBottom:12 }}>
            {[[t('mobile.total'),stats.total,Users,C.blue],[t('status.active'),stats.active,CheckCircle,C.green],[t('mobile.withVehicle'),stats.assigned,Car,C.amber]].map(([l,v,Icon,col])=>(
              <div key={l} style={{ background:C.card, borderRadius:14, padding:'10px 8px', border:'1px solid '+C.border, textAlign:'center' }}>
                <Icon size={15} color={col} style={{ margin:'0 auto 4px' }}/>
                <div style={{ color:C.navy, fontWeight:800, fontSize:17 }}>{v}</div>
                <div style={{ color:C.faint, fontSize:10 }}>{l}</div>
              </div>
            ))}
          </div>
        )}
        <SearchBar value={search} onChange={setSearch} placeholder={t('mobile.searchDrivers')}/>
        <div style={{ display:'flex', gap:7, overflowX:'auto', padding:'10px 0 4px' }}>
          {['all','active','inactive'].map(f=>(
            <button key={f} onClick={()=>setFilter(f)}
              style={{ padding:'6px 14px', borderRadius:20, border:filter===f?'none':'1px solid '+C.border, cursor:'pointer', fontSize:12, fontWeight:600, whiteSpace:'nowrap', background:filter===f?C.navy:C.card, color:filter===f?'white':C.muted, flexShrink:0 }}>
              {t('status.'+f)}{f!=='all' && ' ('+(f==='active'?stats.active:drivers.length-stats.active)+')'}
            </button>
          ))}
        </div>
      </div>

      <div style={{ padding:'6px 14px' }}>
        {loading && drivers.length===0 ? <ListSkel n={4}/> : (
          <>
            {filtered.map(d=>{
              const veh    = vehicleFor(d.name)
              const active = d.status==='active'
              return (
                <Card key={d.driver_id} style={{ marginBottom:10, padding:'14px' }}>
                  <button onClick={()=>openView(d)} style={{ width:'100%', textAlign:'left', background:'none', border:'none', padding:0, cursor:'pointer' }}>
                    <Row style={{ marginBottom:12 }}>
                      <MiniAvatar name={d.name}/>
                      <div style={{ flex:1, minWidth:0 }}>
                        <div style={{ color:C.navy, fontWeight:700, fontSize:15, overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' }}>{d.name}</div>
                        <div style={{ color:C.muted, fontSize:12, overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' }}>
                          {veh ? veh.name+' · '+veh.plate : t('mobile.unassigned')}
                        </div>
                      </div>
                      <Pill label={tStatus(d.status)} color={active?C.green:C.faint} bg={active?C.greenL:C.bg}/>
                    </Row>
                  </button>
                  <div style={{ display:'flex', gap:8 }}>
                    {d.phone ? (
                      <a href={'tel:'+d.phone} style={{ flex:1, display:'flex', alignItems:'center', justifyContent:'center', gap:6, background:C.greenL, color:C.green, padding:'9px', borderRadius:10, fontSize:12.5, fontWeight:700, textDecoration:'none' }}>
                        <Phone size={13}/> {d.phone}
                      </a>
                    ) : (
                      <div style={{ flex:1, display:'flex', alignItems:'center', justifyContent:'center', color:C.faint, fontSize:12 }}>{t('mobile.noPhone')}</div>
                    )}
                    <IconBtn icon={Edit} color={C.blue} bg={C.blueL} onClick={()=>openEdit(d)}/>
                    <IconBtn icon={Trash2} color={C.red} bg={C.redL} onClick={()=>del(d.driver_id)}/>
                  </div>
                </Card>
              )
            })}
            {!loading && filtered.length===0 && (
              <div style={{ textAlign:'center', padding:48 }}>
                <User size={38} color={C.faint} style={{ margin:'0 auto 12px' }}/>
                <div style={{ color:C.navy, fontWeight:600, fontSize:16, marginBottom:6 }}>
                  {search||filter!=='all' ? t('mobile.noDriversFound') : t('mobile.noDrivers')}
                </div>
                <div style={{ color:C.faint, fontSize:13 }}>
                  {search||filter!=='all' ? t('mobile.tryDifferentSearch') : t('mobile.tapAddDriver')}
                </div>
              </div>
            )}
          </>
        )}
      </div>

      {sheet==='view' && viewing && (() => {
        const veh = vehicleFor(viewing.name)
        return (
          <Sheet title={viewing.name} onClose={close}>
            <Row style={{ marginBottom:18 }}>
              <MiniAvatar name={viewing.name} size={50}/>
              <div style={{ flex:1, minWidth:0 }}>
                <div style={{ color:C.navy, fontWeight:800, fontSize:16, overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' }}>{viewing.name}</div>
                <div style={{ marginTop:4 }}><Pill label={tStatus(viewing.status)} color={viewing.status==='active'?C.green:C.faint} bg={viewing.status==='active'?C.greenL:C.bg}/></div>
              </div>
            </Row>
            {[[t('mobile.phone'),viewing.phone||'—'],[t('mobile.license'),viewing.license||'—'],[t('mobile.vehicle'),veh?veh.name+' — '+veh.plate:t('mobile.unassigned')]].map(([l,v])=>(
              <div key={l} style={{ display:'flex', justifyContent:'space-between', padding:'11px 0', borderBottom:'1px solid '+C.border, fontSize:13 }}>
                <span style={{ color:C.faint }}>{l}</span>
                <span style={{ color:C.navy, fontWeight:600 }}>{v}</span>
              </div>
            ))}
            <div style={{ display:'flex', gap:10, marginTop:20 }}>
              <GhostBtn label={t('common.close')} onClick={close}/>
              <PrimaryBtn label={t('common.edit')} onClick={()=>openEdit(viewing)}/>
            </div>
          </Sheet>
        )
      })()}

      {(sheet==='add'||sheet==='edit') && (
        <Sheet title={sheet==='add'?t('mobile.addDriver'):t('mobile.editDriver')} onClose={close}>
          <Field label={t('mobile.driverName')+' *'}><TInput value={form.name} onChange={v=>setForm(f=>({...f,name:v}))} placeholder="e.g. Dara Sok"/></Field>
          <Field label={t('mobile.phoneNumber')} hint={t('common.optional')}><TInput value={form.phone} onChange={v=>setForm(f=>({...f,phone:v}))} placeholder="e.g. 012-345-678" type="tel"/></Field>
          <Field label={t('mobile.licenseNumber')} hint={t('common.optional')}><TInput value={form.license} onChange={v=>setForm(f=>({...f,license:v}))} placeholder="e.g. KH-123456"/></Field>
          <Field label={t('common.status')}>
            <div style={{ display:'flex', gap:10 }}>
              {['active','inactive'].map(s=>(
                <button key={s} type="button" onClick={()=>setForm(f=>({...f,status:s}))}
                  style={{ flex:1, padding:'11px', border:'2px solid '+(form.status===s?(s==='active'?C.green:C.faint):C.border), borderRadius:11, background:form.status===s?(s==='active'?C.greenL:C.bg):C.card, cursor:'pointer', display:'flex', alignItems:'center', justifyContent:'center', gap:7 }}>
                  {form.status===s ? <CheckCircle size={14} color={s==='active'?C.green:C.muted}/> : <AlertCircle size={14} color={C.faint}/>}
                  <span style={{ fontWeight:700, fontSize:13, color:form.status===s?(s==='active'?C.green:C.muted):C.faint }}>{t('status.'+s)}</span>
                </button>
              ))}
            </div>
          </Field>
          {sheet==='edit' && (
            <div style={{ background:C.bg, borderRadius:12, padding:'12px 14px', marginBottom:20, border:'1px solid '+C.border, display:'flex', gap:10, alignItems:'flex-start' }}>
              <Car size={14} color={C.faint} style={{ marginTop:1, flexShrink:0 }}/>
              <div>
                <div style={{ color:C.navy, fontSize:12.5, fontWeight:600 }}>{vehicleFor(form.name) ? vehicleFor(form.name).name+' — '+vehicleFor(form.name).plate : t('mobile.unassigned')}</div>
                <div style={{ color:C.faint, fontSize:11, marginTop:2 }}>{t('mobile.vehicleAssignHint')}</div>
              </div>
            </div>
          )}
          <div style={{ display:'flex', gap:10 }}>
            <GhostBtn label={t('common.cancel')} onClick={close}/>
            <PrimaryBtn label={saving?t('common.loading'):(sheet==='add'?t('mobile.addDriver'):t('common.save'))} onClick={save} disabled={saving||!form.name.trim()}/>
          </div>
        </Sheet>
      )}
    </Screen>
  )
}

/* ════════════════════════════════════════════════════════════
   GPS DEVICES
════════════════════════════════════════════════════════════ */
function DevicesScreen({ onBack }) {
  const toast = useToast()
  const { data:devices, setData:setDevices, loading } = useApi(api.devices.list)
  const [open,   setOpen]   = useState(false)
  const [form,   setForm]   = useState({ imei:'', model:'GPS', sim_number:'', vehicle:'', protocol:'GT06', gps_status:'offline' })
  const [saving, setSaving] = useState(false)
  const col = s => s==='online'?C.green:s==='offline'?C.faint:C.amber
  const save = async()=>{
    if(!form.imei||form.imei.length!==15){toast('IMEI must be 15 digits', 'warning');return}; setSaving(true)
    try{ const r=await api.devices.create({...form,last_connection:'',last_update:''}); setDevices(p=>[...p,r]); setOpen(false); setForm({imei:'',model:'GPS',sim_number:'',vehicle:'',protocol:'GT06',gps_status:'offline'}); toast('Added successfully.', 'success') }catch(e){toast(e.message, 'error')}finally{setSaving(false)}
  }
  const handleSIM=raw=>{ const d=raw.replace(/\D/g,'').slice(0,9); let fmt=d; if(d.length>6)fmt=d.slice(0,3)+'-'+d.slice(3,6)+'-'+d.slice(6); else if(d.length>3)fmt=d.slice(0,3)+'-'+d.slice(3); setForm(f=>({...f,sim_number:fmt})) }
  return (
    <Screen>
      <Bar title={t('nav.devices')} onBack={onBack} loading={loading} action={<IconBtn icon={Plus} color="white" bg={C.blue} onClick={()=>setOpen(true)}/>}/>
      <div style={{ padding:'12px 14px' }}>
        {loading && devices.length===0 ? <ListSkel n={3}/> : (
          <>
            {devices.map(d=>(
              <Card key={d.device_id} style={{ marginBottom:10, padding:'14px' }}>
                <Row style={{ marginBottom:12 }}>
                  <IconBox icon={Cpu} color={C.blue} bg={C.blueL}/>
                  <div style={{ flex:1, minWidth:0 }}>
                    <div style={{ color:C.navy, fontWeight:700, fontSize:15, overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' }}>{d.model||'GPS Device'}</div>
                    <div style={{ color:C.muted, fontSize:11, fontFamily:'monospace' }}>{d.imei}</div>
                  </div>
                  <Pill label={d.gps_status} color={col(d.gps_status)} bg={col(d.gps_status)+'18'}/>
                </Row>
                <div style={{ display:'grid', gridTemplateColumns:'repeat(3,1fr)', gap:7 }}>
                  {[['SIM',d.sim_number||'—',Phone],['Vehicle',d.vehicle||'Unassigned',Car],['Protocol',d.protocol||'—',Wifi]].map(([l,v,Icon])=>(
                    <div key={l} style={{ background:C.bg, borderRadius:9, padding:'9px 6px', textAlign:'center' }}>
                      <Icon size={13} color={C.blue} style={{ margin:'0 auto 4px' }}/>
                      <div style={{ color:C.navy, fontWeight:600, fontSize:11, overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' }}>{v}</div>
                      <div style={{ color:C.faint, fontSize:9 }}>{l}</div>
                    </div>
                  ))}
                </div>
              </Card>
            ))}
            {!loading && devices.length===0 && (
              <div style={{ textAlign:'center', padding:48 }}>
                <Cpu size={38} color={C.faint} style={{ margin:'0 auto 12px' }}/>
                <div style={{ color:C.navy, fontWeight:600, fontSize:16, marginBottom:6 }}>No GPS Devices</div>
                <div style={{ color:C.faint, fontSize:13 }}>Tap + to add your GPS device</div>
              </div>
            )}
          </>
        )}
      </div>
      {open && (
        <Sheet title="Add GPS Device" onClose={()=>setOpen(false)}>
          <Field label="IMEI *" hint="15 digits from device label">
            <TInput value={form.imei} onChange={v=>setForm(f=>({...f,imei:v.replace(/\D/g,'').slice(0,15)}))} placeholder="e.g. 865784056472668" mono/>
            {form.imei.length>0 && (
              <div style={{ marginTop:6, fontSize:13, fontWeight:600, color:form.imei.length===15?C.green:C.red }}>
                {form.imei.length===15?'✓ Valid IMEI':form.imei.length+' / 15 digits'}
              </div>
            )}
          </Field>
          <Field label="Device Model"><TInput value={form.model} onChange={v=>setForm(f=>({...f,model:v}))} placeholder="e.g. GPS, GT06 Tracker"/></Field>
          <Field label="SIM Number"><TInput value={form.sim_number} onChange={handleSIM} placeholder="e.g. 070-758-528" type="tel"/></Field>
          <Field label="Assigned Vehicle"><TInput value={form.vehicle} onChange={v=>setForm(f=>({...f,vehicle:v}))} placeholder="e.g. Ford, Toyota Camry"/></Field>
          <Field label="Protocol">
            <TSelect value={form.protocol} onChange={v=>setForm(f=>({...f,protocol:v}))}>
              {['GT06','TK103','H02','GT02','Other'].map(p=><option key={p} value={p}>{p}</option>)}
            </TSelect>
          </Field>
          <div style={{ background:C.blueL, borderRadius:12, padding:'14px', marginBottom:20, border:'1px solid '+C.border }}>
            <div style={{ color:C.blue, fontWeight:700, fontSize:13, marginBottom:6 }}>📡 After adding — send SMS:</div>
            {['APN#metfone#','803#203.189.137.58#5023#','805#10#'].map(cmd=>(
              <div key={cmd} style={{ background:'white', borderRadius:8, padding:'8px 12px', marginBottom:6, fontFamily:'monospace', fontSize:13, color:C.navy }}>{cmd}</div>
            ))}
            <div style={{ color:C.muted, fontSize:12, marginTop:4 }}>Send each SMS to your GPS device SIM</div>
          </div>
          <div style={{ display:'flex', gap:10 }}>
            <GhostBtn label="Cancel" onClick={()=>setOpen(false)}/>
            <PrimaryBtn label={saving?'Saving...':'Add Device'} onClick={save} disabled={saving||form.imei.length!==15}/>
          </div>
        </Sheet>
      )}
    </Screen>
  )
}

/* ════════════════════════════════════════════════════════════
   USERS
════════════════════════════════════════════════════════════ */
function UsersScreen({ onBack }) {
  const confirm = useConfirm()
  const toast   = useToast()
  const { data:users, setData:setUsers, loading } = useApi(api.clients.list)
  const [search,   setSearch]   = useState('')
  const [open,     setOpen]     = useState(false)
  const [form,     setForm]     = useState({ username:'', email:'', password:'', role:'staff' })
  const [showPass, setShowPass] = useState(false)
  const [saving,   setSaving]   = useState(false)
  const filtered = users.filter(u=>!search||u.name?.toLowerCase().includes(search.toLowerCase())||u.username?.includes(search))
  const ALL_P = ['dashboard','live','vehicles','history','alerts','geofences','reports','devices','users','settings','maintenance','fuel']
  const save = async()=>{
    if(!form.username||!form.email||!form.password)return; setSaving(true)
    try{ const r=await api.clients.create({...form,name:form.username.replace(/\b\w/g,c=>c.toUpperCase()),status:'active',permissions:form.role==='admin'?ALL_P:[]}); setUsers(p=>[...p,r]); setOpen(false); setForm({username:'',email:'',password:'',role:'staff'}); toast('Added successfully.', 'success') }catch(e){toast(e.message, 'error')}finally{setSaving(false)}
  }
  const del = async id=>{ if(!(await confirm('Delete user?', { danger: true })))return; try{await api.clients.delete(id);setUsers(p=>p.filter(u=>u.client_id!==id));toast('Deleted.', 'success')}catch(e){toast(e.message, 'error')} }
  return (
    <Screen>
      <Bar title={t('nav.users')} onBack={onBack} loading={loading} action={<IconBtn icon={Plus} color="white" bg={C.blue} onClick={()=>setOpen(true)}/>}/>
      <div style={{ padding:'12px 14px 6px' }}><SearchBar value={search} onChange={setSearch} placeholder="Search users..."/></div>
      <div style={{ padding:'6px 14px' }}>
        {loading && users.length===0 ? <ListSkel n={4}/> : (
          <>
            {filtered.map(u=>(
              <Card key={u.client_id} style={{ marginBottom:10, padding:'14px' }}>
                <Row>
                  <div style={{ width:44, height:44, borderRadius:12, background:u.role==='admin'?C.navy:C.blueL, display:'flex', alignItems:'center', justifyContent:'center', flexShrink:0 }}>
                    {u.role==='admin'?<Shield size={20} color="white"/>:<User size={20} color={C.blue}/>}
                  </div>
                  <div style={{ flex:1, minWidth:0 }}>
                    <div style={{ color:C.navy, fontWeight:700, fontSize:15, overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' }}>{u.name||u.username}</div>
                    <div style={{ color:C.muted, fontSize:12, overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' }}>@{u.username} · {u.email}</div>
                    <div style={{ display:'flex', gap:6, marginTop:5, flexWrap:'wrap' }}>
                      <Pill label={u.name||u.role} color={u.role==='admin'?'white':C.blue} bg={u.role==='admin'?C.navy:C.blueL}/>
                      <Pill label={u.status} color={u.status==='active'?C.green:C.red} bg={u.status==='active'?C.greenL:C.redL}/>
                    </div>
                  </div>
                  <IconBtn icon={Trash2} color={C.red} bg={C.redL} onClick={()=>del(u.client_id)}/>
                </Row>
              </Card>
            ))}
            {!loading && filtered.length===0 && (
              <div style={{ textAlign:'center', padding:48 }}>
                <User size={38} color={C.faint} style={{ margin:'0 auto 12px' }}/>
                <div style={{ color:C.navy, fontWeight:600, fontSize:16, marginBottom:6 }}>No Users</div>
                <div style={{ color:C.faint, fontSize:13 }}>Tap + to add a user</div>
              </div>
            )}
          </>
        )}
      </div>
      {open && (
        <Sheet title="Add User" onClose={()=>setOpen(false)}>
          <Field label="Username *"><TInput value={form.username} onChange={v=>setForm(f=>({...f,username:v}))} placeholder="e.g. dara_sok"/></Field>
          <Field label="Email *"><TInput value={form.email} onChange={v=>setForm(f=>({...f,email:v}))} placeholder="dara@kvh.com" type="email"/></Field>
          <Field label="Password *">
            <div style={{ position:'relative' }}>
              <input type={showPass?'text':'password'} value={form.password} onChange={e=>setForm(f=>({...f,password:e.target.value}))} placeholder="Set password"
                style={{ width:'100%', padding:'13px 48px 13px 14px', border:'1px solid '+C.border, borderRadius:10, fontSize:16, color:C.navy, outline:'none', boxSizing:'border-box' }}/>
              <button type="button" onClick={()=>setShowPass(p=>!p)} style={{ position:'absolute', right:14, top:'50%', transform:'translateY(-50%)', background:'none', border:'none', cursor:'pointer', color:C.faint, display:'flex' }}>
                {showPass?<EyeOff size={18}/>:<Eye size={18}/>}
              </button>
            </div>
          </Field>
          <Field label="Role">
            <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:10 }}>
              {[['admin','Admin','Full access'],['staff','Staff','Limited access']].map(([r,l,d])=>(
                <button key={r} onClick={()=>setForm(f=>({...f,role:r}))} style={{ padding:'14px 12px', border:'2px solid '+(form.role===r?C.blue:C.border), borderRadius:12, background:form.role===r?C.blueL:'white', cursor:'pointer', textAlign:'center' }}>
                  <div style={{ color:form.role===r?C.blue:C.navy, fontWeight:700, fontSize:15, marginBottom:3 }}>{l}</div>
                  <div style={{ color:C.faint, fontSize:12 }}>{d}</div>
                </button>
              ))}
            </div>
          </Field>
          <div style={{ background:C.blueL, borderRadius:12, padding:'12px 14px', marginBottom:20, border:'1px solid '+C.border }}>
            <div style={{ color:C.blue, fontWeight:700, fontSize:13, marginBottom:3 }}>ℹ️ About Roles</div>
            <div style={{ color:C.muted, fontSize:13 }}><b>Admin</b> — full access.<br/><b>Staff</b> — limited, set from desktop.</div>
          </div>
          <div style={{ display:'flex', gap:10 }}>
            <GhostBtn label="Cancel" onClick={()=>setOpen(false)}/>
            <PrimaryBtn label={saving?'Saving...':'Add User'} onClick={save} disabled={saving||!form.username||!form.email||!form.password}/>
          </div>
        </Sheet>
      )}
    </Screen>
  )
}

/* ════════════════════════════════════════════════════════════
   REPORTS
════════════════════════════════════════════════════════════ */
const REPORT_BADGE_MOB = {
  xlsx: { fg: C.green, bg: C.greenL },
  pdf:  { fg: C.red,   bg: C.redL   },
  html: { fg: C.blue,  bg: C.blueL  },
}

function ReportsScreen({ onBack }) {
  const toast   = useToast()
  const confirm = useConfirm()
  const { data:vehicles }                          = useApi(api.vehicles.list)
  const { data:reportsRaw, setData:setReportsRaw, loading:rL } = useApi(() => api.reports.list())
  const { data:customTypes, setData:setCustomTypes }           = useApi(() => api.reportTypes.list().catch(() => []))

  const [tab,     setTab]     = useState('reports') // 'reports' | 'overview'
  const [open,    setOpen]    = useState(false)      // new-report sheet
  const [viewing, setViewing] = useState(null)       // { report, data } for an HTML-format report
  const [busyId,  setBusyId]  = useState(null)       // report id currently (re)generating

  const reports = reportsRaw.map(fromApiReport).sort((a,b) => new Date(b.createdAt||0) - new Date(a.createdAt||0))

  // Build (or rebuild) one saved report's rows and either download the
  // file (xlsx/pdf) or open it in the in-app viewer (html) — same
  // behaviour as desktop's "run now".
  const run = async report => {
    setBusyId(report.id)
    try {
      const data = await buildReportRows(report, vehicles)
      const filename = report.title.replace(/[^\w.-]+/g, '_')
      const subtitle = `${report.typeLabel || TYPE_LABEL[report.type] || report.type} · ${report.from} → ${report.to}`
      if (report.format === 'xlsx')      await downloadXLSX(`${filename}.xlsx`, data.rows, data.headers, report.title, report.title)
      else if (report.format === 'pdf')  await downloadPDF(`${filename}.pdf`, report.title, data.headers, data.rows, subtitle)
      else                                setViewing({ report, data })
    } catch (e) {
      toast(e.message || 'Could not build report', 'error')
    } finally {
      setBusyId(null)
    }
  }

  const addReport = async draft => {
    setOpen(false)
    try {
      const saved = await api.reports.create(toApiReport(draft))
      setReportsRaw(prev => [saved, ...prev])
      run(fromApiReport(saved))
    } catch (e) {
      toast(e.message || 'Could not save report', 'error')
    }
  }

  const removeReport = async r => {
    if (!(await confirm(`Delete "${r.title}"?`, { danger: true }))) return
    setReportsRaw(prev => prev.filter(x => x.id !== r.id))
    api.reports.delete(r.id).catch(() => {})
    toast('Deleted.', 'success')
  }

  return (
    <Screen>
      <Bar title={t('nav.reports')} onBack={onBack} loading={rL}
        action={<IconBtn icon={Plus} color="white" bg={C.blue} onClick={() => setOpen(true)}/>}
      />

      <div style={{ padding:'10px 14px 4px', display:'flex', gap:6 }}>
        {[['reports','My Reports'],['overview','Overview']].map(([id,l]) => (
          <button key={id} onClick={() => setTab(id)}
            style={{ padding:'6px 16px', borderRadius:20, border:tab===id?'none':'1px solid '+C.border, cursor:'pointer', fontSize:12.5, fontWeight:700, background:tab===id?C.navy:C.card, color:tab===id?'white':C.muted }}>
            {l}
          </button>
        ))}
      </div>

      {tab === 'overview' ? <ReportsOverview/> : (
        <div style={{ padding:'10px 14px 14px' }}>
          {rL && <ListSkel n={3}/>}
          {!rL && reports.map(r => {
            const badge = REPORT_BADGE_MOB[r.format] || REPORT_BADGE_MOB.html
            const busy  = busyId === r.id
            const count = r.deviceCount || r.devices.length
            return (
              <Card key={r.id} style={{ marginBottom:10, padding:14 }}>
                <Row style={{ alignItems:'flex-start' }}>
                  <div style={{ width:40, height:40, borderRadius:11, background:badge.bg, display:'flex', alignItems:'center', justifyContent:'center', flexShrink:0 }}>
                    <FileText size={18} color={badge.fg}/>
                  </div>
                  <div style={{ flex:1, minWidth:0 }}>
                    <div style={{ color:C.navy, fontWeight:700, fontSize:14, overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' }}>{r.title}</div>
                    <div style={{ color:C.muted, fontSize:11.5, marginTop:2 }}>{r.typeLabel || TYPE_LABEL[r.type] || r.type}</div>
                    <div style={{ color:C.faint, fontSize:11, marginTop:2 }}>{r.from} → {r.to} · {count} device{count===1?'':'s'}</div>
                  </div>
                  <Pill label={FORMAT_LABEL[r.format] || r.format} color={badge.fg} bg={badge.bg}/>
                </Row>
                <div style={{ display:'flex', gap:8, marginTop:12 }}>
                  <button onClick={() => run(r)} disabled={busy}
                    style={{ flex:1, display:'flex', alignItems:'center', justifyContent:'center', gap:6, padding:'9px', borderRadius:9, border:'none', background:C.blueL, color:C.blue, fontWeight:700, fontSize:12.5, cursor:busy?'default':'pointer', opacity:busy?.6:1 }}>
                    {busy ? <Spinner size={13}/> : (r.format==='html' ? <Eye size={13}/> : <Download size={13}/>)}
                    {r.format==='html' ? 'View' : 'Download'}
                  </button>
                  <IconBtn icon={Trash2} color={C.red} bg={C.redL} onClick={() => removeReport(r)}/>
                </div>
              </Card>
            )
          })}
          {!rL && reports.length === 0 && (
            <div style={{ textAlign:'center', padding:48 }}>
              <FileText size={38} color={C.faint} style={{ margin:'0 auto 12px' }}/>
              <div style={{ color:C.navy, fontWeight:600, fontSize:16, marginBottom:6 }}>No Reports Yet</div>
              <div style={{ color:C.faint, fontSize:13 }}>Tap + to build one</div>
            </div>
          )}
        </div>
      )}

      {open && (
        <NewReportSheet
          vehicles={vehicles}
          customTypes={customTypes}
          setCustomTypes={setCustomTypes}
          onClose={() => setOpen(false)}
          onSave={addReport}
        />
      )}

      {viewing && (
        <ReportViewSheet report={viewing.report} data={viewing.data} onClose={() => setViewing(null)}/>
      )}
    </Screen>
  )
}

// The original static stats dashboard — kept as a quick-glance "Overview"
// tab alongside the real report builder above.
function ReportsOverview() {
  const { data:vehicles, loading:vL } = useApi(api.vehicles.list)
  const { data:alerts,   loading:aL } = useApi(api.alerts.list)
  const loading = vL||aL
  const s = { moving:vehicles.filter(v=>vStatus(v)==='moving').length, stopped:vehicles.filter(v=>vStatus(v)==='stopped').length, offline:vehicles.filter(v=>vStatus(v)==='offline').length, unread:alerts.filter(a=>a.status==='unread').length, overspeed:alerts.filter(a=>a.type==='Overspeed').length, geofence:alerts.filter(a=>a.type==='Geofence').length }
  return (
    <div style={{ padding:'12px 14px' }}>
      {loading ? (
        <>
          <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:10, marginBottom:18 }}>
            {[0,1,2,3].map(i=><div key={i} style={{ background:C.card, borderRadius:14, padding:'14px', border:'1px solid '+C.border }}><Skel h={34} r={9} style={{ marginBottom:10 }}/><Skel h={28} r={6}/></div>)}
          </div>
          <ListSkel n={2}/>
        </>
      ) : (
        <>
          <div style={{ color:C.navy, fontWeight:700, fontSize:14, marginBottom:12 }}>Fleet Overview</div>
          <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:10, marginBottom:18 }}>
            {[['Total',vehicles.length,Car,C.blue],['Moving',s.moving,Activity,C.green],['Stopped',s.stopped,Clock,C.amber],['Offline',s.offline,WifiOff,C.faint]].map(([l,v,Icon,col])=>(
              <Card key={l} style={{ padding:'14px' }}>
                <Row style={{ marginBottom:8 }}>
                  <div style={{ width:34, height:34, borderRadius:9, background:col+'18', display:'flex', alignItems:'center', justifyContent:'center' }}><Icon size={17} color={col}/></div>
                  <div style={{ color:C.faint, fontSize:12 }}>{l}</div>
                </Row>
                <div style={{ color:C.navy, fontWeight:800, fontSize:26 }}>{v}</div>
              </Card>
            ))}
          </div>
          <div style={{ color:C.navy, fontWeight:700, fontSize:14, marginBottom:12 }}>Alert Summary</div>
          <Card style={{ marginBottom:18 }}>
            {[['Total Alerts',alerts.length,C.red],['Overspeed',s.overspeed,C.red],['Geofence',s.geofence,C.amber],['Unread',s.unread,C.blue]].map(([l,v,col],i,arr)=>(
              <div key={l} style={{ display:'flex', justifyContent:'space-between', alignItems:'center', padding:'13px 16px', borderBottom:i<arr.length-1?'1px solid '+C.border:'none' }}>
                <Row style={{ gap:10 }}><div style={{ width:8, height:8, borderRadius:'50%', background:col }}/><span style={{ color:C.navy, fontSize:14 }}>{l}</span></Row>
                <span style={{ color:col, fontWeight:800, fontSize:18 }}>{v}</span>
              </div>
            ))}
          </Card>
          <div style={{ color:C.navy, fontWeight:700, fontSize:14, marginBottom:12 }}>Vehicle Status</div>
          <Card style={{ padding:'14px' }}>
            {[['Moving',s.moving,C.green],['Stopped',s.stopped,C.amber],['Offline',s.offline,C.faint]].map(([l,v,col])=>(
              <div key={l} style={{ marginBottom:14 }}>
                <div style={{ display:'flex', justifyContent:'space-between', marginBottom:6 }}>
                  <span style={{ color:C.navy, fontSize:13 }}>{l}</span>
                  <span style={{ color:col, fontWeight:700, fontSize:13 }}>{v} / {vehicles.length}</span>
                </div>
                <div style={{ height:8, background:C.bg, borderRadius:4, overflow:'hidden' }}>
                  <div style={{ height:'100%', width:vehicles.length>0?(v/vehicles.length*100)+'%':'0%', background:col, borderRadius:4, transition:'width .5s' }}/>
                </div>
              </div>
            ))}
          </Card>
        </>
      )}
    </div>
  )
}

// The "New Report" builder sheet — mirrors desktop's ReportModal (title,
// period, type incl. custom types, format, device selection, speed limit,
// stops, metas, skip-blank) using mobile form primitives.
function NewReportSheet({ vehicles, customTypes, setCustomTypes, onClose, onSave }) {
  const toast = useToast()
  const [title, setTitle]   = useState('')
  const [from, setFrom]     = useState(() => { const d=new Date(); d.setDate(d.getDate()-6); return fmtDate(d) })
  const [to, setTo]         = useState(() => fmtDate(new Date()))
  const [type, setType]     = useState('general')
  const [format, setFormat] = useState('html')
  const [devices, setDevices] = useState(vehicles.map(v => v.vehicle_id))
  const [deviceSearch, setDeviceSearch] = useState('')
  const [speedLimit, setSpeedLimit] = useState('')
  const [stops, setStops]   = useState('all')
  const [metas, setMetas]   = useState('none')
  const [skipBlank, setSkipBlank] = useState(false)
  const [columns, setColumns] = useState(DEFAULT_COLUMNS)
  const [addingType, setAddingType] = useState(false)
  const [newTypeName, setNewTypeName] = useState('')
  const [newTypeColumns, setNewTypeColumns] = useState(DEFAULT_COLUMNS)
  const [addingBusy, setAddingBusy] = useState(false)
  const [saving, setSaving] = useState(false)

  const availableColumns = COLUMN_DEFS.filter(c => c.key !== 'overLimit' || Number(speedLimit) > 0)
  const typeLabel = TYPE_LABEL[type] || customTypes.find(ct => ct.key === type)?.label || type
  const canSave = title.trim() && from && to && devices.length > 0 && !saving

  // Picking a previously-created custom type pre-fills the columns it was
  // created with, matching desktop's behaviour.
  useEffect(() => {
    if (!type.startsWith('custom:')) return
    const saved = customTypes.find(ct => ct.key === type)
    if (saved?.columns) setColumns(saved.columns)
  }, [type]) // eslint-disable-line

  const toggleDevice    = id => setDevices(prev => prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id])
  const toggleAllDevices = () => setDevices(prev => prev.length === vehicles.length ? [] : vehicles.map(v => v.vehicle_id))
  const toggleNewTypeColumn = key => setNewTypeColumns(prev => prev.includes(key) ? prev.filter(k => k !== key) : [...prev, key])

  const addCustomType = async () => {
    const name = newTypeName.trim()
    if (!name || addingBusy) return
    setAddingBusy(true)
    try {
      const key = slugifyType(name)
      const saved = await api.reportTypes.create({ key, label: name, columns: newTypeColumns })
      setCustomTypes(prev => [...prev, saved])
      setType(key); setColumns(newTypeColumns)
      setNewTypeName(''); setNewTypeColumns(DEFAULT_COLUMNS); setAddingType(false)
    } catch (e) {
      toast(e.message || 'Could not create type', 'error')
    } finally {
      setAddingBusy(false)
    }
  }

  const save = async () => {
    if (!canSave) return
    setSaving(true)
    try {
      await onSave({
        title: title.trim(), type, typeLabel, format,
        devices, deviceCount: devices.length, from, to,
        speedLimit: speedLimit === '' ? 0 : Number(speedLimit),
        stops, metas, skipBlank,
        columns: availableColumns.map(c => c.key).filter(k => columns.includes(k)),
        schedule: null,
      })
    } finally {
      setSaving(false)
    }
  }

  const filteredVehicles = vehicles.filter(v => {
    if (!deviceSearch) return true
    const q = deviceSearch.toLowerCase()
    return v.name.toLowerCase().includes(q) || (v.plate||'').toLowerCase().includes(q)
  })

  return (
    <Sheet title="New Report" onClose={onClose}>
      <Field label="Title *"><TInput value={title} onChange={setTitle} placeholder="e.g. Weekly fleet summary"/></Field>

      <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:12 }}>
        <Field label="From *"><TInput type="date" value={from} onChange={setFrom}/></Field>
        <Field label="To *"><TInput type="date" value={to} onChange={setTo}/></Field>
      </div>

      <Field label="Type">
        {!addingType ? (
          <TSelect value={type} onChange={v => v === '__new__' ? setAddingType(true) : setType(v)}>
            <option value="general">General information</option>
            <option value="route">Route / Trips</option>
            {customTypes.map(ct => <option key={ct.key} value={ct.key}>{ct.label}</option>)}
            <option value="__new__">+ Create new type…</option>
          </TSelect>
        ) : (
          <div style={{ border:'1px solid '+C.border, borderRadius:10, padding:12 }}>
            <div style={{ display:'flex', gap:6, marginBottom:10 }}>
              <TInput value={newTypeName} onChange={setNewTypeName} placeholder="New type name…"/>
              <button onClick={() => { setAddingType(false); setNewTypeName('') }}
                style={{ width:42, border:'1px solid '+C.border, borderRadius:10, background:'white', color:C.muted, cursor:'pointer', display:'flex', alignItems:'center', justifyContent:'center' }}>
                <X size={14}/>
              </button>
            </div>
            <div style={{ fontSize:11, fontWeight:700, color:C.muted, marginBottom:7 }}>Export columns for this type</div>
            <div style={{ display:'flex', flexWrap:'wrap', gap:8, marginBottom:12 }}>
              {availableColumns.map(c => (
                <label key={c.key} style={{ display:'flex', alignItems:'center', gap:5 }}>
                  <input type="checkbox" checked={newTypeColumns.includes(c.key)} onChange={() => toggleNewTypeColumn(c.key)}/>
                  <span style={{ fontSize:11.5, color:C.navy, fontWeight:600 }}>{c.label}</span>
                </label>
              ))}
            </div>
            <PrimaryBtn label={addingBusy ? 'Adding...' : 'Add type'} onClick={addCustomType} disabled={addingBusy || !newTypeName.trim()}/>
          </div>
        )}
      </Field>

      <Field label="Format">
        <TSelect value={format} onChange={setFormat}>
          <option value="html">HTML (view in app)</option>
          <option value="xlsx">Excel (XLSX)</option>
          <option value="pdf">PDF</option>
        </TSelect>
      </Field>

      <Field label={`Devices (${devices.length}/${vehicles.length})`}>
        <div style={{ border:'1px solid '+C.border, borderRadius:10, overflow:'hidden' }}>
          <div style={{ display:'flex', alignItems:'center', gap:8, padding:'8px 10px', borderBottom:'1px solid '+C.border, background:C.bg }}>
            <Search size={13} color={C.faint}/>
            <input value={deviceSearch} onChange={e => setDeviceSearch(e.target.value)} placeholder="Search devices…"
              style={{ flex:1, border:'none', outline:'none', background:'none', fontSize:13, color:C.navy }}/>
            <button onClick={toggleAllDevices} style={{ border:'none', background:'none', color:C.blue, fontSize:11.5, fontWeight:700, cursor:'pointer' }}>
              {devices.length === vehicles.length ? 'Clear' : 'All'}
            </button>
          </div>
          <div style={{ maxHeight:180, overflowY:'auto' }}>
            {filteredVehicles.map(v => (
              <label key={v.vehicle_id} style={{ display:'flex', alignItems:'center', gap:10, padding:'9px 12px', borderBottom:'1px solid '+C.border, cursor:'pointer' }}>
                <input type="checkbox" checked={devices.includes(v.vehicle_id)} onChange={() => toggleDevice(v.vehicle_id)}/>
                <div style={{ flex:1, minWidth:0 }}>
                  <div style={{ color:C.navy, fontSize:13, fontWeight:600, overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' }}>{v.name}</div>
                  <div style={{ color:C.faint, fontSize:11 }}>{v.plate || '—'}</div>
                </div>
              </label>
            ))}
            {filteredVehicles.length === 0 && <div style={{ padding:16, textAlign:'center', color:C.faint, fontSize:12 }}>No matching devices</div>}
          </div>
        </div>
      </Field>

      <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:12 }}>
        <Field label="Speed limit (km/h)"><TInput type="number" value={speedLimit} onChange={setSpeedLimit} placeholder="None"/></Field>
        <Field label="Stops">
          <TSelect value={stops} onChange={setStops}>
            <option value="all">All stops</option>
            <option value="significant">Significant only</option>
          </TSelect>
        </Field>
      </div>

      <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:12 }}>
        <Field label="Metas">
          <TSelect value={metas} onChange={setMetas}>
            <option value="none">None</option>
            <option value="driver">Driver</option>
            <option value="group">Vehicle group</option>
          </TSelect>
        </Field>
        <div style={{ display:'flex', alignItems:'flex-end', paddingBottom:14 }}>
          <label style={{ display:'flex', alignItems:'center', gap:8, cursor:'pointer' }}>
            <input type="checkbox" checked={skipBlank} onChange={e => setSkipBlank(e.target.checked)}/>
            <span style={{ fontSize:12.5, color:C.navy, fontWeight:600 }}>Skip blank results</span>
          </label>
        </div>
      </div>

      <div style={{ display:'flex', gap:10, marginTop:6 }}>
        <GhostBtn label="Cancel" onClick={onClose}/>
        <PrimaryBtn label={saving ? 'Generating...' : 'Generate'} onClick={save} disabled={!canSave}/>
      </div>
    </Sheet>
  )
}

// Read-only viewer for an HTML-format report — one card per device with
// its computed columns, plus a button to download the same HTML file
// desktop would produce.
function ReportViewSheet({ report, data, onClose }) {
  return (
    <Sheet title={report.title} onClose={onClose}>
      <div style={{ color:C.muted, fontSize:12, marginBottom:14 }}>
        {report.typeLabel || TYPE_LABEL[report.type] || report.type} · {report.from} → {report.to}
      </div>
      {(!data || data.rows.length === 0) ? (
        <div style={{ textAlign:'center', color:C.faint, fontSize:13, padding:30 }}>No data in this period for the selected devices.</div>
      ) : (
        <div style={{ display:'flex', flexDirection:'column', gap:10, marginBottom:16 }}>
          {data.rows.map((row, i) => (
            <Card key={i} style={{ padding:14 }}>
              {row.map((v, j) => (
                <div key={j} style={{ display:'flex', justifyContent:'space-between', padding:'5px 0', borderBottom: j < row.length-1 ? '1px solid '+C.border : 'none' }}>
                  <span style={{ color:C.muted, fontSize:12 }}>{data.headers[j]}</span>
                  <span style={{ color:C.navy, fontSize:12.5, fontWeight:600 }}>{v}</span>
                </div>
              ))}
            </Card>
          ))}
        </div>
      )}
      {data && data.rows.length > 0 && (
        <PrimaryBtn label="Download HTML" onClick={() => {
          const filename = report.title.replace(/[^\w.-]+/g, '_')
          downloadHTML(`${filename}.html`, report.title, data.headers, data.rows)
        }}/>
      )}
    </Sheet>
  )
}

/* ════════════════════════════════════════════════════════════
   HISTORY PLAYBACK
════════════════════════════════════════════════════════════ */
// Great-circle bearing from a to b, in degrees (0-360) — used to rotate the
// playback marker to face the direction of travel.
function bearing(a, b) {
  const toRad = d => d * Math.PI / 180
  const toDeg = r => r * 180 / Math.PI
  const dLng = toRad(b.lng - a.lng)
  const y = Math.sin(dLng) * Math.cos(toRad(b.lat))
  const x = Math.cos(toRad(a.lat)) * Math.sin(toRad(b.lat)) - Math.sin(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.cos(dLng)
  return (toDeg(Math.atan2(y, x)) + 360) % 360
}
// Shortest-path angle interpolation, so a turn from 350° to 10° sweeps the
// short way through 360°/0° instead of spinning almost all the way round.
function lerpAngle(a, b, t) {
  const diff = ((b - a + 540) % 360) - 180
  return (a + diff * t + 360) % 360
}

function VehiclePickerSheet({ vehicles, value, onChange }) {
  const [open,   setOpen]   = useState(false)
  const [search, setSearch] = useState('')
  const selected = vehicles.find(v => v.imei === value)
  const filtered = vehicles.filter(v => {
    const q = search.toLowerCase()
    return !q || v.name?.toLowerCase().includes(q) || v.plate?.toLowerCase().includes(q) || v.owner?.toLowerCase().includes(q)
  })
  return (
    <>
      <button onClick={() => { setSearch(''); setOpen(true) }}
        style={{ flex:1, minWidth:0, display:'flex', alignItems:'center', gap:8, padding:'11px 10px', border:'1px solid '+C.border, borderRadius:10, fontSize:16, color: selected?C.navy:C.faint, outline:'none', background:'white', textAlign:'left', cursor:'pointer' }}>
        <Car size={15} color={C.muted} style={{ flexShrink:0 }}/>
        <span style={{ flex:1, minWidth:0, overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' }}>
          {selected ? `${selected.name} — ${selected.plate}` : 'Select vehicle…'}
        </span>
        <ChevronDown size={15} color={C.faint} style={{ flexShrink:0 }}/>
      </button>
      {open && (
        <Sheet title="Select Vehicle" onClose={() => setOpen(false)}>
          <div style={{ marginBottom:12 }}>
            <SearchBar value={search} onChange={setSearch} placeholder="Search name, plate, or driver…"/>
          </div>
          {filtered.length === 0 ? (
            <div style={{ padding:'24px 0', textAlign:'center', color:C.faint, fontSize:13 }}>No vehicles match "{search}"</div>
          ) : filtered.map(v => (
            <button key={v.imei} onClick={() => { onChange(v.imei); setOpen(false) }}
              style={{ width:'100%', display:'flex', alignItems:'center', gap:12, padding:'12px 10px', border:'none', borderBottom:'1px solid '+C.border, background: v.imei===value?'#EFF6FF':'white', cursor:'pointer', textAlign:'left' }}>
              <div style={{ width:36, height:36, borderRadius:10, background:'#EFF6FF', display:'flex', alignItems:'center', justifyContent:'center', flexShrink:0 }}>
                <Car size={16} color={C.blue}/>
              </div>
              <div style={{ flex:1, minWidth:0 }}>
                <div style={{ fontSize:14, fontWeight:700, color:C.navy, overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' }}>{v.name}</div>
                <div style={{ fontSize:12, color:C.faint }}>
                  <span style={{ fontFamily:'monospace' }}>{v.plate}</span>
                  {v.owner && v.owner !== 'Unassigned' && <span> · {v.owner}</span>}
                </div>
              </div>
              {v.imei === value && <Check size={16} color={C.blue}/>}
            </button>
          ))}
        </Sheet>
      )}
    </>
  )
}

const MOBILE_MONTH_NAMES = ['January','February','March','April','May','June','July','August','September','October','November','December']

/* ── Mobile date picker — a bottom sheet calendar (replacing the native
   <input type="date">, which is cramped and shows nothing extra on a
   phone) that marks which days in the open month actually have GPS data
   for the selected vehicle, same idea as the desktop History page. ── */
function DatePickerSheet({ value, onChange, imei }) {
  const [open,      setOpen]      = useState(false)
  const [viewY,     setViewY]     = useState(() => parseInt(value.slice(0, 4), 10))
  const [viewM,     setViewM]     = useState(() => parseInt(value.slice(5, 7), 10) - 1)
  const [available, setAvailable] = useState(new Set())
  const [loading,   setLoading]   = useState(false)
  const todayStr = () => new Date().toISOString().slice(0, 10)

  useEffect(() => {
    if (!open) return
    setViewY(parseInt(value.slice(0, 4), 10))
    setViewM(parseInt(value.slice(5, 7), 10) - 1)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  const monthStr = viewY + '-' + String(viewM + 1).padStart(2, '0')

  useEffect(() => {
    if (!open || !imei) return
    setLoading(true)
    api.vehicles.historyDates(imei, monthStr)
      .then(days => setAvailable(new Set(days)))
      .catch(() => setAvailable(new Set()))
      .finally(() => setLoading(false))
  }, [open, imei, monthStr])

  const startWeekday = new Date(viewY, viewM, 1).getDay()
  const daysInMonth  = new Date(viewY, viewM + 1, 0).getDate()
  const today = todayStr()
  const cells = Array(startWeekday).fill(null).concat(
    Array.from({ length: daysInMonth }, (_, i) => i + 1)
  )

  const shiftMonth = delta => {
    let m = viewM + delta, y = viewY
    if (m < 0)  { m = 11; y -= 1 }
    if (m > 11) { m = 0;  y += 1 }
    setViewM(m); setViewY(y)
  }

  const pick = d => {
    onChange(viewY + '-' + String(viewM + 1).padStart(2, '0') + '-' + String(d).padStart(2, '0'))
    setOpen(false)
  }

  return (
    <>
      <button onClick={() => setOpen(true)}
        style={{ width:102, flexShrink:0, padding:'11px 4px', border:'1px solid '+C.border, borderRadius:10, fontSize:13.5, fontWeight:700, color:C.navy, background:'white', cursor:'pointer', textAlign:'center' }}>
        {value}
      </button>
      {open && (
        <Sheet title="Select Date" onClose={() => setOpen(false)}>
          <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between', marginBottom:18 }}>
            <button onClick={() => shiftMonth(-1)}
              style={{ width:38, height:38, border:'none', background:C.bg, borderRadius:10, display:'flex', alignItems:'center', justifyContent:'center', cursor:'pointer', color:C.muted }}>
              <ChevronLeft size={18}/>
            </button>
            <div style={{ fontSize:17, fontWeight:800, color:C.navy, display:'flex', alignItems:'center', gap:8 }}>
              {MOBILE_MONTH_NAMES[viewM]} {viewY}
              {loading && <Spinner size={12}/>}
            </div>
            <button onClick={() => shiftMonth(1)}
              style={{ width:38, height:38, border:'none', background:C.bg, borderRadius:10, display:'flex', alignItems:'center', justifyContent:'center', cursor:'pointer', color:C.muted }}>
              <ChevronRight size={18}/>
            </button>
          </div>

          <div style={{ display:'grid', gridTemplateColumns:'repeat(7,1fr)', marginBottom:8 }}>
            {['Su','Mo','Tu','We','Th','Fr','Sa'].map(w => (
              <div key={w} style={{ textAlign:'center', fontSize:12.5, fontWeight:600, color:C.faint }}>{w}</div>
            ))}
          </div>

          <div style={{ display:'grid', gridTemplateColumns:'repeat(7,1fr)', rowGap:6 }}>
            {cells.map((d, i) => {
              if (d == null) return <div key={i}/>
              const iso        = viewY + '-' + String(viewM + 1).padStart(2, '0') + '-' + String(d).padStart(2, '0')
              const isSelected = iso === value
              const isToday    = iso === today
              const isFuture   = iso > today
              const hasData    = available.has(iso)
              return (
                <button key={i} disabled={isFuture} onClick={() => pick(d)}
                  style={{ display:'flex', flexDirection:'column', alignItems:'center', justifyContent:'flex-start', gap:4, padding:'4px 0 0', border:'none', background:'transparent', cursor: isFuture ? 'default' : 'pointer' }}>
                  <span style={{
                    display:'flex', alignItems:'center', justifyContent:'center',
                    width:38, height:38, borderRadius:'50%',
                    background: isSelected ? C.blue : 'transparent',
                    color: isFuture ? '#CBD5E1' : isSelected ? 'white' : C.navy,
                    fontWeight: isSelected || isToday ? 800 : 500, fontSize:15.5,
                    border: isToday && !isSelected ? `1.5px solid ${C.blue}` : 'none',
                  }}>
                    {d}
                  </span>
                  <span style={{ width:6, height:6, borderRadius:'50%', background: hasData ? (isSelected ? 'white' : C.blue) : 'transparent' }}/>
                </button>
              )
            })}
          </div>

          <button onClick={() => { onChange(todayStr()); setOpen(false) }}
            style={{ width:'100%', marginTop:20, padding:'13px', border:'none', borderRadius:12, background:C.bg, color:C.blue, fontWeight:700, fontSize:14, cursor:'pointer' }}>
            Jump to Today
          </button>
        </Sheet>
      )}
    </>
  )
}

function HistoryScreen({ onBack }) {
  const { data:vehicles, loading:vL } = useApi(api.vehicles.list)
  const [imei,    setImei]    = useState('')
  const [date,    setDate]    = useState(()=>new Date().toISOString().slice(0,10))
  const [route,   setRoute]   = useState([])
  const [idx,     setIdx]     = useState(0)
  const [playing, setPlaying] = useState(false)
  const [speed,   setSpeed]   = useState(1)
  const [ready,   setReady]   = useState(false)
  const [loading, setLoading] = useState(false)
  const mapEl=useRef(null); const gmap=useRef(null); const marker=useRef(null); const poly=useRef(null); const endpoints=useRef([]); const timer=useRef(null)
  const courseRef=useRef(0); const glideGenRef=useRef(0)   // playback marker facing angle + glide-cancel generation
  const [sat,setSat]=useState(()=>{try{return localStorage.getItem('kvh_map_sat')!=='0'}catch{return true}})
  const todayStr = () => new Date().toISOString().slice(0,10)
  const addDays = (d,n) => { const x=new Date(d+'T00:00:00'); x.setDate(x.getDate()+n); return x.toISOString().slice(0,10) }
  const dotIcon=(label,color)=>{
    const svg=`<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><circle cx="12" cy="12" r="11" fill="${color}" stroke="white" stroke-width="2"/><text x="12" y="16" font-family="system-ui" font-size="12" font-weight="700" fill="white" text-anchor="middle">${label}</text></svg>`
    return{
      url:'data:image/svg+xml;charset=UTF-8,'+encodeURIComponent(svg),
      scaledSize:new window.google.maps.Size(24,24),
      anchor:new window.google.maps.Point(12,12),
    }
  }
  const vehicleIcon=(course=0,color=C.blue)=>{
    const svg=`<svg xmlns="http://www.w3.org/2000/svg" width="26" height="26" viewBox="0 0 24 24" style="filter:drop-shadow(0 1px 3px rgba(0,0,0,.35))"><g transform="rotate(${course} 12 12)"><path d="M12 2 L20 21 L12 16.5 L4 21 Z" fill="${color}" stroke="white" stroke-width="2" stroke-linejoin="round"/></g></svg>`
    return{
      url:'data:image/svg+xml;charset=UTF-8,'+encodeURIComponent(svg),
      scaledSize:new window.google.maps.Size(26,26),
      anchor:new window.google.maps.Point(13,13),
    }
  }
  const initMap=()=>{
    if(!mapEl.current||gmap.current||!window.google?.maps)return
    const map=new window.google.maps.Map(mapEl.current,{
      center:{lat:11.5564,lng:104.9282},zoom:13,
      streetViewControl:false,mapTypeControl:false,fullscreenControl:false,
    })
    gmap.current=map
    setReady(true)
  }
  useEffect(()=>{
    let cancelled=false
    loadGoogleMaps().then(()=>{if(!cancelled)initMap()}).catch(err=>console.error(err))
    return()=>{cancelled=true}
  },[])
  useEffect(()=>{
    if(!gmap.current)return
    gmap.current.setMapTypeId(sat?'hybrid':'roadmap')
  },[sat,ready])
  const draw=pts=>{
    if(!gmap.current||!pts.length)return
    if(poly.current)poly.current.setMap(null)
    if(marker.current)marker.current.setMap(null)
    endpoints.current.forEach(m=>m.setMap(null)); endpoints.current=[]
    const latlngs=pts.map(p=>({lat:p.lat,lng:p.lng}))
    poly.current=new window.google.maps.Polyline({path:latlngs,strokeColor:C.blue,strokeOpacity:.8,strokeWeight:4,map:gmap.current})
    const a=new window.google.maps.Marker({position:latlngs[0],icon:dotIcon('A',C.green),map:gmap.current})
    const b=new window.google.maps.Marker({position:latlngs[latlngs.length-1],icon:dotIcon('B',C.red),map:gmap.current})
    endpoints.current=[a,b]
    const course0=pts.length>1?bearing(pts[0],pts[1]):0
    courseRef.current=course0
    marker.current=new window.google.maps.Marker({position:latlngs[0],icon:vehicleIcon(course0,C.blue),map:gmap.current})
    const bounds=new window.google.maps.LatLngBounds()
    latlngs.forEach(p=>bounds.extend(p))
    gmap.current.fitBounds(bounds,{top:30,left:30,right:30,bottom:150})
    setIdx(0)
  }
  // Smoothly glide the playback marker to `to` over `ms` ms, rotating it to
  // face `course` along the way (shortest-path turn), instead of snapping
  // straight to the next point — same technique as the desktop History page.
  const glideMarker=(to,ms,course,color)=>{
    const m=marker.current
    if(!m||!window.google?.maps)return
    const gen=++glideGenRef.current
    const cur=m.getPosition()
    const from={lat:cur.lat(),lng:cur.lng()}
    const fromCourse=courseRef.current
    const toCourse=course!=null?course:fromCourse
    const t0=performance.now()
    const ease=t=>t<.5?2*t*t:-1+(4-2*t)*t
    const step=now=>{
      if(gen!==glideGenRef.current)return
      const p=Math.min((now-t0)/ms,1)
      const e=ease(p)
      m.setPosition({lat:from.lat+(to.lat-from.lat)*e, lng:from.lng+(to.lng-from.lng)*e})
      if(course!=null){
        const ang=lerpAngle(fromCourse,toCourse,e)
        m.setIcon(vehicleIcon(ang,color))
        courseRef.current=ang
      }
      if(p<1)requestAnimationFrame(step)
      else courseRef.current=toCourse
    }
    requestAnimationFrame(step)
  }
  // Real trip distance (speed x time between fixes, not raw point jitter —
  // see the same technique on the desktop History page) so this screen can
  // show an actual km figure instead of nothing.
  const MAX_GAP_HOURS = 10/60
  const load=()=>{
    if(!imei||!date)return
    setLoading(true)
    api.vehicles.history(imei, date).then(logs=>{
      let cum=0
      const r=(logs||[]).map((l,i,arr)=>{
        const ts=new Date(l.timestamp).getTime()
        const speed=parseFloat(l.speed)||0
        if(i>0){
          const prev=arr[i-1]
          const dt=Math.min(Math.max((ts-new Date(prev.timestamp).getTime())/3600000,0),MAX_GAP_HOURS)
          cum += ((speed+(parseFloat(prev.speed)||0))/2) * dt
        }
        return {
          lat:parseFloat(l.latitude), lng:parseFloat(l.longitude), speed, ts, cumKm:cum,
          time:new Date(l.timestamp).toLocaleTimeString('en-GB',{hour:'2-digit',minute:'2-digit',second:'2-digit',timeZone:'Asia/Phnom_Penh'}),
        }
      })
      setRoute(r); setIdx(0); setPlaying(false); if(r.length&&ready)draw(r)
    }).catch(()=>{ setRoute([]); setIdx(0); setPlaying(false) }).finally(()=>setLoading(false))
  }
  // Auto-load whenever the vehicle/date changes (and once the map is ready),
  // so there's no extra tap needed for the common case of just browsing.
  useEffect(()=>{ if(imei&&date&&ready) load() },[imei,date,ready])

  // Paced playback: each step's on-screen duration scales with the real
  // time gap to the next fix (clamped + speed-scaled), same approach as
  // the desktop page, instead of a flat timer that either crawls or races
  // regardless of how the real fixes were spaced.
  useEffect(()=>{
    clearTimeout(timer.current)
    if(!playing||route.length<2)return
    let cancelled=false
    const MIN_STEP=350, MAX_STEP=2200
    const stepDur=(a,b)=>{
      const gapSec = route[a]?.ts&&route[b]?.ts ? Math.max(0,(route[b].ts-route[a].ts)/1000) : 8
      return Math.min(Math.max((gapSec*55)/speed, MIN_STEP), MAX_STEP)
    }
    const advance=(prev)=>{
      const n=prev+1
      if(n>=route.length){ setPlaying(false); return }
      const dur=stepDur(prev,n)
      if(marker.current && window.google?.maps){
        const course=bearing(route[prev],route[n])
        glideMarker({lat:route[n].lat,lng:route[n].lng}, Math.min(dur*.92,dur), course, route[n].speed>60?C.red:C.blue)
      }
      setIdx(n)
      if(!cancelled) timer.current=setTimeout(()=>advance(n), dur)
    }
    timer.current=setTimeout(()=>advance(idx), stepDur(idx, Math.min(idx+1,route.length-1)))
    return()=>{ cancelled=true; clearTimeout(timer.current) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[playing,speed,route])

  const go=n=>{
    const i=Math.max(0,Math.min(route.length-1,n))
    setIdx(i)
    if(marker.current&&route[i]){
      glideGenRef.current++   // cancel any in-flight glide — this is an instant seek
      marker.current.setPosition({lat:route[i].lat,lng:route[i].lng})
      const ref=route[i+1]||route[i-1]
      if(ref){
        const course=i<route.length-1?bearing(route[i],route[i+1]):bearing(route[i-1],route[i])
        courseRef.current=course
        marker.current.setIcon(vehicleIcon(course, route[i].speed>60?C.red:C.blue))
      }
    }
  }
  const cur=route[idx]; const pct=route.length>1?(idx/(route.length-1)*100):0
  const totalKm = route.length ? (route[route.length-1].cumKm||0).toFixed(1) : '0.0'
  const maxSpeed = route.length ? Math.max(...route.map(r=>r.speed)) : 0
  const selVehicle = vehicles.find(v=>v.imei===imei)

  return (
    <div style={{ display:'flex', flexDirection:'column', flex:1, overflow:'hidden' }}>
      <Bar title={t('nav.history')} onBack={onBack} loading={vL||loading}/>
      <div style={{ background:C.card, padding:'10px 14px', borderBottom:'1px solid '+C.border, flexShrink:0 }}>
        <div style={{ display:'flex', gap:8, marginBottom:route.length?8:0 }}>
          <VehiclePickerSheet vehicles={vehicles} value={imei} onChange={setImei}/>
          <button onClick={()=>setDate(d=>addDays(d,-1))} aria-label="Previous day"
            style={{ width:38, height:42, flexShrink:0, border:'1px solid '+C.border, borderRadius:10, background:'white', display:'flex', alignItems:'center', justifyContent:'center', cursor:'pointer', color:C.muted }}>
            <ChevronLeft size={16}/>
          </button>
          <DatePickerSheet value={date} onChange={setDate} imei={imei}/>
          <button onClick={()=>setDate(d=>addDays(d,1))} disabled={date>=todayStr()} aria-label="Next day"
            style={{ width:38, height:42, flexShrink:0, border:'1px solid '+C.border, borderRadius:10, background:'white', display:'flex', alignItems:'center', justifyContent:'center', cursor: date>=todayStr()?'not-allowed':'pointer', color: date>=todayStr()?'#CBD5E1':C.muted }}>
            <ChevronRight size={16}/>
          </button>
        </div>
        {route.length>0 && (
          <div style={{ display:'flex', gap:6 }}>
            <div style={{ flex:1, minWidth:0, textAlign:'center', padding:'7px 4px', borderRadius:10, background:'white', border:'1px solid '+C.border }}>
              <div style={{ fontSize:9.5, color:C.faint, fontWeight:600 }}>Duration</div>
              <div style={{ fontSize:11.5, color:C.navy, fontWeight:700, whiteSpace:'nowrap', overflow:'hidden', textOverflow:'ellipsis' }}>
                {route[0]?.time?.slice(0,5)} – {route[route.length-1]?.time?.slice(0,5)}
              </div>
            </div>
            <div style={{ flex:1, minWidth:0, textAlign:'center', padding:'7px 4px', borderRadius:10, background:'white', border:'1.5px solid #BFDBFE' }}>
              <div style={{ fontSize:9.5, color:C.faint, fontWeight:600 }}>Distance</div>
              <div style={{ fontSize:13.5, color:C.blue, fontWeight:800 }}>{totalKm} <span style={{ fontSize:10.5, fontWeight:700 }}>km</span></div>
            </div>
            <div style={{ flex:1, minWidth:0, textAlign:'center', padding:'7px 4px', borderRadius:10, background:'white', border:'1px solid '+C.border }}>
              <div style={{ fontSize:9.5, color:C.faint, fontWeight:600 }}>Max speed</div>
              <div style={{ fontSize:11.5, color: maxSpeed>80?C.red:C.green, fontWeight:700 }}>{Math.round(maxSpeed)} km/h</div>
            </div>
          </div>
        )}
      </div>
      <div style={{ flex:1, position:'relative', minHeight:0 }}>
        <div ref={mapEl} style={{ width:'100%', height:'100%' }}/>
        {ready && (
          <button onClick={()=>setSat(s=>{const n=!s; try{localStorage.setItem('kvh_map_sat', n?'1':'0')}catch{}; return n})} title={sat?'Satellite view on':'Switch to satellite view'}
            style={{ position:'absolute', top:12, right:12, zIndex:10, width:42, height:42, borderRadius:10, border:'none', background:sat?C.blue:'white', color:sat?'white':C.navy, boxShadow:'0 2px 8px rgba(0,0,0,.2)', display:'flex', alignItems:'center', justifyContent:'center', cursor:'pointer' }}>
            <Layers size={18} color={sat?'white':C.blue}/>
          </button>
        )}
        {loading && (
          <div style={{ position:'absolute', inset:0, display:'flex', alignItems:'center', justifyContent:'center', background:'rgba(240,247,255,.85)', zIndex:9 }}>
            <Spinner size={30}/>
          </div>
        )}
        {!loading && route.length===0 && (
          <div style={{ position:'absolute', inset:0, display:'flex', alignItems:'center', justifyContent:'center', flexDirection:'column', gap:10, background:'rgba(240,247,255,.94)', pointerEvents:'none', padding:24, textAlign:'center' }}>
            <MapPin size={38} color={C.faint}/>
            <div style={{ color:C.muted, fontSize:14 }}>{imei?'No GPS history for this day':'Select a vehicle to see its route'}</div>
          </div>
        )}
        {cur&&route.length>0 && (
          <div style={{ position:'absolute', top:12, left:12, right:60, background:'white', borderRadius:11, padding:'8px 12px', boxShadow:'0 4px 16px rgba(0,0,0,.12)', border:'1px solid '+C.border, display:'flex', alignItems:'center', gap:10 }}>
            <div style={{ flex:1, minWidth:0, overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap', fontSize:12, fontWeight:700, color:C.navy }}>
              {selVehicle?.name||''} <span style={{ color:C.faint, fontWeight:600 }}>&middot; {idx+1}/{route.length}</span>
            </div>
            <div style={{ fontSize:12, fontWeight:700, color:C.muted, flexShrink:0 }}>{cur.time.slice(0,5)}</div>
            <div style={{ fontSize:12.5, fontWeight:800, color:cur.speed>60?C.red:cur.speed===0?C.muted:C.green, flexShrink:0 }}>{cur.speed} km/h</div>
          </div>
        )}
      </div>
      {route.length>0 && (
        <div style={{ background:'white', borderTop:'1px solid '+C.border, padding:'12px 14px', paddingBottom:'max(12px,env(safe-area-inset-bottom))', flexShrink:0 }}>
          {/* Scrubber — extra vertical padding around the thin bar gives a much
              bigger finger-friendly hit area without making the bar itself
              look chunky. */}
          <div style={{ padding:'10px 0', marginBottom:2, cursor:'pointer' }}
            onClick={e=>{ const r=e.currentTarget.getBoundingClientRect(); go(Math.round((e.clientX-r.left)/r.width*(route.length-1))) }}>
            <div style={{ background:C.bg, borderRadius:4, height:7, position:'relative' }}>
              <div style={{ position:'absolute', top:0, left:0, bottom:0, width:pct+'%', background:C.blue, borderRadius:4 }}/>
              <div style={{ position:'absolute', top:'50%', left:pct+'%', transform:'translate(-50%,-50%)', width:18, height:18, borderRadius:'50%', background:'white', border:'3px solid '+C.blue, boxShadow:'0 1px 4px rgba(0,0,0,.2)' }}/>
            </div>
          </div>
          <div style={{ display:'flex', justifyContent:'space-between', fontSize:10, color:C.faint, marginBottom:10 }}>
            <span>{route[0]?.time}</span><span>{idx+1}/{route.length}</span><span>{route[route.length-1]?.time}</span>
          </div>
          <div style={{ display:'flex', alignItems:'center', justifyContent:'center', gap:8 }}>
            <button onClick={()=>go(0)} style={{ width:44, height:44, background:C.bg, border:'none', borderRadius:12, display:'flex', alignItems:'center', justifyContent:'center', cursor:'pointer', flexShrink:0 }}><SkipBack size={18} color={C.navy}/></button>
            <button onClick={()=>go(idx-1)} style={{ width:44, height:44, background:C.bg, border:'none', borderRadius:12, display:'flex', alignItems:'center', justifyContent:'center', cursor:'pointer', flexShrink:0 }}><ChevronLeft size={18} color={C.navy}/></button>
            <button onClick={()=>setPlaying(p=>!p)} style={{ width:58, height:44, background:playing?C.red:C.blue, border:'none', borderRadius:12, display:'flex', alignItems:'center', justifyContent:'center', cursor:'pointer', flexShrink:0 }}>
              {playing?<Pause size={20} color="white"/>:<Play size={20} color="white"/>}
            </button>
            <button onClick={()=>go(idx+1)} style={{ width:44, height:44, background:C.bg, border:'none', borderRadius:12, display:'flex', alignItems:'center', justifyContent:'center', cursor:'pointer', flexShrink:0 }}><ChevronRight size={18} color={C.navy}/></button>
            <button onClick={()=>go(route.length-1)} style={{ width:44, height:44, background:C.bg, border:'none', borderRadius:12, display:'flex', alignItems:'center', justifyContent:'center', cursor:'pointer', flexShrink:0 }}><SkipForward size={18} color={C.navy}/></button>
          </div>
          <div style={{ display:'flex', justifyContent:'center', gap:6, marginTop:10 }}>
            {[1,2,4].map(s=>(
              <button key={s} onClick={()=>setSpeed(s)}
                style={{ padding:'6px 16px', borderRadius:8, border:'none', cursor:'pointer', fontSize:12, fontWeight:700, background: speed===s?C.navy:C.bg, color: speed===s?'white':C.muted }}>
                {s}x
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}

/* ════════════════════════════════════════════════════════════
   GEOFENCES
════════════════════════════════════════════════════════════ */
function GeofencesScreen({ onBack }) {
  const { data:geo, loading } = useApi(api.geofences.list)
  return (
    <Screen>
      <Bar title={t('nav.geofences')} onBack={onBack} loading={loading}/>
      <div style={{ padding:'12px 14px' }}>
        {loading && geo.length===0 ? <ListSkel n={3}/> : (
          <>
            {geo.map(g=>(
              <Card key={g.geofence_id} style={{ marginBottom:10, padding:'14px' }}>
                <Row>
                  <IconBox icon={Hexagon} color={C.blue} bg={C.blueL}/>
                  <div style={{ flex:1, minWidth:0 }}>
                    <div style={{ color:C.navy, fontWeight:700, fontSize:15, overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' }}>{g.name}</div>
                    <div style={{ color:C.muted, fontSize:12 }}>{g.type} · {g.radius}m radius</div>
                  </div>
                  <Pill label={g.enabled?'Active':'Off'} color={g.enabled?C.green:C.red} bg={g.enabled?C.greenL:C.redL}/>
                </Row>
              </Card>
            ))}
            {!loading && geo.length===0 && (
              <div style={{ textAlign:'center', padding:48 }}>
                <Hexagon size={38} color={C.faint} style={{ margin:'0 auto 12px' }}/>
                <div style={{ color:C.navy, fontWeight:600, fontSize:16, marginBottom:6 }}>No Geofences</div>
                <div style={{ color:C.faint, fontSize:13 }}>Add geofences from the desktop app.</div>
              </div>
            )}
          </>
        )}
      </div>
    </Screen>
  )
}

/* ════════════════════════════════════════════════════════════
   SETTINGS
════════════════════════════════════════════════════════════ */
function SettingsScreen({ onBack, user, lang, onToggleLanguage }) {
  const isKhmer = lang === 'km'
  return (
    <Screen>
      <Bar title={t('nav.settings')} onBack={onBack}/>
      <div style={{ padding:'12px 14px' }}>

        {/* Language */}
        <div style={{ marginBottom:18 }}>
          <div style={{ color:C.faint, fontSize:11, fontWeight:700, marginBottom:8, paddingLeft:4, letterSpacing:.5 }}>{t('mobile.language').toUpperCase()}</div>
          <Card>
            <div style={{ display:'flex', justifyContent:'space-between', alignItems:'center', padding:'13px 16px' }}>
              <span style={{ color:C.muted, fontSize:14 }}>{t('mobile.language')}</span>
              <button onClick={onToggleLanguage} style={{ display:'flex', alignItems:'center', gap:6, background:C.bg, border:'1px solid '+C.border, borderRadius:20, padding:'6px 12px', cursor:'pointer', color:C.navy, fontSize:13, fontWeight:600 }}>
                <Languages size={14}/>
                {isKhmer ? t('mobile.khmer') : t('mobile.english')}
              </button>
            </div>
          </Card>
        </div>

        {[
          { title:t('mobile.account'), rows:[['Username','@'+(user?.username||'—')],['Email',user?.email||'—'],['Position',user?.name||'—'],['Role',user?.role||'—']] },
          { title:t('mobile.system'),  rows:[['Version','1.0.0'],['Django Port','8000'],['TCP Port','5023']] },
        ].map(g=>(
          <div key={g.title} style={{ marginBottom:18 }}>
            <div style={{ color:C.faint, fontSize:11, fontWeight:700, marginBottom:8, paddingLeft:4, letterSpacing:.5 }}>{g.title.toUpperCase()}</div>
            <Card>
              {g.rows.map(([l,v],i,arr)=>(
                <div key={l} style={{ display:'flex', justifyContent:'space-between', alignItems:'center', padding:'13px 16px', borderBottom:i<arr.length-1?'1px solid '+C.border:'none' }}>
                  <span style={{ color:C.muted, fontSize:14 }}>{l}</span>
                  <span style={{ color:C.navy, fontWeight:600, fontSize:14 }}>{v}</span>
                </div>
              ))}
            </Card>
          </div>
        ))}
        <div style={{ background:C.blueL, borderRadius:14, padding:18, border:'1px solid '+C.border, textAlign:'center' }}>
          <img src="/kvh-logo.png" alt="" style={{ height:36, marginBottom:10 }}/>
          <div style={{ color:C.navy, fontWeight:700, fontSize:14, marginBottom:3 }}>KVH GPS Fleet Management</div>
          <div style={{ color:C.muted, fontSize:12 }}>Kong Veng Heng Co., Ltd.</div>
          <div style={{ color:C.faint, fontSize:11, marginTop:4 }}>© 2026 All rights reserved.</div>
        </div>
      </div>
    </Screen>
  )
}

/* ════════════════════════════════════════════════════════════
   MAINTENANCE
════════════════════════════════════════════════════════════ */
const SERVICE_TYPES_MOB = [
  'Oil Change','Tire Rotation','Tire Replacement','Brake Service',
  'Air Filter','Spark Plugs','Battery','Transmission',
  'Cooling System','AC Service','Inspection','Other',
]
const MSTATUS = {
  completed: { label:'Done',    color:C.green, bg:C.greenL },
  scheduled: { label:'Sched.',  color:C.blue,  bg:C.blueL  },
  overdue:   { label:'Overdue', color:C.red,   bg:C.redL   },
}

function MaintenanceScreen({ onBack }) {
  const confirm = useConfirm()
  const toast   = useToast()
  const { data:logs,     setData:setLogs,  loading } = useApi(api.maintenance.list)
  const { data:vehicles                            } = useApi(api.vehicles.list)
  const [tab,    setTab]    = useState('all')
  const [open,   setOpen]   = useState(false)
  const [form,   setForm]   = useState({ vehicle_id:'', vehicle_name:'', service_type:'Oil Change', date:'', odometer:'', cost:'', technician:'', next_date:'', status:'completed' })
  const [saving, setSaving] = useState(false)
  const fld = (k,v) => setForm(f=>({...f,[k]:v}))

  const filtered = logs.filter(l=>tab==='all'||l.status===tab)
  const overdue   = logs.filter(l=>l.status==='overdue').length
  const scheduled = logs.filter(l=>l.status==='scheduled').length

  const save = async()=>{
    if(!form.vehicle_id||!form.date){toast('Vehicle and date required', 'warning');return}
    setSaving(true)
    try{
      const vName=vehicles.find(v=>String(v.vehicle_id)===form.vehicle_id)?.name||''
      const r=await api.maintenance.create({...form,vehicle_name:vName,odometer:Number(form.odometer)||0,cost:Number(form.cost)||0,next_date:form.next_date||null,next_odometer:null})
      setLogs(p=>[r,...p])
      setOpen(false)
      setForm({vehicle_id:'',vehicle_name:'',service_type:'Oil Change',date:'',odometer:'',cost:'',technician:'',next_date:'',status:'completed'})
      toast('Added successfully.', 'success')
    }catch(e){toast(e.message, 'error')}finally{setSaving(false)}
  }

  const del = async id=>{ if(!(await confirm('Delete this record?', { danger: true })))return; try{await api.maintenance.delete(id);setLogs(p=>p.filter(l=>l.log_id!==id));toast('Deleted.', 'success')}catch(e){toast(e.message, 'error')} }

  return (
    <Screen>
      <Bar title={t('nav.maintenance')} onBack={onBack} loading={loading}
        action={<IconBtn icon={Plus} color="white" bg={C.blue} onClick={()=>setOpen(true)}/>}
      />

      {/* Summary row */}
      <div style={{ padding:'12px 14px 6px' }}>
        <div style={{ display:'flex', gap:8 }}>
          {[
            [logs.length+' Total', C.blue,  C.blueL ],
            [overdue+' Overdue',   C.red,   C.redL  ],
            [scheduled+' Sched.',  C.amber, C.amberL],
          ].map(([l,c,bg])=>(
            <div key={l} style={{ flex:1, background:bg, borderRadius:12, padding:'10px 6px', textAlign:'center', border:`1px solid ${c}22` }}>
              <div style={{ color:c, fontWeight:800, fontSize:15 }}>{l.split(' ')[0]}</div>
              <div style={{ color:c, fontSize:10, opacity:.8 }}>{l.split(' ').slice(1).join(' ')}</div>
            </div>
          ))}
        </div>
      </div>

      {/* Tabs */}
      <div style={{ padding:'6px 14px', display:'flex', gap:6, overflowX:'auto' }}>
        {[['all','All'],['completed','Done'],['scheduled','Sched.'],['overdue','Overdue']].map(([id,l])=>(
          <button key={id} onClick={()=>setTab(id)}
            style={{ padding:'5px 13px', borderRadius:20, border:tab===id?'none':'1px solid '+C.border, cursor:'pointer', fontSize:12, fontWeight:600, whiteSpace:'nowrap', background:tab===id?C.navy:C.card, color:tab===id?'white':C.muted, flexShrink:0 }}>
            {l}
          </button>
        ))}
      </div>

      {/* List */}
      <div style={{ padding:'6px 14px' }}>
        {loading && <ListSkel n={4}/>}
        {!loading && filtered.map(l=>{
          const s=MSTATUS[l.status]||MSTATUS.completed
          return (
            <Card key={l.log_id} style={{ marginBottom:10, padding:'14px' }}>
              <Row style={{ marginBottom:l.next_date?8:0 }}>
                <div style={{ width:42, height:42, borderRadius:12, background:s.bg, display:'flex', alignItems:'center', justifyContent:'center', flexShrink:0 }}>
                  <Wrench size={20} color={s.color}/>
                </div>
                <div style={{ flex:1, minWidth:0 }}>
                  <div style={{ color:C.navy, fontWeight:700, fontSize:14, overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' }}>{l.vehicle_name}</div>
                  <div style={{ color:C.muted, fontSize:12 }}>{l.service_type} · {l.date}</div>
                  {Number(l.cost)>0 && <div style={{ color:C.green, fontSize:12, fontWeight:600, marginTop:2 }}>${Number(l.cost).toFixed(2)}</div>}
                </div>
                <div style={{ display:'flex', flexDirection:'column', alignItems:'flex-end', gap:6 }}>
                  <Pill label={s.label} color={s.color} bg={s.bg}/>
                  <IconBtn icon={Trash2} color={C.red} bg={C.redL} onClick={()=>del(l.log_id)} size={15}/>
                </div>
              </Row>
              {l.next_date && (
                <div style={{ marginTop:8, padding:'7px 10px', background:C.blueL, borderRadius:8, display:'flex', alignItems:'center', gap:7 }}>
                  <Clock size={12} color={C.blue}/>
                  <span style={{ color:C.blue, fontSize:12, fontWeight:600 }}>Next: {l.next_date}</span>
                </div>
              )}
            </Card>
          )
        })}
        {!loading && filtered.length===0 && (
          <div style={{ textAlign:'center', padding:48 }}>
            <Wrench size={38} color={C.faint} style={{ margin:'0 auto 12px' }}/>
            <div style={{ color:C.navy, fontWeight:600, fontSize:16, marginBottom:6 }}>No Records</div>
            <div style={{ color:C.faint, fontSize:13 }}>Tap + to log a service</div>
          </div>
        )}
      </div>

      {open && (
        <Sheet title="Log Service" onClose={()=>setOpen(false)}>
          <Field label="Vehicle *">
            <TSelect value={form.vehicle_id} onChange={v=>{ const veh=vehicles.find(x=>String(x.vehicle_id)===v); fld('vehicle_id',v); if(veh)fld('vehicle_name',veh.name) }}>
              <option value="">Select vehicle…</option>
              {vehicles.map(v=><option key={v.vehicle_id} value={String(v.vehicle_id)}>{v.name} — {v.plate}</option>)}
            </TSelect>
          </Field>
          <Field label="Service Type">
            <TSelect value={form.service_type} onChange={v=>fld('service_type',v)}>
              {SERVICE_TYPES_MOB.map(t=><option key={t}>{t}</option>)}
            </TSelect>
          </Field>
          <Field label="Date *"><TInput value={form.date} onChange={v=>fld('date',v)} type="date"/></Field>
          <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:12, marginBottom:16 }}>
            <div>
              <label style={{ display:'block', color:C.muted, fontSize:12, fontWeight:600, marginBottom:6 }}>Odometer (km)</label>
              <TInput value={form.odometer} onChange={v=>fld('odometer',v)} placeholder="45000" type="number"/>
            </div>
            <div>
              <label style={{ display:'block', color:C.muted, fontSize:12, fontWeight:600, marginBottom:6 }}>Cost ($)</label>
              <TInput value={form.cost} onChange={v=>fld('cost',v)} placeholder="35.00" type="number"/>
            </div>
          </div>
          <Field label="Technician"><TInput value={form.technician} onChange={v=>fld('technician',v)} placeholder="e.g. Dara Mechanics"/></Field>
          <Field label="Next Service Date"><TInput value={form.next_date} onChange={v=>fld('next_date',v)} type="date"/></Field>
          <Field label="Status">
            <TSelect value={form.status} onChange={v=>fld('status',v)}>
              <option value="completed">Completed</option>
              <option value="scheduled">Scheduled</option>
            </TSelect>
          </Field>
          <div style={{ display:'flex', gap:10, marginTop:4 }}>
            <GhostBtn label="Cancel" onClick={()=>setOpen(false)}/>
            <PrimaryBtn label={saving?'Saving...':'Log Service'} onClick={save} disabled={saving||!form.vehicle_id||!form.date}/>
          </div>
        </Sheet>
      )}
    </Screen>
  )
}

/* ════════════════════════════════════════════════════════════
   FUEL TRACKING
════════════════════════════════════════════════════════════ */
function FuelScreen({ onBack }) {
  const confirm = useConfirm()
  const toast   = useToast()
  const { data:logs,     setData:setLogs,  loading } = useApi(api.fuel.list)
  const { data:vehicles                            } = useApi(api.vehicles.list)
  const [open,   setOpen]   = useState(false)
  const [form,   setForm]   = useState({ vehicle_id:'', vehicle_name:'', date:'', liters:'', cost_per_liter:'', total_cost:'', odometer:'', fuel_type:'Gasoline', station:'', full_tank:true })
  const [saving, setSaving] = useState(false)
  const fld = (k,v) => setForm(f=>({...f,[k]:v}))

  const handleLiters = v => {
    fld('liters',v)
    if(Number(v)&&Number(form.cost_per_liter)) fld('total_cost',(Number(v)*Number(form.cost_per_liter)).toFixed(2))
  }
  const handleCPL = v => {
    fld('cost_per_liter',v)
    if(Number(form.liters)&&Number(v)) fld('total_cost',(Number(form.liters)*Number(v)).toFixed(2))
  }

  const totalL    = logs.reduce((s,l)=>s+Number(l.liters||0),0)
  const totalCost = logs.reduce((s,l)=>s+Number(l.total_cost||0),0)
  const withDist  = logs.filter(l=>l.distance_since_last>0)
  const avgC      = withDist.length ? withDist.reduce((s,l)=>s+(Number(l.liters)/l.distance_since_last*100),0)/withDist.length : 0

  const save = async()=>{
    if(!form.vehicle_id||!form.date||!form.liters){toast('Vehicle, date and liters required', 'warning');return}
    setSaving(true)
    try{
      const vName=vehicles.find(v=>String(v.vehicle_id)===form.vehicle_id)?.name||''
      const r=await api.fuel.create({...form,vehicle_name:vName,liters:Number(form.liters),cost_per_liter:Number(form.cost_per_liter)||0,total_cost:Number(form.total_cost)||0,odometer:Number(form.odometer)||0})
      setLogs(p=>[r,...p])
      setOpen(false)
      setForm({vehicle_id:'',vehicle_name:'',date:'',liters:'',cost_per_liter:'',total_cost:'',odometer:'',fuel_type:'Gasoline',station:'',full_tank:true})
      toast('Added successfully.', 'success')
    }catch(e){toast(e.message, 'error')}finally{setSaving(false)}
  }

  const del = async id=>{ if(!(await confirm('Delete this record?', { danger: true })))return; try{await api.fuel.delete(id);setLogs(p=>p.filter(l=>l.log_id!==id));toast('Deleted.', 'success')}catch(e){toast(e.message, 'error')} }

  return (
    <Screen>
      <Bar title={t('nav.fuel')} onBack={onBack} loading={loading}
        action={<IconBtn icon={Plus} color="white" bg={C.green} onClick={()=>setOpen(true)}/>}
      />

      {/* Stats */}
      <div style={{ padding:'12px 14px 6px' }}>
        <div style={{ display:'flex', gap:8 }}>
          {[
            [`${totalL.toFixed(1)} L`,    'Total Fuel', '#3B82F6','#EFF6FF'],
            [`$${totalCost.toFixed(2)}`,  'Total Cost', C.green,  C.greenL],
            [`${avgC.toFixed(1)} L/100`,  'Avg Consump',C.amber,  C.amberL],
          ].map(([v,l,c,bg])=>(
            <div key={l} style={{ flex:1, background:bg, borderRadius:12, padding:'10px 6px', textAlign:'center', border:`1px solid ${c}22` }}>
              <div style={{ color:c, fontWeight:800, fontSize:13 }}>{v}</div>
              <div style={{ color:c, fontSize:9, opacity:.8, marginTop:2 }}>{l}</div>
            </div>
          ))}
        </div>
      </div>

      {/* List */}
      <div style={{ padding:'8px 14px' }}>
        {loading && <ListSkel n={4}/>}
        {!loading && logs.map(l=>{
          const consump = l.distance_since_last>0 ? (Number(l.liters)/l.distance_since_last*100).toFixed(1) : null
          const cColor  = consump ? (Number(consump)>12?C.red:Number(consump)<8?C.green:C.amber) : C.faint
          return (
            <Card key={l.log_id} style={{ marginBottom:10, padding:'14px' }}>
              <Row style={{ marginBottom:10 }}>
                <div style={{ width:42, height:42, borderRadius:12, background:C.greenL, display:'flex', alignItems:'center', justifyContent:'center', flexShrink:0 }}>
                  <Droplets size={20} color={C.green}/>
                </div>
                <div style={{ flex:1, minWidth:0 }}>
                  <div style={{ color:C.navy, fontWeight:700, fontSize:14, overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' }}>{l.vehicle_name}</div>
                  <div style={{ color:C.muted, fontSize:12 }}>{l.date} · {l.fuel_type}</div>
                </div>
                <div style={{ display:'flex', flexDirection:'column', alignItems:'flex-end', gap:4 }}>
                  <span style={{ color:C.green, fontWeight:800, fontSize:14 }}>${Number(l.total_cost).toFixed(2)}</span>
                  <IconBtn icon={Trash2} color={C.red} bg={C.redL} onClick={()=>del(l.log_id)} size={15}/>
                </div>
              </Row>
              <div style={{ display:'grid', gridTemplateColumns:'repeat(3,1fr)', gap:6 }}>
                {[
                  [`${Number(l.liters).toFixed(2)} L`, 'Volume',     '#3B82F6'],
                  [l.station||'—',                      'Station',   C.muted  ],
                  [consump?`${consump} L/100`:'—',       'Efficiency',cColor   ],
                ].map(([v,lab,c])=>(
                  <div key={lab} style={{ background:C.bg, borderRadius:8, padding:'7px 5px', textAlign:'center' }}>
                    <div style={{ color:c, fontWeight:700, fontSize:11, overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' }}>{v}</div>
                    <div style={{ color:C.faint, fontSize:9, marginTop:2 }}>{lab}</div>
                  </div>
                ))}
              </div>
            </Card>
          )
        })}
        {!loading && logs.length===0 && (
          <div style={{ textAlign:'center', padding:48 }}>
            <Droplets size={38} color={C.faint} style={{ margin:'0 auto 12px' }}/>
            <div style={{ color:C.navy, fontWeight:600, fontSize:16, marginBottom:6 }}>No Fuel Records</div>
            <div style={{ color:C.faint, fontSize:13 }}>Tap + to log your first fill-up</div>
          </div>
        )}
      </div>

      {open && (
        <Sheet title="Log Fuel Fill-up" onClose={()=>setOpen(false)}>
          <Field label="Vehicle *">
            <TSelect value={form.vehicle_id} onChange={v=>{ const veh=vehicles.find(x=>String(x.vehicle_id)===v); fld('vehicle_id',v); if(veh)fld('vehicle_name',veh.name) }}>
              <option value="">Select vehicle…</option>
              {vehicles.map(v=><option key={v.vehicle_id} value={String(v.vehicle_id)}>{v.name} — {v.plate}</option>)}
            </TSelect>
          </Field>
          <Field label="Date *"><TInput value={form.date} onChange={v=>fld('date',v)} type="date"/></Field>

          <div style={{ background:'#F0FDF4', borderRadius:12, padding:'14px', marginBottom:16, border:'1px solid #A7F3D0' }}>
            <div style={{ color:C.green, fontWeight:700, fontSize:13, marginBottom:12 }}>⛽ Fuel Details</div>
            <Field label="Liters *"><TInput value={form.liters} onChange={handleLiters} placeholder="45.5" type="number"/></Field>
            <Field label="Cost per Liter ($)"><TInput value={form.cost_per_liter} onChange={handleCPL} placeholder="1.050" type="number"/></Field>
            <div style={{ marginBottom:0 }}>
              <label style={{ display:'block', color:C.muted, fontSize:12, fontWeight:600, marginBottom:6 }}>Total Cost ($) — auto-calc</label>
              <input value={form.total_cost} onChange={e=>fld('total_cost',e.target.value)} placeholder="auto" type="number"
                style={{ width:'100%', padding:'13px 14px', border:`1px solid ${C.green}`, borderRadius:10, fontSize:16, fontWeight:700, color:C.green, outline:'none', boxSizing:'border-box', background:'white' }}/>
            </div>
          </div>

          <Field label="Odometer (km)"><TInput value={form.odometer} onChange={v=>fld('odometer',v)} placeholder="45000" type="number"/></Field>
          <Field label="Fuel Type">
            <TSelect value={form.fuel_type} onChange={v=>fld('fuel_type',v)}>
              {['Gasoline','Diesel','Electric'].map(t=><option key={t}>{t}</option>)}
            </TSelect>
          </Field>
          <Field label="Gas Station"><TInput value={form.station} onChange={v=>fld('station',v)} placeholder="PTT, Caltex, Total…"/></Field>
          <label style={{ display:'flex', alignItems:'center', gap:10, cursor:'pointer', fontSize:14, color:C.navy, marginBottom:20 }}>
            <input type="checkbox" checked={form.full_tank} onChange={e=>fld('full_tank',e.target.checked)} style={{ width:18, height:18 }}/>
            Full tank fill-up
          </label>
          <div style={{ display:'flex', gap:10 }}>
            <GhostBtn label="Cancel" onClick={()=>setOpen(false)}/>
            <PrimaryBtn label={saving?'Saving...':'Log Fuel'} onClick={save} disabled={saving||!form.vehicle_id||!form.date||!form.liters}/>
          </div>
        </Sheet>
      )}
    </Screen>
  )
}

/* ════════════════════════════════════════════════════════════
   EXPENSES
════════════════════════════════════════════════════════════ */
const EXP_CATEGORIES = [
  ['repair',    'Repair',          C.red],
  ['parts',     'Parts',           C.blue],
  ['fuel',      'Fuel',            C.amber],
  ['insurance', 'Insurance',       '#7C3AED'],
  ['document',  'Document/Permit', '#0891B2'],
  ['fine',      'Fine',            C.navy],
  ['other',     'Other',           C.muted],
]
function ExpensesScreen({ onBack }) {
  const confirm = useConfirm()
  const toast   = useToast()
  const { data:expenses, setData:setExpenses, loading } = useApi(api.expenses.list)
  const [open,   setOpen]   = useState(false)
  const [form,   setForm]   = useState({ vehicle_name:'', category:'repair', amount:'', date:'', description:'', receipt_no:'', notes:'' })
  const [saving, setSaving] = useState(false)
  const fld = (k,v) => setForm(f=>({...f,[k]:v}))

  const total = expenses.reduce((s,e)=>s+Number(e.amount||0),0)
  const thisMonth = expenses.filter(e=>{
    const d=new Date(e.date), n=new Date()
    return d.getMonth()===n.getMonth() && d.getFullYear()===n.getFullYear()
  }).reduce((s,e)=>s+Number(e.amount||0),0)

  const save = async()=>{
    if(!form.vehicle_name||!form.amount||!form.date){toast('Vehicle, amount and date required', 'warning');return}
    setSaving(true)
    try{
      const r=await api.expenses.create({...form, amount:Number(form.amount)})
      setExpenses(p=>[r,...p])
      setOpen(false)
      setForm({ vehicle_name:'', category:'repair', amount:'', date:'', description:'', receipt_no:'', notes:'' })
      toast('Added successfully.', 'success')
    }catch(e){toast(e.message, 'error')}finally{setSaving(false)}
  }
  const del = async id=>{ if(!(await confirm('Delete this expense?', { danger:true })))return; try{await api.expenses.delete(id);setExpenses(p=>p.filter(x=>x.expense_id!==id));toast('Deleted.', 'success')}catch(e){toast(e.message, 'error')} }

  return (
    <Screen>
      <Bar title="Expenses" onBack={onBack} loading={loading}
        action={<IconBtn icon={Plus} color="white" bg={C.green} onClick={()=>setOpen(true)}/>}
      />
      <div style={{ padding:'12px 14px 6px' }}>
        <div style={{ display:'flex', gap:8 }}>
          {[
            [`$${total.toFixed(2)}`,      'Total Spend', C.red,   C.redL],
            [`$${thisMonth.toFixed(2)}`,  'This Month',  C.amber, C.amberL],
            [`${expenses.length}`,        'Records',     C.blue,  C.blueL],
          ].map(([v,l,c,bg])=>(
            <div key={l} style={{ flex:1, background:bg, borderRadius:12, padding:'10px 6px', textAlign:'center', border:`1px solid ${c}22` }}>
              <div style={{ color:c, fontWeight:800, fontSize:13 }}>{v}</div>
              <div style={{ color:c, fontSize:9, opacity:.8, marginTop:2 }}>{l}</div>
            </div>
          ))}
        </div>
      </div>
      <div style={{ padding:'8px 14px' }}>
        {loading && <ListSkel n={4}/>}
        {!loading && expenses.map(e=>{
          const cat = EXP_CATEGORIES.find(([id])=>id===e.category) || EXP_CATEGORIES[EXP_CATEGORIES.length-1]
          return (
            <Card key={e.expense_id} style={{ marginBottom:10, padding:'14px' }}>
              <Row style={{ marginBottom:8 }}>
                <div style={{ width:42, height:42, borderRadius:12, background:cat[2]+'1A', display:'flex', alignItems:'center', justifyContent:'center', flexShrink:0 }}>
                  <Receipt size={19} color={cat[2]}/>
                </div>
                <div style={{ flex:1, minWidth:0 }}>
                  <div style={{ color:C.navy, fontWeight:700, fontSize:14, overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' }}>{e.vehicle_name}</div>
                  <div style={{ color:C.muted, fontSize:12 }}>{e.date} · {cat[1]}</div>
                </div>
                <div style={{ display:'flex', flexDirection:'column', alignItems:'flex-end', gap:4 }}>
                  <span style={{ color:C.red, fontWeight:800, fontSize:14 }}>${Number(e.amount).toFixed(2)}</span>
                  <IconBtn icon={Trash2} color={C.red} bg={C.redL} onClick={()=>del(e.expense_id)} size={15}/>
                </div>
              </Row>
              {e.description && <div style={{ color:C.muted, fontSize:12.5, background:C.bg, borderRadius:8, padding:'8px 10px' }}>{e.description}</div>}
            </Card>
          )
        })}
        {!loading && expenses.length===0 && (
          <div style={{ textAlign:'center', padding:48 }}>
            <Receipt size={38} color={C.faint} style={{ margin:'0 auto 12px' }}/>
            <div style={{ color:C.navy, fontWeight:600, fontSize:16, marginBottom:6 }}>No Expenses Yet</div>
            <div style={{ color:C.faint, fontSize:13 }}>Tap + to log your first expense</div>
          </div>
        )}
      </div>
      {open && (
        <Sheet title="Log Expense" onClose={()=>setOpen(false)}>
          <Field label="Vehicle *"><TInput value={form.vehicle_name} onChange={v=>fld('vehicle_name',v)} placeholder="Vehicle name / plate"/></Field>
          <Field label="Category">
            <TSelect value={form.category} onChange={v=>fld('category',v)}>
              {EXP_CATEGORIES.map(([id,label])=><option key={id} value={id}>{label}</option>)}
            </TSelect>
          </Field>
          <Field label="Amount ($) *"><TInput value={form.amount} onChange={v=>fld('amount',v)} placeholder="0.00" type="number"/></Field>
          <Field label="Date *"><TInput value={form.date} onChange={v=>fld('date',v)} type="date"/></Field>
          <Field label="Description"><TInput value={form.description} onChange={v=>fld('description',v)} placeholder="What was this for?"/></Field>
          <Field label="Receipt No."><TInput value={form.receipt_no} onChange={v=>fld('receipt_no',v)} placeholder="Optional"/></Field>
          <div style={{ display:'flex', gap:10, marginTop:6 }}>
            <GhostBtn label="Cancel" onClick={()=>setOpen(false)}/>
            <PrimaryBtn label={saving?'Saving...':'Log Expense'} onClick={save} disabled={saving||!form.vehicle_name||!form.amount||!form.date}/>
          </div>
        </Sheet>
      )}
    </Screen>
  )
}

/* ════════════════════════════════════════════════════════════
   SPARE PARTS INVENTORY
════════════════════════════════════════════════════════════ */
const SP_CATEGORIES = ['Engine','Brakes','Tires','Electrical','Body','Filters','Fluids','Other']
function spStockBadge(part) {
  const q = Number(part.quantity), r = Number(part.reorder_level)
  if (q <= 0) return { label:'Out of Stock', bg:C.redL,   fg:C.red   }
  if (q <= r) return { label:'Low Stock',    bg:C.amberL, fg:C.amber }
  return             { label:'In Stock',     bg:C.greenL, fg:C.green }
}
function SparePartsScreen({ onBack }) {
  const confirm = useConfirm()
  const toast   = useToast()
  const { data:parts, setData:setParts, loading } = useApi(api.spareparts.list)
  const [open,   setOpen]   = useState(false)
  const [form,   setForm]   = useState({ name:'', part_number:'', category:'Other', unit:'pcs', quantity:'0', reorder_level:'0', unit_price:'0', supplier:'', location:'', notes:'' })
  const [saving, setSaving] = useState(false)
  const fld = (k,v) => setForm(f=>({...f,[k]:v}))

  const lowStock = parts.filter(p=>Number(p.quantity)<=Number(p.reorder_level)).length
  const totalValue = parts.reduce((s,p)=>s+Number(p.quantity||0)*Number(p.unit_price||0),0)

  const save = async()=>{
    if(!form.name){toast('Part name required', 'warning');return}
    setSaving(true)
    try{
      const r=await api.spareparts.create({...form, quantity:Number(form.quantity)||0, reorder_level:Number(form.reorder_level)||0, unit_price:Number(form.unit_price)||0})
      setParts(p=>[r,...p])
      setOpen(false)
      setForm({ name:'', part_number:'', category:'Other', unit:'pcs', quantity:'0', reorder_level:'0', unit_price:'0', supplier:'', location:'', notes:'' })
      toast('Added successfully.', 'success')
    }catch(e){toast(e.message, 'error')}finally{setSaving(false)}
  }
  const del = async id=>{ if(!(await confirm('Delete this part?', { danger:true })))return; try{await api.spareparts.delete(id);setParts(p=>p.filter(x=>x.part_id!==id));toast('Deleted.', 'success')}catch(e){toast(e.message, 'error')} }

  return (
    <Screen>
      <Bar title="Spare Parts" onBack={onBack} loading={loading}
        action={<IconBtn icon={Plus} color="white" bg={C.green} onClick={()=>setOpen(true)}/>}
      />
      <div style={{ padding:'12px 14px 6px' }}>
        <div style={{ display:'flex', gap:8 }}>
          {[
            [`${parts.length}`,            'Parts',      C.blue,  C.blueL],
            [`${lowStock}`,                 'Low Stock',  C.amber, C.amberL],
            [`$${totalValue.toFixed(0)}`,   'Stock Value',C.green, C.greenL],
          ].map(([v,l,c,bg])=>(
            <div key={l} style={{ flex:1, background:bg, borderRadius:12, padding:'10px 6px', textAlign:'center', border:`1px solid ${c}22` }}>
              <div style={{ color:c, fontWeight:800, fontSize:13 }}>{v}</div>
              <div style={{ color:c, fontSize:9, opacity:.8, marginTop:2 }}>{l}</div>
            </div>
          ))}
        </div>
      </div>
      <div style={{ padding:'8px 14px' }}>
        {loading && <ListSkel n={4}/>}
        {!loading && parts.map(p=>{
          const badge = spStockBadge(p)
          return (
            <Card key={p.part_id} style={{ marginBottom:10, padding:'14px' }}>
              <Row style={{ marginBottom:8 }}>
                <div style={{ width:42, height:42, borderRadius:12, background:C.blueL, display:'flex', alignItems:'center', justifyContent:'center', flexShrink:0 }}>
                  <Package size={19} color={C.blue}/>
                </div>
                <div style={{ flex:1, minWidth:0 }}>
                  <div style={{ color:C.navy, fontWeight:700, fontSize:14, overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' }}>{p.name}</div>
                  <div style={{ color:C.muted, fontSize:12 }}>{p.category} {p.part_number?'· '+p.part_number:''}</div>
                </div>
                <IconBtn icon={Trash2} color={C.red} bg={C.redL} onClick={()=>del(p.part_id)} size={15}/>
              </Row>
              <div style={{ display:'flex', gap:8, alignItems:'center' }}>
                <span style={{ background:badge.bg, color:badge.fg, fontWeight:700, fontSize:11, padding:'4px 10px', borderRadius:20 }}>{badge.label}</span>
                <span style={{ color:C.muted, fontSize:12 }}>{p.quantity} {p.unit} in stock</span>
                {Number(p.unit_price)>0 && <span style={{ marginLeft:'auto', color:C.navy, fontWeight:700, fontSize:13 }}>${Number(p.unit_price).toFixed(2)}</span>}
              </div>
            </Card>
          )
        })}
        {!loading && parts.length===0 && (
          <div style={{ textAlign:'center', padding:48 }}>
            <Package size={38} color={C.faint} style={{ margin:'0 auto 12px' }}/>
            <div style={{ color:C.navy, fontWeight:600, fontSize:16, marginBottom:6 }}>No Parts Yet</div>
            <div style={{ color:C.faint, fontSize:13 }}>Tap + to add your first spare part</div>
          </div>
        )}
      </div>
      {open && (
        <Sheet title="Add Spare Part" onClose={()=>setOpen(false)}>
          <Field label="Part Name *"><TInput value={form.name} onChange={v=>fld('name',v)} placeholder="Oil Filter"/></Field>
          <Field label="Part Number"><TInput value={form.part_number} onChange={v=>fld('part_number',v)} placeholder="Optional"/></Field>
          <Field label="Category">
            <TSelect value={form.category} onChange={v=>fld('category',v)}>
              {SP_CATEGORIES.map(c=><option key={c}>{c}</option>)}
            </TSelect>
          </Field>
          <Row style={{ gap:10 }}>
            <div style={{ flex:1 }}><Field label="Quantity"><TInput value={form.quantity} onChange={v=>fld('quantity',v)} type="number"/></Field></div>
            <div style={{ flex:1 }}><Field label="Reorder Level"><TInput value={form.reorder_level} onChange={v=>fld('reorder_level',v)} type="number"/></Field></div>
          </Row>
          <Field label="Unit Price ($)"><TInput value={form.unit_price} onChange={v=>fld('unit_price',v)} type="number"/></Field>
          <Field label="Supplier"><TInput value={form.supplier} onChange={v=>fld('supplier',v)} placeholder="Optional"/></Field>
          <Field label="Storage Location"><TInput value={form.location} onChange={v=>fld('location',v)} placeholder="Optional"/></Field>
          <div style={{ display:'flex', gap:10, marginTop:6 }}>
            <GhostBtn label="Cancel" onClick={()=>setOpen(false)}/>
            <PrimaryBtn label={saving?'Saving...':'Add Part'} onClick={save} disabled={saving||!form.name}/>
          </div>
        </Sheet>
      )}
    </Screen>
  )
}

/* ════════════════════════════════════════════════════════════
   VEHICLE DOCUMENTS
════════════════════════════════════════════════════════════ */
const VD_DOC_TYPES = [
  ['insurance',    'Insurance'],
  ['road_tax',     'Road Tax'],
  ['inspection',   'Inspection'],
  ['registration', 'Registration'],
  ['permit',       'Permit'],
  ['other',        'Other'],
]
function vdExpiryInfo(doc) {
  if (!doc.expiry_date) return { label:'Unknown', bg:'#F8FAFC', fg:C.muted }
  const days = Math.floor((new Date(doc.expiry_date) - new Date()) / 86400000)
  if (days < 0)   return { label:'Expired',          bg:C.redL,   fg:C.red   }
  if (days <= 30) return { label:`Expires in ${days}d`, bg:C.amberL, fg:C.amber }
  return               { label:'Valid',              bg:C.greenL, fg:C.green }
}
function DocumentsScreen({ onBack }) {
  const confirm = useConfirm()
  const toast   = useToast()
  const { data:docs, setData:setDocs, loading } = useApi(api.vehicleDocuments.list)
  const [open,   setOpen]   = useState(false)
  const [form,   setForm]   = useState({ vehicle_name:'', doc_type:'insurance', document_number:'', issuer:'', issue_date:'', expiry_date:'', cost:'0', notes:'' })
  const [saving, setSaving] = useState(false)
  const fld = (k,v) => setForm(f=>({...f,[k]:v}))

  const expiringSoon = docs.filter(d=>{
    if(!d.expiry_date) return false
    const days = Math.floor((new Date(d.expiry_date) - new Date()) / 86400000)
    return days >= 0 && days <= 30
  }).length
  const expired = docs.filter(d=>d.expiry_date && new Date(d.expiry_date) < new Date()).length

  const save = async()=>{
    if(!form.vehicle_name||!form.document_number){toast('Vehicle and document number required', 'warning');return}
    setSaving(true)
    try{
      const r=await api.vehicleDocuments.create({...form, cost:Number(form.cost)||0})
      setDocs(p=>[r,...p])
      setOpen(false)
      setForm({ vehicle_name:'', doc_type:'insurance', document_number:'', issuer:'', issue_date:'', expiry_date:'', cost:'0', notes:'' })
      toast('Added successfully.', 'success')
    }catch(e){toast(e.message, 'error')}finally{setSaving(false)}
  }
  const del = async id=>{ if(!(await confirm('Delete this document?', { danger:true })))return; try{await api.vehicleDocuments.delete(id);setDocs(p=>p.filter(x=>x.document_id!==id));toast('Deleted.', 'success')}catch(e){toast(e.message, 'error')} }

  return (
    <Screen>
      <Bar title="Vehicle Documents" onBack={onBack} loading={loading}
        action={<IconBtn icon={Plus} color="white" bg={C.green} onClick={()=>setOpen(true)}/>}
      />
      <div style={{ padding:'12px 14px 6px' }}>
        <div style={{ display:'flex', gap:8 }}>
          {[
            [`${docs.length}`,       'Documents',     C.blue,  C.blueL],
            [`${expiringSoon}`,      'Expiring Soon', C.amber, C.amberL],
            [`${expired}`,           'Expired',       C.red,   C.redL],
          ].map(([v,l,c,bg])=>(
            <div key={l} style={{ flex:1, background:bg, borderRadius:12, padding:'10px 6px', textAlign:'center', border:`1px solid ${c}22` }}>
              <div style={{ color:c, fontWeight:800, fontSize:13 }}>{v}</div>
              <div style={{ color:c, fontSize:9, opacity:.8, marginTop:2 }}>{l}</div>
            </div>
          ))}
        </div>
      </div>
      <div style={{ padding:'8px 14px' }}>
        {loading && <ListSkel n={4}/>}
        {!loading && docs.map(d=>{
          const info = vdExpiryInfo(d)
          const label = VD_DOC_TYPES.find(([id])=>id===d.doc_type)?.[1] || d.doc_type
          return (
            <Card key={d.document_id} style={{ marginBottom:10, padding:'14px' }}>
              <Row style={{ marginBottom:8 }}>
                <div style={{ width:42, height:42, borderRadius:12, background:C.blueL, display:'flex', alignItems:'center', justifyContent:'center', flexShrink:0 }}>
                  <FileText size={19} color={C.blue}/>
                </div>
                <div style={{ flex:1, minWidth:0 }}>
                  <div style={{ color:C.navy, fontWeight:700, fontSize:14, overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' }}>{d.vehicle_name}</div>
                  <div style={{ color:C.muted, fontSize:12 }}>{label} · {d.document_number}</div>
                </div>
                <IconBtn icon={Trash2} color={C.red} bg={C.redL} onClick={()=>del(d.document_id)} size={15}/>
              </Row>
              <div style={{ display:'flex', alignItems:'center', gap:8 }}>
                <span style={{ background:info.bg, color:info.fg, fontWeight:700, fontSize:11, padding:'4px 10px', borderRadius:20 }}>{info.label}</span>
                {d.expiry_date && <span style={{ color:C.muted, fontSize:12 }}>Expires {d.expiry_date}</span>}
              </div>
            </Card>
          )
        })}
        {!loading && docs.length===0 && (
          <div style={{ textAlign:'center', padding:48 }}>
            <FileText size={38} color={C.faint} style={{ margin:'0 auto 12px' }}/>
            <div style={{ color:C.navy, fontWeight:600, fontSize:16, marginBottom:6 }}>No Documents Yet</div>
            <div style={{ color:C.faint, fontSize:13 }}>Tap + to add insurance, road tax and more</div>
          </div>
        )}
      </div>
      {open && (
        <Sheet title="Add Document" onClose={()=>setOpen(false)}>
          <Field label="Vehicle *"><TInput value={form.vehicle_name} onChange={v=>fld('vehicle_name',v)} placeholder="Vehicle name / plate"/></Field>
          <Field label="Document Type">
            <TSelect value={form.doc_type} onChange={v=>fld('doc_type',v)}>
              {VD_DOC_TYPES.map(([id,label])=><option key={id} value={id}>{label}</option>)}
            </TSelect>
          </Field>
          <Field label="Document Number *"><TInput value={form.document_number} onChange={v=>fld('document_number',v)} placeholder="Policy / permit no."/></Field>
          <Field label="Issuer"><TInput value={form.issuer} onChange={v=>fld('issuer',v)} placeholder="Optional"/></Field>
          <Row style={{ gap:10 }}>
            <div style={{ flex:1 }}><Field label="Issue Date"><TInput value={form.issue_date} onChange={v=>fld('issue_date',v)} type="date"/></Field></div>
            <div style={{ flex:1 }}><Field label="Expiry Date"><TInput value={form.expiry_date} onChange={v=>fld('expiry_date',v)} type="date"/></Field></div>
          </Row>
          <Field label="Cost ($)"><TInput value={form.cost} onChange={v=>fld('cost',v)} type="number"/></Field>
          <div style={{ display:'flex', gap:10, marginTop:6 }}>
            <GhostBtn label="Cancel" onClick={()=>setOpen(false)}/>
            <PrimaryBtn label={saving?'Saving...':'Add Document'} onClick={save} disabled={saving||!form.vehicle_name||!form.document_number}/>
          </div>
        </Sheet>
      )}
    </Screen>
  )
}

/* ════════════════════════════════════════════════════════════
   MORE MENU
════════════════════════════════════════════════════════════ */
function MoreScreen({ user, onLogout, onNav }) {
  const groups = [
    { title:t('mobile.fleet'),     items:[
        { l:t('nav.vehicles'),    I:Car,      n:'vehicles'    },
        { l:t('nav.drivers'),     I:User,     n:'drivers'     },
        { l:t('nav.devices'),     I:Cpu,      n:'devices'     },
        { l:t('nav.geofences'),   I:Hexagon,  n:'geofences'   },
        { l:t('nav.maintenance'), I:Wrench,   n:'maintenance' },
        { l:t('nav.fuel'),        I:Droplets, n:'fuel'        },
        { l:'Expenses',           I:Receipt,  n:'expenses'    },
        { l:'Spare Parts',        I:Package,  n:'spareparts'  },
        { l:'Documents',          I:FileText, n:'documents'   },
      ]
    },
    { title:t('mobile.analytics'), items:[
        { l:t('nav.reports'), I:BarChart2, n:'reports' },
        { l:t('nav.history'), I:Activity,  n:'history' },
      ]
    },
    { title:t('mobile.system'), items:[
        { l:t('nav.users'),    I:Shield,   n:'users',    a:true },
        { l:t('nav.settings'), I:Settings, n:'settings'         },
      ]
    },
  ]
  return (
    <Screen>
      <div style={{ background:'linear-gradient(150deg,'+C.blueD+','+C.blue+')', margin:14, borderRadius:18, padding:'18px 16px', color:'white', display:'flex', alignItems:'center', gap:14, position:'relative', overflow:'hidden' }}>
        <img src="/kvh-logo.png" alt="" style={{ position:'absolute', top:'50%', left:'50%', transform:'translate(-50%,-50%)', width:'55%', maxWidth:200, opacity:.08, filter:'brightness(0) invert(1)', pointerEvents:'none' }}/>
        <div style={{ width:52, height:52, borderRadius:'50%', background:'rgba(255,255,255,.2)', display:'flex', alignItems:'center', justifyContent:'center', flexShrink:0, position:'relative' }}>
          {user?.role==='admin'?<Shield size={24} color="white"/>:<User size={24} color="white"/>}
        </div>
        <div style={{ position:'relative', minWidth:0 }}>
          <div style={{ fontWeight:800, fontSize:17, marginBottom:2, textTransform:'uppercase', overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' }}>{user?.name||'Admin'}</div>
          <div style={{ opacity:.65, fontSize:12, marginBottom:6, overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' }}>{user?.email||user?.username}</div>
          <span style={{ background:'rgba(255,255,255,.2)', padding:'3px 12px', borderRadius:20, fontSize:11, fontWeight:700 }}>{user?.role==='admin'?t('mobile.administrator'):t('mobile.staff')}</span>
        </div>
      </div>
      {groups.map(g=>{
        const items=g.items.filter(i=>!i.a||user?.role==='admin')
        if(!items.length)return null
        return (
          <div key={g.title} style={{ margin:'0 14px 14px' }}>
            <div style={{ color:C.faint, fontSize:11, fontWeight:700, marginBottom:8, paddingLeft:4, letterSpacing:.5 }}>{g.title.toUpperCase()}</div>
            <Card>
              {items.map(({l,I,n},i)=>(
                <button key={n} onClick={()=>onNav(n)} style={{ width:'100%', display:'flex', alignItems:'center', gap:14, padding:'14px 16px', border:'none', background:'none', cursor:'pointer', borderBottom:i<items.length-1?'1px solid '+C.border:'none', textAlign:'left' }}>
                  <div style={{ width:38, height:38, borderRadius:10, background:C.blueL, display:'flex', alignItems:'center', justifyContent:'center', flexShrink:0 }}><I size={17} color={C.blue}/></div>
                  <span style={{ flex:1, color:C.navy, fontWeight:600, fontSize:14 }}>{l}</span>
                  <ChevronRight size={17} color={C.faint}/>
                </button>
              ))}
            </Card>
          </div>
        )
      })}
      <div style={{ margin:'0 14px 14px' }}>
        <button onClick={onLogout} style={{ width:'100%', padding:'14px', background:C.redL, border:'1px solid #FECACA', borderRadius:14, display:'flex', alignItems:'center', justifyContent:'center', gap:8, cursor:'pointer', color:C.red, fontWeight:700, fontSize:15 }}>
          <LogOut size={18}/> {t('sidebar.signOut')}
        </button>
      </div>
    </Screen>
  )
}

/* ════════════════════════════════════════════════════════════
   MAIN
════════════════════════════════════════════════════════════ */
export default function MobileApp({ user, onLogout, lang, onToggleLanguage }) {
  const { data:alerts } = useApi(api.alerts.list)
  const [page, setPage] = useState('home')
  const unread = alerts.filter(a=>a.status==='unread').length

  useEffect(()=>{
    const s=document.createElement('style')
    s.textContent='*{box-sizing:border-box;-webkit-tap-highlight-color:transparent}::-webkit-scrollbar{display:none}body{margin:0;padding:0;overscroll-behavior:none}'+PULSE_CSS
    document.head.appendChild(s)
    return()=>document.head.removeChild(s)
  },[])

  const renderPage = () => {
    switch(page){
      case 'home':        return <HomeScreen        user={user} onNav={setPage}/>
      case 'tracking':    return <TrackingScreen/>
      case 'vehicles':    return <VehiclesScreen/>
      case 'alerts':      return <AlertsScreen/>
      case 'more':        return <MoreScreen        user={user} onLogout={onLogout} onNav={setPage}/>
      case 'drivers':     return <DriversScreen     onBack={()=>setPage('more')}/>
      case 'devices':     return <DevicesScreen     onBack={()=>setPage('more')}/>
      case 'geofences':   return <GeofencesScreen   onBack={()=>setPage('more')}/>
      case 'reports':     return <ReportsScreen     onBack={()=>setPage('more')}/>
      case 'history':     return <HistoryScreen     onBack={undefined}/>
      case 'users':       return <UsersScreen       onBack={()=>setPage('more')} user={user}/>
      case 'settings':    return <SettingsScreen    onBack={()=>setPage('more')} user={user} lang={lang} onToggleLanguage={onToggleLanguage}/>
      case 'maintenance': return <MaintenanceScreen onBack={()=>setPage('more')}/>
      case 'fuel':        return <FuelScreen        onBack={()=>setPage('more')}/>
      case 'expenses':    return <ExpensesScreen    onBack={()=>setPage('more')}/>
      case 'spareparts':  return <SparePartsScreen  onBack={()=>setPage('more')}/>
      case 'documents':   return <DocumentsScreen   onBack={()=>setPage('more')}/>
      default:            return <HomeScreen        user={user} onNav={setPage}/>
    }
  }

  return (
    <div style={{ position:'fixed', inset:0, background:C.bg, fontFamily:"'Inter','Kantumruy Pro',system-ui,-apple-system,sans-serif", display:'flex', flexDirection:'column', overflow:'hidden', paddingTop:'env(safe-area-inset-top)' }}>
      {renderPage()}
      <Nav active={page} onNav={setPage} unread={unread}/>
    </div>
  )
}