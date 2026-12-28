import { useState, useEffect, useRef } from 'react'
import { ChevronLeft, Bell, Languages, ChevronDown, LogOut, Info, Cpu } from 'lucide-react'
import { C } from '../../constants/colors.js'
import { NAV } from '../../constants/nav.js'
import { t } from '../../constants/i18n.js'

/* Put your image in frontend/public/ and set the file name here -- same
   convention the old Header used for the account avatar, now living here
   instead. If the file is missing, the initials badge shows instead. */
const DEFAULT_AVATAR = 'pf.png'
const AVATAR_FIT     = 'cover'

function initials(name = '') {
  const parts = name.trim().split(/\s+/).filter(Boolean)
  if (parts.length === 0) return '?'
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase()
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase()
}

const EASE = 'cubic-bezier(.4,0,.2,1)'

/* Bright "Daylight Ops" theme — white sidebar, navy text, a single confident
   blue accent (the same C.accent used across the rest of the app), so the
   sidebar finally matches the light, blue-accented look of every other page
   instead of sitting apart as a dark console. */
const ACCENT        = C.accent        // '#2563EB'
const ACCENT_DARK   = '#FFFFFF'       // icon color sitting on top of the solid accent badge
const ACCENT_TINT   = '#EBF2FE'
const ACCENT_TINT_H = '#DCE9FD'
const HAIRLINE      = C.border
const HOVER_BG       = '#F3F6FB'
const ONLINE         = C.accent

/* Group nav items by category so a 14-item list becomes 4 short, scannable groups. */
/* Any id not listed here falls into "More" automatically, so nothing breaks if the */
/* NAV array changes or gains new items later. Section labels are translated via t(). */
const SECTIONS = [
  { labelKey: 'sidebar.section.overview',   ids: ['dashboard', 'live', 'menu'] },
  { labelKey: 'sidebar.section.fleet',      ids: ['vehicles', 'devices', 'drivers', 'geofences'] },
  { labelKey: 'sidebar.section.operations', ids: ['history', 'alerts', 'reports', 'maintenance', 'fuel'] },
  { labelKey: 'sidebar.section.inventory',  ids: ['spareparts', 'documents', 'expenses'] },
  { labelKey: 'sidebar.section.admin',      ids: ['users', 'settings', 'sms'] },
]

/* Label that fades + shrinks smoothly instead of popping in/out when the sidebar collapses */
function FadeLabel({ collapsed, maxWidth = 160, style, children }) {
  return (
    <span style={{
      display: 'inline-block', overflow: 'hidden', whiteSpace: 'nowrap',
      opacity: collapsed ? 0 : 1,
      maxWidth: collapsed ? 0 : maxWidth,
      transition: `opacity .15s ${EASE}, max-width .22s ${EASE}`,
      transitionDelay: collapsed ? '0s' : '.05s',
      ...style,
    }}>
      {children}
    </span>
  )
}

export default function Sidebar({ current, active, onNav, unread = 0, user, onLogout, lang, onToggleLanguage }) {
  const currentPage = current ?? active   // accepts either prop name, in case App.jsx passes 'active'
  const [collapsed, setCollapsed] = useState(false)
  const [mounted,   setMounted]   = useState(false)

  // ── Moved here from the old Header: clock, language toggle, notification
  // bell, and the account dropdown (About / Config Info / Sign out) --
  // Header.jsx is gone, this is now the only chrome outside page content.
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 1000)
    return () => clearInterval(id)
  }, [])
  const isKhmer = lang === 'km'

  const avatarSrc = user?.photo || DEFAULT_AVATAR
  const [imgFailed, setImgFailed] = useState(false)
  useEffect(() => { setImgFailed(false) }, [avatarSrc])

  const [accountOpen, setAccountOpen] = useState(false)
  const [accountPos,  setAccountPos]  = useState(null) // { bottom, left } in viewport coords
  const accountRef = useRef(null)
  const accountBtnRef = useRef(null)

  const toggleAccountMenu = () => {
    if (!accountOpen && accountBtnRef.current) {
      const r = accountBtnRef.current.getBoundingClientRect()
      setAccountPos({
        bottom: window.innerHeight - r.top + 8,
        left:   collapsed ? r.right + 10 : r.left,
      })
    }
    setAccountOpen(o => !o)
  }

  useEffect(() => {
    if (!accountOpen) return
    const onClick = e => { if (accountRef.current && !accountRef.current.contains(e.target)) setAccountOpen(false) }
    const onKey   = e => { if (e.key === 'Escape') setAccountOpen(false) }
    document.addEventListener('mousedown', onClick)
    document.addEventListener('keydown', onKey)
    return () => { document.removeEventListener('mousedown', onClick); document.removeEventListener('keydown', onKey) }
  }, [accountOpen])

  // Auto-collapse the sidebar only when navigating AWAY FROM the Menu page
  // (e.g. tapping any tile there) — ordinary Sidebar navigation elsewhere
  // doesn't trigger this.
  const prevPage = useRef(currentPage)
  useEffect(() => {
    if (prevPage.current === 'menu' && currentPage !== 'menu') {
      setCollapsed(true)
    }
    prevPage.current = currentPage
  }, [currentPage])

  // Single floating tooltip, positioned with real screen coordinates (position: fixed)
  // so it always shows fully — never clipped by the sidebar's own overflow:hidden.
  const [tip, setTip] = useState(null) // { label, top, left } | null

  // A click can navigate and swap out the hovered button's underlying page
  // without ever firing its mouseleave (the element just gets replaced), which
  // left the old tooltip floating with a stale label next to the new active
  // item. Clearing it on every page change guarantees it never lies about
  // which icon is which.
  useEffect(() => { setTip(null) }, [currentPage])

  useEffect(() => { const id = setTimeout(() => setMounted(true), 10); return () => clearTimeout(id) }, [])

  const showTip = (e, label) => {
    if (!collapsed) return
    const r = e.currentTarget.getBoundingClientRect()
    setTip({ label, top: r.top + r.height / 2, left: r.right + 10 })
  }
  const hideTip = () => setTip(null)

  const isAdmin = user?.role === 'admin'

  const perms = (() => {
    const p = user?.permissions
    if (Array.isArray(p) && p.length > 0) return p
    try {
      const parsed = JSON.parse(p)
      return Array.isArray(parsed) ? parsed : []
    } catch { return [] }
  })()

  const visible = NAV.filter(item => {
    if (!user) return false
    if (isAdmin) return true
    if (item.id === 'dashboard') return true
    return perms.includes(item.id)
  })

  const byId = Object.fromEntries(visible.map(item => [item.id, item]))
  const grouped = SECTIONS
    .map(section => ({ labelKey: section.labelKey, items: section.ids.map(id => byId[id]).filter(Boolean) }))
    .filter(section => section.items.length > 0)

  const groupedIds = new Set(SECTIONS.flatMap(s => s.ids))
  const leftover = visible.filter(item => !groupedIds.has(item.id))
  if (leftover.length > 0) grouped.push({ labelKey: 'sidebar.section.more', items: leftover })

  const NavButton = ({ id, Icon }) => {
    const isActive = currentPage === id
    const [hover, setHover] = useState(false)
    const label = t(`nav.${id}`)
    const bg = isActive ? (hover ? ACCENT_TINT_H : ACCENT_TINT) : (hover ? HOVER_BG : 'transparent')
    return (
      <button
        onClick={() => { hideTip(); onNav(id) }}
        onMouseEnter={e => { setHover(true); showTip(e, label) }}
        onMouseLeave={() => { setHover(false); hideTip() }}
        style={{
          width:'100%', display:'flex', alignItems:'center', gap:11,
          justifyContent: collapsed ? 'center' : 'flex-start',
          padding: collapsed ? '7px 0' : '7px 10px 7px 7px', borderRadius:9, border:'none',
          cursor:'pointer', marginBottom:2, textAlign:'left',
          background: bg,
          transform: hover && !collapsed ? 'translateX(3px)' : 'translateX(0)',
          transition: `background .15s ${EASE}, transform .18s ${EASE}`,
          position:'relative',
        }}
      >
        {/* Active page gets a solid-filled blue icon badge instead of a flat accent
            bar — reads as a selected button, not just a tinted list row. */}
        <div style={{
          width:28, height:28, borderRadius:7, flexShrink:0,
          display:'flex', alignItems:'center', justifyContent:'center',
          background: isActive ? ACCENT : 'transparent',
          boxShadow: isActive ? '0 3px 10px rgba(37,99,235,.3)' : 'none',
          transition: `background .18s ${EASE}, box-shadow .18s ${EASE}`,
        }}>
          <Icon size={15} color={isActive ? ACCENT_DARK : (hover ? C.mid : C.faint)} style={{ transition: `color .15s ${EASE}` }} />
        </div>
        <FadeLabel collapsed={collapsed} style={{ flex: collapsed ? 'none' : 1 }}>
          <span style={{ color: hover && !isActive ? ACCENT : '#1E3A8A', fontSize:13, fontWeight:700, transition: `color .15s ${EASE}` }}>
            {label}
          </span>
        </FadeLabel>
        {!collapsed && id === 'alerts' && unread > 0 && (
          <span style={{ background:'#DC2626', color:'white', borderRadius:20, padding:'1px 7px', fontSize:10, fontWeight:700, flexShrink:0 }}>
            {unread}
          </span>
        )}
        {collapsed && id === 'alerts' && unread > 0 && (
          <span style={{ position:'absolute', top:4, right:4, width:7, height:7, borderRadius:'50%', background:'#DC2626', border:'1.5px solid '+C.card }}/>
        )}
      </button>
    )
  }

  return (
    <div style={{ position:'relative', width: collapsed ? 72 : 240, minWidth: collapsed ? 72 : 240, flexShrink:0, zIndex:10, height:'100vh', transition: `width .24s ${EASE}, min-width .24s ${EASE}` }}>
      <style>{`
        @keyframes kvhLivePulse{0%{box-shadow:0 0 0 0 rgba(37,99,235,.4)}70%{box-shadow:0 0 0 6px rgba(37,99,235,0)}100%{box-shadow:0 0 0 0 rgba(37,99,235,0)}}
        @keyframes kvh-menu-pop-up { from { opacity:0; transform:translateY(6px) scale(.98); } to { opacity:1; transform:translateY(0) scale(1); } }
      `}</style>
      <div style={{
        width:'100%', height:'100%',
        background: C.card,
        display:'flex', flexDirection:'column', overflow:'hidden',
        borderRight:`1px solid ${HAIRLINE}`,
      }}>

        {/* ── Logo ───────────────────────────────────────────── */}
        <div style={{ padding: collapsed ? '20px 8px 16px' : '20px 18px 16px', display:'flex', alignItems:'center', justifyContent: collapsed ? 'center' : 'flex-start', transition: `padding .24s ${EASE}` }}>
          {collapsed
            ? <img src="/kvh-logo.png" alt="KVH" style={{ width:28, height:'auto', display:'block' }} />
            : <FadeLabel collapsed={collapsed} maxWidth={150}>
                <img src="/kvh-logo.png" alt="KVH Logo" style={{ width:132, height:'auto', display:'block' }} />
              </FadeLabel>}
        </div>

        <div style={{
          overflow: 'hidden',
          maxHeight: collapsed ? 0 : 36,
          opacity: collapsed ? 0 : 1,
          transition: `max-height .2s ${EASE}, opacity .15s ${EASE}`,
        }}>
          <div style={{ textAlign:'left', color:C.muted, fontSize:10.5, fontWeight:500, letterSpacing:.3, padding:'0 18px 14px', whiteSpace:'nowrap' }}>
            {t('sidebar.subtitle')}
          </div>
        </div>

        {/* ── Utility row — clock, language toggle, notification bell ── */}
        {/* ── (moved here from the old Header, which is now gone)      ── */}
        <div style={{
          display:'flex', alignItems:'center', gap:8,
          justifyContent: collapsed ? 'center' : 'space-between',
          padding: collapsed ? '0 8px 14px' : '0 18px 14px',
          transition: `padding .24s ${EASE}`,
        }}>
          <FadeLabel collapsed={collapsed} maxWidth={80}>
            <span style={{ color:C.faint, fontSize:11.5, fontVariantNumeric:'tabular-nums', whiteSpace:'nowrap' }}>
              {now.toLocaleTimeString('en-US', { hour12: true })}
            </span>
          </FadeLabel>

          <div style={{ display:'flex', alignItems:'center', gap:2 }}>
            <button
              onClick={onToggleLanguage}
              aria-label={isKhmer ? t('header.toEnglish') : t('header.toKhmer')}
              title={isKhmer ? t('header.toEnglish') : t('header.toKhmer')}
              style={{ background:'transparent', border:'none', cursor:'pointer', display:'flex', alignItems:'center', gap:4, padding:6, borderRadius:7, color:C.faint, fontSize:11.5, fontWeight:600, transition:`background .15s ${EASE}, color .15s ${EASE}` }}
              onMouseEnter={e => { e.currentTarget.style.color = C.mid; e.currentTarget.style.background = HOVER_BG }}
              onMouseLeave={e => { e.currentTarget.style.color = C.faint; e.currentTarget.style.background = 'transparent' }}
            >
              <Languages size={14} />
              <FadeLabel collapsed={collapsed} maxWidth={22}><span>{isKhmer ? 'KM' : 'EN'}</span></FadeLabel>
            </button>

            <button
              onClick={() => onNav('alerts')}
              aria-label="Alerts"
              title={t('nav.alerts')}
              style={{ position:'relative', background:'transparent', border:'none', cursor:'pointer', display:'flex', padding:6, borderRadius:7, color:C.faint, transition:`background .15s ${EASE}, color .15s ${EASE}` }}
              onMouseEnter={e => { e.currentTarget.style.color = C.mid; e.currentTarget.style.background = HOVER_BG }}
              onMouseLeave={e => { e.currentTarget.style.color = C.faint; e.currentTarget.style.background = 'transparent' }}
            >
              <Bell size={15} />
              {unread > 0 && (
                <span style={{ position:'absolute', top:1, right:1, background:'#EF4444', color:'white', borderRadius:'50%', minWidth:14, height:14, padding:'0 3px', display:'flex', alignItems:'center', justifyContent:'center', fontSize:8, fontWeight:700 }}>
                  {unread > 9 ? '9+' : unread}
                </span>
              )}
            </button>
          </div>
        </div>

        <div style={{ height:1, background:HAIRLINE, margin: collapsed ? '0 8px' : '0 18px', transition: `margin .24s ${EASE}` }}/>

        {/* ── Nav ────────────────────────────────────────────── */}
        <div style={{ flex:1, overflowY:'auto', overflowX:'hidden', padding: collapsed ? '14px 8px' : '14px 10px', transition: `padding .24s ${EASE}` }}>
          {grouped.map((section, i) => (
            <div key={section.labelKey} style={{
              marginBottom: i < grouped.length - 1 ? 16 : 0,
              opacity: mounted ? 1 : 0,
              transform: mounted ? 'translateY(0)' : 'translateY(4px)',
              transition: `opacity .25s ${EASE} ${i * 0.04}s, transform .25s ${EASE} ${i * 0.04}s`,
            }}>
              <div style={{
                overflow:'hidden',
                maxHeight: collapsed ? 0 : 18,
                opacity: collapsed ? 0 : 1,
                transition: `max-height .18s ${EASE}, opacity .13s ${EASE}`,
              }}>
                <div style={{ padding:'0 10px 6px', color:C.faint, fontSize:10.5, fontWeight:600, letterSpacing:.4, whiteSpace:'nowrap' }}>
                  {t(section.labelKey)}
                </div>
              </div>
              {section.items.map(item => <NavButton key={item.id} id={item.id} Icon={item.Icon} />)}
            </div>
          ))}
        </div>

        {/* ── Live status strip — a signal that the fleet feed is up, grounding ── */}
        {/* ── the sidebar in what this app actually does rather than decoration ── */}
        <div style={{ padding: collapsed ? '0 8px 10px' : '0 14px 10px', transition: `padding .24s ${EASE}` }}>
          <div style={{
            display:'flex', alignItems:'center', gap: collapsed ? 0 : 8,
            justifyContent: collapsed ? 'center' : 'flex-start',
            background:ACCENT_TINT, border:'1px solid #CFE0FB',
            borderRadius:9, padding: collapsed ? '7px 0' : '7px 11px',
            transition: `padding .24s ${EASE}`,
          }}>
            <span style={{ width:7, height:7, borderRadius:'50%', background:ONLINE, flexShrink:0, animation:'kvhLivePulse 2s infinite' }}/>
            <FadeLabel collapsed={collapsed} maxWidth={140}>
              <span style={{ color:ACCENT, fontSize:11, fontWeight:600, whiteSpace:'nowrap' }}>Fleet feed online</span>
            </FadeLabel>
          </div>
        </div>

        {/* ── Account — moved here from the old Header's profile dropdown ── */}
        <div ref={accountRef} style={{ position:'relative', borderTop:`1px solid ${HAIRLINE}` }}>
          <button
            ref={accountBtnRef}
            onClick={toggleAccountMenu}
            aria-haspopup="true"
            aria-expanded={accountOpen}
            style={{
              width:'100%', display:'flex', alignItems:'center', gap:9,
              justifyContent: collapsed ? 'center' : 'flex-start',
              padding: collapsed ? '12px 8px' : '10px 14px',
              background:'transparent', border:'none', cursor:'pointer',
              transition: `padding .24s ${EASE}, background .15s ${EASE}`,
            }}
            onMouseEnter={e => { e.currentTarget.style.background = HOVER_BG }}
            onMouseLeave={e => { e.currentTarget.style.background = 'transparent' }}
          >
            <div style={{
              width:30, height:30, borderRadius:'50%', flexShrink:0, overflow:'hidden',
              border:`1px solid ${HAIRLINE}`, background: imgFailed ? ACCENT : C.card,
              display:'flex', alignItems:'center', justifyContent:'center',
              color:'white', fontSize:11, fontWeight:700,
            }}>
              {imgFailed ? (
                initials(user?.name || user?.username || 'Admin KVH')
              ) : (
                <img
                  src={avatarSrc}
                  alt="Profile"
                  onError={() => setImgFailed(true)}
                  style={{ width:'100%', height:'100%', objectFit:AVATAR_FIT, display:'block' }}
                />
              )}
            </div>
            <FadeLabel collapsed={collapsed} maxWidth={130} style={{ flex:1, minWidth:0 }}>
              <div style={{ color:'#1E3A8A', fontSize:12.5, fontWeight:700, whiteSpace:'nowrap', overflow:'hidden', textOverflow:'ellipsis', textAlign:'left' }}>
                {user?.name || 'Admin KVH'}
              </div>
            </FadeLabel>
            {!collapsed && (
              <ChevronDown size={13} color={C.faint} style={{ transition:'transform .15s ease', transform: accountOpen ? 'rotate(180deg)' : 'rotate(0deg)', flexShrink:0 }}/>
            )}
          </button>

          {accountOpen && accountPos && (
            <div style={{
              position:'fixed', bottom: accountPos.bottom, left: accountPos.left, minWidth:190,
              background:C.card, border:`1px solid ${HAIRLINE}`, borderRadius:10,
              boxShadow:'0 -10px 28px rgba(15,23,42,.14)',
              overflow:'hidden', zIndex:50, animation:'kvh-menu-pop-up .14s ease-out',
            }}>
              <div style={{ padding:'12px 14px', borderBottom:`1px solid ${HAIRLINE}` }}>
                <div style={{ color:'#1E3A8A', fontSize:13, fontWeight:700, whiteSpace:'nowrap', overflow:'hidden', textOverflow:'ellipsis' }}>
                  {user?.name || 'Admin KVH'}
                </div>
                <div style={{ color:C.faint, fontSize:11, marginTop:2, whiteSpace:'nowrap', overflow:'hidden', textOverflow:'ellipsis' }}>
                  {user?.email || user?.username || 'admin'}
                </div>
              </div>
              <button
                onClick={() => { setAccountOpen(false); onNav('about') }}
                style={{ width:'100%', display:'flex', alignItems:'center', gap:9, padding:'10px 14px', background:'transparent', border:'none', cursor:'pointer', color:C.mid, fontSize:12.5, fontWeight:600, transition:'background .12s ease' }}
                onMouseEnter={e => { e.currentTarget.style.background = HOVER_BG }}
                onMouseLeave={e => { e.currentTarget.style.background = 'transparent' }}
              >
                <Info size={14} />
                {t('header.about')}
              </button>
              <button
                onClick={() => { setAccountOpen(false); onNav('configInfo') }}
                style={{ width:'100%', display:'flex', alignItems:'center', gap:9, padding:'10px 14px', background:'transparent', border:'none', cursor:'pointer', color:C.mid, fontSize:12.5, fontWeight:600, transition:'background .12s ease' }}
                onMouseEnter={e => { e.currentTarget.style.background = HOVER_BG }}
                onMouseLeave={e => { e.currentTarget.style.background = 'transparent' }}
              >
                <Cpu size={14} />
                {t('header.configInfo')}
              </button>
              <div style={{ height:1, background:HAIRLINE, margin:'4px 0' }} />
              <button
                onClick={() => { setAccountOpen(false); onLogout?.() }}
                style={{ width:'100%', display:'flex', alignItems:'center', gap:9, padding:'10px 14px', background:'transparent', border:'none', cursor:'pointer', color:'#DC2626', fontSize:12.5, fontWeight:600, transition:'background .12s ease' }}
                onMouseEnter={e => { e.currentTarget.style.background = '#FEF2F2' }}
                onMouseLeave={e => { e.currentTarget.style.background = 'transparent' }}
              >
                <LogOut size={14} />
                {t('sidebar.signOut')}
              </button>
            </div>
          )}
        </div>
      </div>

      {/* ── Floating collapse toggle — kept fully inside the sidebar's own width ── */}
      {/* ── (not straddling the border) so it can never sit on top of page      ── */}
      {/* ── content, now that pages can start flush at the very top.            ── */}
      <button
        onClick={() => setCollapsed(c => !c)}
        title={collapsed ? t('sidebar.expand') : t('sidebar.collapse')}
        style={{
          position:'absolute', top:24, right:8, width:24, height:24, borderRadius:'50%',
          background:C.card, border:`1px solid ${HAIRLINE}`, color:C.muted,
          display:'flex', alignItems:'center', justifyContent:'center', cursor:'pointer',
          boxShadow:'0 2px 8px rgba(15,23,42,.12)', zIndex:50,
          transition: `background .15s ${EASE}, color .15s ${EASE}, border-color .15s ${EASE}`,
        }}
        onMouseEnter={e => { e.currentTarget.style.background=ACCENT_TINT; e.currentTarget.style.color=ACCENT; e.currentTarget.style.borderColor='#BFDBFE' }}
        onMouseLeave={e => { e.currentTarget.style.background=C.card; e.currentTarget.style.color=C.muted; e.currentTarget.style.borderColor=HAIRLINE }}
      >
        <span style={{ display:'flex', transform: collapsed ? 'rotate(180deg)' : 'rotate(0deg)', transition: `transform .24s ${EASE}` }}>
          <ChevronLeft size={13}/>
        </span>
      </button>

      {/* ── Floating tooltip — fixed to the viewport, so it's never clipped by the ── */}
      {/* ── sidebar's own overflow:hidden. Only ever shown while collapsed.        ── */}
      {tip && (
        <div style={{
          position:'fixed', top: tip.top, left: tip.left, transform:'translateY(-50%)',
          background:'#111827', color:'#F1F5F9', fontSize:12.5, fontWeight:500,
          padding:'6px 11px', borderRadius:7, whiteSpace:'nowrap',
          boxShadow:'0 8px 20px rgba(15,23,42,.3)', border:`1px solid ${HAIRLINE}`,
          pointerEvents:'none', zIndex:999,
        }}>
          {tip.label}
          <div style={{
            position:'absolute', left:-4, top:'50%', transform:'translateY(-50%) rotate(45deg)',
            width:7, height:7, background:'#111827', borderLeft:`1px solid ${HAIRLINE}`, borderBottom:`1px solid ${HAIRLINE}`,
          }}/>
        </div>
      )}
    </div>
  )
}
