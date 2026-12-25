import { useState, useEffect, useCallback, useRef } from 'react'
import { NAV } from './constants/nav.js'
import { api }  from './api/client.js'
import { C } from './constants/colors.js'
import { applyLanguage, getSavedLanguage, saveLanguage } from './constants/i18n.js'
import { UIProvider } from './components/ui/UIProvider.jsx'

import Login        from './pages/Login.jsx'
import MobileApp    from './components/MobileApp.jsx'
import Sidebar      from './components/layout/Sidebar.jsx'
import Header       from './components/layout/Header.jsx'

import Dashboard    from './pages/Dashboard.jsx'
import LiveTracking from './pages/LiveTracking.jsx'
import Vehicles     from './pages/Vehicles.jsx'
import History      from './pages/History.jsx'
import Alerts       from './pages/Alerts.jsx'
import Drivers      from './pages/Drivers.jsx'
import Geofences    from './pages/Geofences.jsx'
import Reports      from './pages/Reports.jsx'
import GPSDevices   from './pages/GPSDevices.jsx'
import Users        from './pages/Users.jsx'
import Settings     from './pages/Settings.jsx'
import Maintenance  from './pages/Maintenance.jsx'
import FuelTracking from './pages/FuelTracking.jsx'
import Menu         from './pages/Menu.jsx'
import SparePartsInventory from './pages/SparePartsInventory.jsx'
import VehicleDocuments    from './pages/VehicleDocuments.jsx'
import Expenses            from './pages/Expenses.jsx'
import CmOtherWork from './pages/carmaint/CmOtherWork.jsx'
import CmVehicleRoster from './pages/carmaint/CmVehicleRoster.jsx'
import CmMaintenanceRecords from './pages/carmaint/CmMaintenanceRecords.jsx'
import CmReminders from './pages/carmaint/CmReminders.jsx'
import CmFeePayments from './pages/carmaint/CmFeePayments.jsx'
import CmTaxPayments from './pages/carmaint/CmTaxPayments.jsx'
import CmOilChanges from './pages/carmaint/CmOilChanges.jsx'
import CmFuelRefills from './pages/carmaint/CmFuelRefills.jsx'
import CmGearboxOilChanges from './pages/carmaint/CmGearboxOilChanges.jsx'
import CmDifferentialOilChanges from './pages/carmaint/CmDifferentialOilChanges.jsx'
import CmMiscRepairCosts from './pages/carmaint/CmMiscRepairCosts.jsx'
import CmVehiclesUnderRepair from './pages/carmaint/CmVehiclesUnderRepair.jsx'
import CmFuelStations from './pages/carmaint/CmFuelStations.jsx'
import CmVehicleUsers from './pages/carmaint/CmVehicleUsers.jsx'
import CmVehicleUserChanges from './pages/carmaint/CmVehicleUserChanges.jsx'
import CmOutstandingInvoices from './pages/carmaint/CmOutstandingInvoices.jsx'
import CmExchangeRates from './pages/carmaint/CmExchangeRates.jsx'
import CmExpensePersons from './pages/carmaint/CmExpensePersons.jsx'
import CmVehicleSettings from './pages/carmaint/CmVehicleSettings.jsx'
import About      from './pages/About.jsx'
import ConfigInfo from './pages/ConfigInfo.jsx'
import { setCurrentUser } from './lib/currentUser.js'
import { UNAUTHORIZED_EVENT } from './lib/authToken.js'

// The hardcoded admin/admin1234 client-side bypass that used to live here
// is gone -- it let anyone who opened the browser's dev tools read the
// master password straight out of the bundled JS and sign in without
// ever touching the database. A real 'admin' account now exists in the
// DB instead (created automatically by migration 0015 the first time
// this deploys) with the same starting password -- change it from the
// Users page right after deploying this.

/* ── Persistent login ────────────────────────────────────────────
   Stored in localStorage (survives closing the browser/tab) with a
   30-day expiry, instead of sessionStorage (which wiped the login the
   moment the tab closed -- the "auto sign out" being fixed here). After
   30 days of no fresh login, the saved session is treated as expired
   and cleared, same end result as a sign-out. ──────────────────── */
const SESSION_KEY  = 'kvh_session'
const SESSION_DAYS = 30
function saveSession(user) {
  try {
    localStorage.setItem(SESSION_KEY, JSON.stringify({ user, expiresAt: Date.now() + SESSION_DAYS * 86400000 }))
  } catch {}
}
function loadSession() {
  try {
    const raw = localStorage.getItem(SESSION_KEY)
    if (!raw) return null
    const { user, expiresAt } = JSON.parse(raw)
    if (!expiresAt || Date.now() > expiresAt) { localStorage.removeItem(SESSION_KEY); return null }
    return user
  } catch { return null }
}
function clearSession() {
  try { localStorage.removeItem(SESSION_KEY) } catch {}
}

// Pages that render full-screen (no Sidebar/Header) with their own
// back-to-Menu button: every page built on the generic CarMaintPage.jsx
// template, plus CmVehicleRoster (its own bespoke layout, but now
// manages its own scroll + back button the same way). CmVehicleSettings
// is the one Car Maintenance page that still keeps the normal app chrome.
const CARMAINT_TEMPLATE_PAGES = [
  'cmOtherWork','cmMaintenanceRecords','cmReminders','cmFeePayments','cmTaxPayments',
  'cmOilChanges','cmFuelRefills','cmGearboxOilChanges','cmDifferentialOilChanges',
  'cmMiscRepairCosts','cmVehiclesUnderRepair','cmFuelStations','cmVehicleUsers',
  'cmVehicleUserChanges','cmOutstandingInvoices','cmExchangeRates','cmExpensePersons',
  'cmVehicleRoster',
]

// 'about' and 'configInfo' are reached from the profile dropdown, not the
// sidebar, and are plain informational/help pages -- every signed-in user
// can open them regardless of their permissions list.
const ALWAYS_ACCESSIBLE = ['about', 'configInfo']
const canAccess   = (user, id) => !user ? false : (ALWAYS_ACCESSIBLE.includes(id) || user.role === 'admin') ? true : Array.isArray(user.permissions) && user.permissions.includes(id)
const firstPage   = (user) => NAV.find(({ id }) => canAccess(user, id))?.id ?? 'dashboard'
const isMobileNow = () => window.innerWidth < 768

/* ── Page renderer ───────────────────────────────────────────── */
function Page({ id, navigate }) {
  switch (id) {
    case 'dashboard':   return <Dashboard/>
    case 'live':        return <LiveTracking/>
    case 'vehicles':    return <Vehicles onNavigate={navigate}/>
    case 'history':     return <History/>
    case 'alerts':      return <Alerts/>
    case 'drivers':     return <Drivers/>
    case 'geofences':   return <Geofences/>
    case 'reports':     return <Reports/>
    case 'devices':     return <GPSDevices/>
    case 'maintenance': return <Maintenance/>
    case 'fuel':        return <FuelTracking/>
    case 'users':       return <Users/>
    case 'settings':    return <Settings/>
    case 'menu':        return <Menu navigate={navigate}/>
    case 'spareparts':  return <SparePartsInventory/>
    case 'documents':   return <VehicleDocuments/>
    case 'expenses':    return <Expenses/>
    case 'cmOtherWork': return <CmOtherWork navigate={navigate}/>
    case 'cmVehicleRoster': return <CmVehicleRoster navigate={navigate}/>
    case 'cmMaintenanceRecords': return <CmMaintenanceRecords navigate={navigate}/>
    case 'cmReminders': return <CmReminders navigate={navigate}/>
    case 'cmFeePayments': return <CmFeePayments navigate={navigate}/>
    case 'cmTaxPayments': return <CmTaxPayments navigate={navigate}/>
    case 'cmOilChanges': return <CmOilChanges navigate={navigate}/>
    case 'cmFuelRefills': return <CmFuelRefills navigate={navigate}/>
    case 'cmGearboxOilChanges': return <CmGearboxOilChanges navigate={navigate}/>
    case 'cmDifferentialOilChanges': return <CmDifferentialOilChanges navigate={navigate}/>
    case 'cmMiscRepairCosts': return <CmMiscRepairCosts navigate={navigate}/>
    case 'cmVehiclesUnderRepair': return <CmVehiclesUnderRepair navigate={navigate}/>
    case 'cmFuelStations': return <CmFuelStations navigate={navigate}/>
    case 'cmVehicleUsers': return <CmVehicleUsers navigate={navigate}/>
    case 'cmVehicleUserChanges': return <CmVehicleUserChanges navigate={navigate}/>
    case 'cmOutstandingInvoices': return <CmOutstandingInvoices navigate={navigate}/>
    case 'cmExchangeRates': return <CmExchangeRates navigate={navigate}/>
    case 'cmExpensePersons': return <CmExpensePersons navigate={navigate}/>
    case 'cmVehicleSettings': return <CmVehicleSettings navigate={navigate}/>
    case 'about':       return <About/>
    case 'configInfo':  return <ConfigInfo navigate={navigate}/>
    default:            return <Dashboard/>
  }
}

/* ════════════════════════════════════════════════════════════
   APP
════════════════════════════════════════════════════════════ */
export default function App() {
  /* ── State ─────────────────────────────────────────────── */
  const [user,     setUser]     = useState(null)       // null = not logged in
  const [page,     setPage]     = useState('dashboard')
  const mainRef = useRef(null)

  // English / Khmer — mutate the shared dictionary (constants/i18n.js)
  // then flip a bit of state to force one re-render so every component
  // re-reads the mutated dictionary.
  const [lang, setLangState] = useState(() => {
    const saved = getSavedLanguage()
    applyLanguage(saved)
    return saved
  })
  const toggleLanguage = useCallback(() => {
    const next = lang === 'km' ? 'en' : 'km'
    applyLanguage(next)
    saveLanguage(next)
    setLangState(next)
  }, [lang])

  // Every page shares this one scroll container — without this, switching pages
  // keeps whatever scroll position the previous page was at, which can look like
  // an unwanted jump (most noticeable on pages with a chart, like Fuel Log).
  useEffect(() => {
    if (mainRef.current) mainRef.current.scrollTop = 0
  }, [page])
  const [mobile,   setMobile]   = useState(isMobileNow)
  const [loginErr, setLoginErr] = useState('')
  const [loginBusy,setLoginBusy]= useState(false)
  const [otpPending, setOtpPending] = useState(null) // null, or { client_id } once login() asks for a Telegram code
  const [linkRequired, setLinkRequired] = useState(null) // null, or { botUsername } when the account has a phone number but hasn't linked Telegram yet

  /* ── Restore session (persists up to 30 days, not just this tab) ── */
  useEffect(() => {
    const u = loadSession()
    if (u) {
      setUser(u)
      setPage(firstPage(u))
    }
  }, [])

  /* ── Persist session ───────────────────────────────────── */
  useEffect(() => {
    if (user) saveSession(user)
    else      clearSession()
  }, [user])

  /* ── Mirror the logged-in user into the API-layer singleton, so
     api/client.js can apply the Vehicle Group restriction without every
     page having to pass `user` down to every call site. ──────────── */
  useEffect(() => {
    setCurrentUser(user)
  }, [user])

  /* ── Responsive detection ──────────────────────────────── */
  useEffect(() => {
    const handler = () => setMobile(isMobileNow())
    window.addEventListener('resize', handler)
    return () => window.removeEventListener('resize', handler)
  }, [])

  /* ── Permission polling every 5 s (non-admin only) ─────── */
  useEffect(() => {
    if (!user || user.role === 'admin' || !user.client_id) return
    const poll = async () => {
      try {
        const fresh = await api.clients.get(user.client_id)
        if (fresh.status === 'inactive') { handleLogout(); return }
        setUser(prev => {
          const next = { ...prev, permissions: fresh.permissions ?? prev.permissions, name: fresh.name ?? prev.name, vehicle_group: fresh.vehicle_group ?? prev.vehicle_group }
          saveSession(next)
          return next
        })
        if (!canAccess(fresh, page)) setPage(firstPage(fresh))
      } catch {}
    }
    poll()
    const id = setInterval(poll, 5000)
    return () => clearInterval(id)
  }, [user?.client_id, page]) // eslint-disable-line

  /* ── LOGIN ─────────────────────────────────────────────── */
  // Applies a successful login/verify-otp response's user object -- shared
  // by both the no-2FA path and the OTP-verified path below.
  const applyLoggedInUser = (res) => {
    const u = res?.client ?? res?.user ?? (res?.client_id !== undefined ? res : null)
    if (!u) return false
    const normalised = { ...u, permissions: Array.isArray(u.permissions) ? u.permissions : [] }
    setUser(normalised)
    setPage(firstPage(normalised))
    return true
  }

  // credentials: { username, password } or { phone_number, password } --
  // Login decides which one to send based on its username/phone toggle.
  const handleLogin = async (credentials) => {
    setLoginErr('')
    setLoginBusy(true)

    try {
      const payload = credentials.phone_number
        ? { phone_number: credentials.phone_number.trim(), password: credentials.password }
        : { username: credentials.username.trim(), password: credentials.password }
      const res = await api.clients.login(payload)

      // Password was right, but this account has a phone number and
      // hasn't linked Telegram yet -- login is refused until they do.
      if (res?.telegram_link_required) {
        setLinkRequired({ botUsername: res.bot_username })
        return
      }

      // This account has Telegram 2FA linked -- client_login sent a code
      // instead of a token. Switch the Login screen into its OTP step;
      // handleVerifyOtp (below) finishes the job once the code comes back.
      // Also clear any stale linkRequired from an earlier attempt on this
      // same screen (e.g. the user just tapped "I've linked it -- Try
      // again" after sharing their contact) -- Login.jsx checks
      // linkRequired before otpPending, so leaving it set here kept the
      // "link your Telegram" screen showing even though the retry had
      // already succeeded and a real code was on its way.
      if (res?.otp_required) {
        setLinkRequired(null)
        setOtpPending({ client_id: res.client_id })
        return
      }

      if (applyLoggedInUser(res)) { setLinkRequired(null); return }   // ← App re-renders, Login unmounts automatically

      setLoginErr(credentials.phone_number ? 'Invalid phone number or password.' : 'Invalid username or password.')
    } catch (err) {
      setLoginErr(err.message || 'Login failed. Check your connection.')
    } finally {
      setLoginBusy(false)
    }
  }

  const handleVerifyOtp = async (code) => {
    setLoginErr('')
    setLoginBusy(true)
    try {
      const res = await api.clients.verifyOtp({ client_id: otpPending.client_id, code })
      if (applyLoggedInUser(res)) { setOtpPending(null); return }
      setLoginErr('Invalid or expired code.')
    } catch (err) {
      setLoginErr(err.message || 'Could not verify that code. Check your connection.')
    } finally {
      setLoginBusy(false)
    }
  }

  const handleResendOtp = async () => {
    await api.clients.resendOtp(otpPending.client_id)
  }

  // Back out of the OTP step to try logging in again (e.g. wrong account,
  // or the code expired and they'd rather re-enter their password than
  // wait) -- a fresh login() call issues a brand new code either way.
  const handleCancelOtp = () => { setOtpPending(null); setLoginErr('') }

  // Back out of the "link Telegram first" step -- same idea: re-submitting
  // the password re-checks telegram_chat_id fresh, so this is also how
  // someone retries after actually linking in Telegram.
  const handleCancelLinkRequired = () => { setLinkRequired(null); setLoginErr('') }

  /* ── LOGOUT ────────────────────────────────────────────── */
  // Local-only: drops the UI back to the login screen without calling the
  // API. Used both by the user-initiated logout below and by the forced
  // one -- a forced logout already happened *because* a request came back
  // 401, so calling the logout endpoint again there would just 401 again.
  const localLogout = useCallback(() => {
    setUser(null)
    setPage('dashboard')
    clearSession()
  }, [])

  const handleLogout = useCallback(() => {
    localLogout()
    api.clients.logout().catch(() => {})  // best-effort: invalidates the token server-side too
  }, [localLogout])

  /* ── Forced logout ─────────────────────────────────────────
     Fired by api/client.js whenever a request comes back 401 -- the
     token is already cleared by that point, this just makes sure the UI
     actually drops back to the login screen instead of sitting on a
     page where every action silently fails from then on. ──────────── */
  useEffect(() => {
    window.addEventListener(UNAUTHORIZED_EVENT, localLogout)
    return () => window.removeEventListener(UNAUTHORIZED_EVENT, localLogout)
  }, [localLogout])

  /* ── Navigate with guard ───────────────────────────────── */
  const navigate = useCallback((id) => {
    if (canAccess(user, id)) setPage(id)
  }, [user])

  /* ══════════════════════════════════════════════════════════
     RENDER
  ══════════════════════════════════════════════════════════ */

  /* Not logged in */
  if (!user) {
    return (
      <UIProvider>
        <Login
          onLogin={handleLogin}
          loading={loginBusy}
          error={loginErr}
          otpPending={!!otpPending}
          onVerifyOtp={handleVerifyOtp}
          onCancelOtp={handleCancelOtp}
          onResendOtp={handleResendOtp}
          linkRequired={linkRequired}
          onCancelLinkRequired={handleCancelLinkRequired}
        />
      </UIProvider>
    )
  }

  /* Mobile */
  if (mobile) {
    return (
      <UIProvider>
        <MobileApp user={user} onLogout={handleLogout} lang={lang} onToggleLanguage={toggleLanguage}/>
      </UIProvider>
    )
  }

  /* Desktop */
  const visibleNav = NAV.filter(({ id }) => canAccess(user, id))
  const safePage   = canAccess(user, page) ? page : firstPage(user)
  const fullScreen  = CARMAINT_TEMPLATE_PAGES.includes(safePage)

  if (fullScreen) {
    // Car Maintenance template pages manage their own scroll container
    // and their own back-to-Menu icon (see CarMaintPage.jsx), so no
    // Sidebar/Header and no shared mainRef here.
    return (
      <UIProvider>
        <div style={{ height:'100vh', overflow:'hidden', background:C.bg, fontFamily:"'Inter','Kantumruy Pro',system-ui,-apple-system,sans-serif" }}>
          <Page id={safePage} navigate={navigate}/>
        </div>
      </UIProvider>
    )
  }

  return (
    <UIProvider>
      <div style={{ display:'flex', height:'100vh', overflow:'hidden', background:C.bg, fontFamily:"'Inter','Kantumruy Pro',system-ui,-apple-system,sans-serif" }}>
        <Sidebar nav={visibleNav} active={safePage} onNav={navigate} user={user} onLogout={handleLogout}/>
        <div style={{ flex:1, display:'flex', flexDirection:'column', overflow:'hidden', minWidth:0 }}>
          <Header page={safePage} user={user} onLogout={handleLogout} onNavigate={navigate} lang={lang} onToggleLanguage={toggleLanguage}/>
          <main ref={mainRef} style={{ flex:1, overflowY:'auto', overflowX:'hidden', background:C.bg }}>
            <Page id={safePage} navigate={navigate}/>
          </main>
        </div>
      </div>
    </UIProvider>
  )
}
