import { useState, useEffect, useRef } from 'react'
import { Eye, EyeOff, AlertCircle, LogIn, Cpu, MessageCircle, ArrowLeft, Phone, User } from 'lucide-react'
import { t } from '../constants/i18n.js'

const BLUE  = '#1B6BB5'
const BLUED = '#0F3460'
const BLUEL = '#EFF6FF'
const ACCENT= '#2563EB'
const NAVY  = '#0F172A'
const RED   = '#DC2626'
const GRAY  = '#64748B'
const FAINT = '#94A3B8'
const BORDER= '#E2E8F0'

export default function Login({ onLogin, loading, error, otpPending, onVerifyOtp, onCancelOtp, onResendOtp, linkRequired, onCancelLinkRequired }) {
  const [mode,     setMode]     = useState('username') // 'username' | 'phone'
  const [username, setUsername] = useState('')
  const [phone,    setPhone]    = useState('')
  const [password, setPassword] = useState('')
  const [showPass, setShowPass] = useState(false)
  const [focusId,  setFocusId]  = useState(false) // username OR phone field, whichever is shown
  const [focusP,   setFocusP]   = useState(false)
  const [code,     setCode]     = useState('')
  const [focusC,   setFocusC]   = useState(false)
  const [resendIn, setResendIn] = useState(0)   // seconds left before "Resend code" can be tapped again
  const [resendMsg,setResendMsg]= useState('')

  const identifier = mode === 'username' ? username : phone
  const canSubmit = identifier.trim() && password && !loading
  const canVerify = code.trim().length === 6 && !loading

  // Builds the credentials object App.handleLogin expects -- shape
  // depends on which mode the toggle is on.
  const credentials = () => mode === 'username'
    ? { username, password }
    : { phone_number: phone, password }

  const submit = async e => {
    e.preventDefault()
    if (!canSubmit) return
    await onLogin(credentials())
  }

  const submitOtp = async e => {
    e.preventDefault()
    if (!canVerify) return
    await onVerifyOtp(code.trim())
  }

  // Starts a fresh 30s cooldown the moment the OTP screen appears, and
  // every time it reappears for a new attempt -- matches the server's
  // own throttle (3/min) closely enough to avoid most 429s, without the
  // user needing to know that number.
  useEffect(() => {
    if (!otpPending) return
    setResendIn(30)
    setResendMsg('')
  }, [otpPending])

  useEffect(() => {
    if (resendIn <= 0) return
    const id = setInterval(() => setResendIn(s => Math.max(0, s - 1)), 1000)
    return () => clearInterval(id)
  }, [resendIn])

  const handleResend = async () => {
    if (resendIn > 0 || !onResendOtp) return
    setResendIn(30)
    setResendMsg('Sending…')
    try {
      await onResendOtp()
      setResendMsg('New code sent!')
    } catch {
      setResendMsg('Could not resend -- try again shortly.')
    }
  }

  // Retry after actually linking in Telegram -- same identifier/password
  // still in state, so this just re-runs login() to check fresh.
  const retryAfterLink = () => onLogin(credentials())

  // The instant the "link Telegram first" step appears, open the bot
  // chat for them in a new tab -- no tap needed. Guarded by a ref (not
  // state) so it fires once per login attempt, not on every re-render
  // while they're sitting on this screen (e.g. the "Checking…" state
  // while retryAfterLink is in flight).
  const openedForLink = useRef(null)
  useEffect(() => {
    if (linkRequired && openedForLink.current !== linkRequired) {
      openedForLink.current = linkRequired
      const handle = (linkRequired.botUsername || '').replace(/^@/, '')
      if (handle) window.open(`https://t.me/${handle}`, '_blank', 'noopener,noreferrer')
    }
    if (!linkRequired) openedForLink.current = null
  }, [linkRequired])

  return (
    <div className="kvh-login-wrap">

      {/* ── Left: live-tracking panel ───────────────────────── */}
      <div className="kvh-login-left">
        <svg className="kvh-login-routes" viewBox="0 0 400 560" preserveAspectRatio="none">
          <path d="M -20 420 C 80 380, 120 460, 200 380 S 340 240, 420 180" stroke="#2563EB" strokeWidth="2" fill="none" opacity="0.55"/>
          <path d="M -20 420 C 80 380, 120 460, 200 380 S 340 240, 420 180" stroke="#2563EB" strokeWidth="1" fill="none" opacity="0.25" strokeDasharray="2 6"/>
        </svg>
        <div className="kvh-login-ping" style={{ top:'67%', left:'49%' }} />
        <div className="kvh-login-dot"  style={{ top:'43%', left:'75%' }} />
        <div className="kvh-login-dot"  style={{ top:'74%', left:'20%' }} />

        <div className="kvh-login-brand">{t('login.brand')}</div>

        <div className="kvh-login-copy">
          <h3>Every vehicle, right where it actually is.</h3>
          <p>Sign in to keep watching your fleet move in real time.</p>
        </div>

        <div className="kvh-login-live">
          <span className="kvh-login-livedot" /> Live &nbsp;·&nbsp; tracking active
        </div>
      </div>

      {/* ── Right: sign-in form ─────────────────────────────── */}
      <div className="kvh-login-right">
        <div className="kvh-login-card">

          {/* Logo area */}
          <div style={{ textAlign: 'center', marginBottom: 32 }}>
            <img
              src="/kvh-logo.png"
              alt="KVH"
              style={{ height: 44, marginBottom: 14, objectFit: 'contain' }}
              onError={e => {
                e.target.style.display = 'none'
                e.target.nextSibling.style.display = 'flex'
              }}
            />
            <div style={{ width:48, height:48, borderRadius:14, background:`linear-gradient(135deg,${BLUED},${BLUE})`, display:'none', alignItems:'center', justifyContent:'center', margin:'0 auto 14px', boxShadow:`0 8px 24px ${BLUE}44` }}>
              <Cpu size={24} color="white"/>
            </div>

            <div style={{ fontWeight:800, fontSize:21, color:NAVY, letterSpacing:.2, marginBottom:4 }}>
              Welcome back
            </div>
            <div style={{ color:FAINT, fontSize:13 }}>
              {t('login.subtitle')}
            </div>
          </div>

          {/* Error */}
          {error && (
            <div style={{
              display:'flex', alignItems:'center', gap:10,
              background:'#FEF2F2', border:'1px solid #FECACA',
              borderRadius:12, padding:'11px 14px', marginBottom:22,
            }}>
              <AlertCircle size={15} color={RED} style={{ flexShrink:0 }}/>
              <span style={{ color:RED, fontSize:13, fontWeight:500 }}>{error}</span>
            </div>
          )}

          {/* Link-required step -- the password was correct, but this
              account has a phone number and hasn't linked Telegram yet.
              Login is refused until they do. */}
          {linkRequired ? (
            <div>
              <div style={{ display:'flex', alignItems:'center', gap:10, marginBottom:20 }}>
                <div style={{ width:40, height:40, borderRadius:12, background:BLUEL, display:'flex', alignItems:'center', justifyContent:'center', flexShrink:0 }}>
                  <MessageCircle size={19} color={BLUE} />
                </div>
                <div style={{ fontSize:13, color:GRAY, lineHeight:1.4 }}>
                  Your password is correct, but this account needs to link Telegram before signing in. We just opened the bot chat in a new tab for you.
                </div>
              </div>

              <ol style={{ margin:'0 0 24px', paddingLeft:20, fontSize:13.5, color:NAVY, lineHeight:1.9 }}>
                <li>
                  Didn't open? Message{' '}
                  {linkRequired.botUsername ? (() => {
                    // The .env value may or may not already include the
                    // leading "@" -- strip it before re-adding our own so
                    // it never shows up doubled ("@@bot_name").
                    const handle = linkRequired.botUsername.replace(/^@/, '')
                    return (
                      <a
                        href={`https://t.me/${handle}`}
                        target="_blank" rel="noreferrer"
                        style={{ color:BLUE, fontWeight:700, textDecoration:'none' }}
                      >
                        @{handle}
                      </a>
                    )
                  })() : 'the KVH login bot'}
                </li>
                <li>Send <strong>/start</strong></li>
                <li>Tap <strong>Share my contact</strong> when it asks</li>
              </ol>

              <button
                type="button"
                onClick={retryAfterLink}
                disabled={loading}
                style={{
                  width:'100%', padding:'14px',
                  background: loading ? BORDER : `linear-gradient(135deg, ${BLUED}, ${BLUE})`,
                  color: loading ? FAINT : 'white',
                  border:'none', borderRadius:13,
                  fontSize:15, fontWeight:700,
                  cursor: loading ? 'not-allowed' : 'pointer',
                  display:'flex', alignItems:'center', justifyContent:'center', gap:10,
                  boxShadow: loading ? 'none' : `0 6px 20px ${BLUE}44`,
                  transition:'all .2s', letterSpacing:.2, marginBottom:14,
                }}>
                {loading ? (
                  <>
                    <div style={{ width:18, height:18, borderRadius:'50%', border:'2.5px solid rgba(255,255,255,.3)', borderTopColor:'white', animation:'kvh-spin .7s linear infinite', flexShrink:0 }}/>
                    Checking…
                  </>
                ) : (
                  <>
                    <LogIn size={17}/>
                    I've linked it — Try again
                  </>
                )}
              </button>

              <button
                type="button"
                onClick={onCancelLinkRequired}
                style={{ width:'100%', padding:'10px', background:'none', border:'none', cursor:'pointer', color:GRAY, fontSize:13, fontWeight:600, display:'flex', alignItems:'center', justifyContent:'center', gap:6 }}>
                <ArrowLeft size={14} /> Back to sign in
              </button>
            </div>
          ) : otpPending ? (
            <form onSubmit={submitOtp}>
              <div style={{ display:'flex', alignItems:'center', gap:10, marginBottom:20 }}>
                <div style={{ width:40, height:40, borderRadius:12, background:BLUEL, display:'flex', alignItems:'center', justifyContent:'center', flexShrink:0 }}>
                  <MessageCircle size={19} color={BLUE} />
                </div>
                <div style={{ fontSize:13, color:GRAY, lineHeight:1.4 }}>
                  We sent a 6-digit code to your Telegram. Enter it below to finish signing in.
                </div>
              </div>

              <div style={{ marginBottom:24 }}>
                <label style={{ display:'block', fontSize:12, fontWeight:700, color:GRAY, marginBottom:7, letterSpacing:.3, textTransform:'uppercase' }}>
                  Login Code
                </label>
                <div style={{
                  display:'flex', alignItems:'center',
                  border:`1.5px solid ${focusC ? BLUE : BORDER}`,
                  borderRadius:12, background: focusC ? BLUEL : '#FAFBFC',
                  transition:'all .2s', overflow:'hidden',
                }}>
                  <input
                    type="text"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={6}
                    value={code}
                    onChange={e => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                    onFocus={() => setFocusC(true)}
                    onBlur={()  => setFocusC(false)}
                    placeholder="000000"
                    autoFocus
                    style={{ width:'100%', padding:'13px 14px', border:'none', outline:'none', fontSize:22, letterSpacing:8, textAlign:'center', color:NAVY, background:'transparent', fontWeight:700 }}
                  />
                </div>
              </div>

              <button
                type="submit"
                disabled={!canVerify}
                style={{
                  width:'100%', padding:'14px',
                  background: canVerify ? `linear-gradient(135deg, ${BLUED}, ${BLUE})` : BORDER,
                  color: canVerify ? 'white' : FAINT,
                  border:'none', borderRadius:13,
                  fontSize:15, fontWeight:700,
                  cursor: canVerify ? 'pointer' : 'not-allowed',
                  display:'flex', alignItems:'center', justifyContent:'center', gap:10,
                  boxShadow: canVerify ? `0 6px 20px ${BLUE}44` : 'none',
                  transition:'all .2s', letterSpacing:.2, marginBottom:14,
                }}>
                {loading ? (
                  <>
                    <div style={{ width:18, height:18, borderRadius:'50%', border:'2.5px solid rgba(255,255,255,.3)', borderTopColor:'white', animation:'kvh-spin .7s linear infinite', flexShrink:0 }}/>
                    Verifying…
                  </>
                ) : (
                  <>
                    <LogIn size={17}/>
                    Verify & Sign In
                  </>
                )}
              </button>

              <div style={{ textAlign:'center', marginBottom:10 }}>
                {resendMsg && (
                  <div style={{ fontSize:12.5, color: resendMsg.startsWith('Could not') ? RED : GRAY, marginBottom:6 }}>
                    {resendMsg}
                  </div>
                )}
                <button
                  type="button"
                  onClick={handleResend}
                  disabled={resendIn > 0}
                  style={{
                    background:'none', border:'none', padding:4,
                    fontSize:13, fontWeight:600,
                    color: resendIn > 0 ? FAINT : BLUE,
                    cursor: resendIn > 0 ? 'default' : 'pointer',
                  }}>
                  {resendIn > 0 ? `Resend code in ${resendIn}s` : "Didn't get a code? Resend"}
                </button>
              </div>

              <button
                type="button"
                onClick={onCancelOtp}
                style={{ width:'100%', padding:'10px', background:'none', border:'none', cursor:'pointer', color:GRAY, fontSize:13, fontWeight:600, display:'flex', alignItems:'center', justifyContent:'center', gap:6 }}>
                <ArrowLeft size={14} /> Back to sign in
              </button>
            </form>
          ) : (
          <form onSubmit={submit}>

            {/* Username / Phone Number toggle */}
            <div className="kvh-login-seg">
              <button
                type="button"
                className={mode === 'username' ? 'active' : ''}
                onClick={() => setMode('username')}
              >
                {t('login.username')}
              </button>
              <button
                type="button"
                className={mode === 'phone' ? 'active' : ''}
                onClick={() => setMode('phone')}
              >
                Phone Number
              </button>
            </div>

            {/* Username / Phone field (one or the other, same slot) */}
            <div style={{ marginBottom:16 }}>
              <label style={{ display:'block', fontSize:12, fontWeight:700, color:GRAY, marginBottom:7, letterSpacing:.3, textTransform:'uppercase' }}>
                {mode === 'username' ? t('login.username') : 'Phone Number'}
              </label>
              <div style={{
                display:'flex', alignItems:'center',
                border:`1.5px solid ${focusId ? BLUE : BORDER}`,
                borderRadius:12, background: focusId ? BLUEL : '#FAFBFC',
                transition:'all .2s', overflow:'hidden',
              }}>
                <div style={{ padding:'0 14px', color: focusId ? BLUE : FAINT, flexShrink:0, display:'flex' }}>
                  {mode === 'username' ? <User size={16}/> : <Phone size={16}/>}
                </div>
                {mode === 'username' ? (
                  <input
                    key="username-field"
                    type="text"
                    value={username}
                    onChange={e => setUsername(e.target.value)}
                    onFocus={() => setFocusId(true)}
                    onBlur={()  => setFocusId(false)}
                    placeholder={t('login.usernamePlaceholder')}
                    autoComplete="username"
                    autoFocus
                    style={{ flex:1, padding:'13px 14px 13px 0', border:'none', outline:'none', fontSize:16, color:NAVY, background:'transparent' }}
                  />
                ) : (
                  <input
                    key="phone-field"
                    type="tel"
                    inputMode="tel"
                    value={phone}
                    onChange={e => setPhone(e.target.value)}
                    onFocus={() => setFocusId(true)}
                    onBlur={()  => setFocusId(false)}
                    placeholder="012 345 678"
                    autoComplete="tel"
                    autoFocus
                    style={{ flex:1, padding:'13px 14px 13px 0', border:'none', outline:'none', fontSize:16, color:NAVY, background:'transparent' }}
                  />
                )}
              </div>
            </div>

            {/* Password field */}
            <div style={{ marginBottom:28 }}>
              <label style={{ display:'block', fontSize:12, fontWeight:700, color:GRAY, marginBottom:7, letterSpacing:.3, textTransform:'uppercase' }}>
                {t('login.password')}
              </label>
              <div style={{
                display:'flex', alignItems:'center',
                border:`1.5px solid ${focusP ? BLUE : BORDER}`,
                borderRadius:12, background: focusP ? BLUEL : '#FAFBFC',
                transition:'all .2s', overflow:'hidden',
              }}>
                <div style={{ padding:'0 14px', color: focusP ? BLUE : FAINT, flexShrink:0, display:'flex' }}>
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>
                  </svg>
                </div>
                <input
                  type={showPass ? 'text' : 'password'}
                  value={password}
                  onChange={e => setPassword(e.target.value)}
                  onFocus={() => setFocusP(true)}
                  onBlur={()  => setFocusP(false)}
                  placeholder={t('login.passwordPlaceholder')}
                  autoComplete="current-password"
                  style={{ flex:1, padding:'13px 0', border:'none', outline:'none', fontSize:16, color:NAVY, background:'transparent' }}
                />
                <button
                  type="button"
                  onClick={() => setShowPass(p => !p)}
                  style={{ padding:'0 14px', background:'none', border:'none', cursor:'pointer', color:FAINT, display:'flex', flexShrink:0 }}>
                  {showPass ? <EyeOff size={16}/> : <Eye size={16}/>}
                </button>
              </div>
            </div>

            {/* Submit button */}
            <button
              type="submit"
              disabled={!canSubmit}
              style={{
                width:'100%', padding:'14px',
                background: canSubmit
                  ? `linear-gradient(135deg, ${BLUED}, ${BLUE})`
                  : BORDER,
                color: canSubmit ? 'white' : FAINT,
                border:'none', borderRadius:13,
                fontSize:15, fontWeight:700,
                cursor: canSubmit ? 'pointer' : 'not-allowed',
                display:'flex', alignItems:'center', justifyContent:'center', gap:10,
                boxShadow: canSubmit ? `0 6px 20px ${BLUE}44` : 'none',
                transition:'all .2s',
                letterSpacing:.2,
              }}>
              {loading ? (
                <>
                  <div style={{ width:18, height:18, borderRadius:'50%', border:'2.5px solid rgba(255,255,255,.3)', borderTopColor:'white', animation:'kvh-spin .7s linear infinite', flexShrink:0 }}/>
                  {t('login.signingIn')}
                </>
              ) : (
                <>
                  <LogIn size={17}/>
                  {t('login.signIn')}
                </>
              )}
            </button>
          </form>
          )}

          <div className="kvh-login-footer">
            {t('login.footer')}
          </div>
        </div>
      </div>

      <style>{`
        * { box-sizing: border-box; }
        @keyframes kvh-spin { to { transform:rotate(360deg) } }
        @keyframes kvh-ping {
          0%   { box-shadow: 0 0 0 0 rgba(96,165,250,.55); }
          70%  { box-shadow: 0 0 0 14px rgba(96,165,250,0); }
          100% { box-shadow: 0 0 0 0 rgba(96,165,250,0); }
        }
        @keyframes kvh-blink { 0%, 100% { opacity:1 } 50% { opacity:.25 } }

        .kvh-login-wrap {
          min-height: 100dvh;
          display: flex;
          font-family: 'Inter', system-ui, -apple-system, sans-serif;
        }

        /* ── Left panel ── */
        .kvh-login-left {
          width: 44%;
          min-width: 340px;
          background: linear-gradient(165deg, #0B1220, ${NAVY} 60%);
          position: relative;
          overflow: hidden;
          display: flex;
          flex-direction: column;
          justify-content: space-between;
          padding: 40px 44px;
          color: white;
        }
        .kvh-login-routes { position:absolute; inset:0; width:100%; height:100%; }
        .kvh-login-ping, .kvh-login-dot {
          position: absolute; width: 9px; height: 9px; border-radius: 50%;
          background: #60A5FA; transform: translate(-50%, -50%);
        }
        .kvh-login-ping { animation: kvh-ping 2.2s infinite; }
        .kvh-login-dot  { width:6px; height:6px; background:#475569; }
        .kvh-login-brand {
          position: relative; z-index: 2;
          font-weight: 800; font-size: 20px; letter-spacing: .2px;
        }
        .kvh-login-copy { position: relative; z-index: 2; max-width: 280px; }
        .kvh-login-copy h3 { font-size: 22px; font-weight: 700; line-height: 1.4; margin: 0 0 10px; }
        .kvh-login-copy p  { font-size: 13.5px; color: #94A3B8; line-height: 1.6; margin: 0; }
        .kvh-login-live {
          position: relative; z-index: 2;
          display: flex; align-items: center; gap: 8px;
          font-size: 12.5px; color: #A5B4FC; font-weight: 500;
        }
        .kvh-login-livedot {
          width: 7px; height: 7px; border-radius: 50%; background: #34D399;
          animation: kvh-blink 1.6s infinite;
        }

        /* ── Right panel ── */
        .kvh-login-right {
          width: 56%;
          flex: 1;
          display: flex;
          align-items: center;
          justify-content: center;
          background: #F1F5F9;
          padding: 32px 20px;
          overflow-y: auto;
        }
        .kvh-login-card {
          width: 100%;
          max-width: 380px;
          background: white;
          border-radius: 20px;
          box-shadow: 0 20px 48px rgba(15,23,42,.1);
          padding: 40px 34px 0;
          overflow: hidden;
        }
        .kvh-login-footer {
          margin: 28px -34px 0;
          padding: 14px 34px;
          background: #F8FAFC;
          border-top: 1px solid #F1F5F9;
          text-align: center;
          color: ${FAINT}; font-size: 11px;
        }

        /* ── Username / Phone segmented toggle ── */
        .kvh-login-seg {
          display: flex; background: #F1F5F9; border-radius: 11px;
          padding: 3px; margin-bottom: 20px;
        }
        .kvh-login-seg button {
          flex: 1; border: none; background: transparent; padding: 9px 0;
          font-size: 12.5px; font-weight: 700; color: ${GRAY};
          border-radius: 8px; cursor: pointer; font-family: inherit;
          transition: all .15s;
        }
        .kvh-login-seg button.active {
          background: white; color: ${ACCENT};
          box-shadow: 0 1px 4px rgba(15,23,42,.12);
        }

        /* ── Mobile: left panel becomes a compact top banner ── */
        @media (max-width: 880px) {
          .kvh-login-wrap { flex-direction: column; }
          .kvh-login-left {
            width: 100%; min-width: 0; height: 190px;
            padding: 22px 24px; flex-shrink: 0;
          }
          .kvh-login-copy { display: none; }
          .kvh-login-right { width: 100%; padding: 28px 16px 40px; }
          .kvh-login-card { padding: 32px 24px 0; }
          .kvh-login-footer { margin: 24px -24px 0; padding: 14px 24px; }
        }
      `}</style>
    </div>
  )
}
