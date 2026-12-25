import { useState } from 'react'
import { Eye, EyeOff, AlertCircle, LogIn, Cpu, MessageCircle, ArrowLeft } from 'lucide-react'
import { t } from '../constants/i18n.js'

const BLUE  = '#1B6BB5'
const BLUED = '#0F3460'
const BLUEL = '#EFF6FF'
const NAVY  = '#0F172A'
const RED   = '#DC2626'
const GRAY  = '#64748B'
const FAINT = '#94A3B8'
const BORDER= '#E2E8F0'

export default function Login({ onLogin, loading, error, otpPending, onVerifyOtp, onCancelOtp, linkRequired, onCancelLinkRequired }) {
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [showPass, setShowPass] = useState(false)
  const [focusU,   setFocusU]   = useState(false)
  const [focusP,   setFocusP]   = useState(false)
  const [code,     setCode]     = useState('')
  const [focusC,   setFocusC]   = useState(false)

  const canSubmit = username.trim() && password && !loading
  const canVerify = code.trim().length === 6 && !loading

  const submit = async e => {
    e.preventDefault()
    if (!canSubmit) return
    await onLogin(username, password)
  }

  const submitOtp = async e => {
    e.preventDefault()
    if (!canVerify) return
    await onVerifyOtp(code.trim())
  }

  // Retry after actually linking in Telegram -- same username/password
  // still in state, so this just re-runs login() to check fresh.
  const retryAfterLink = () => onLogin(username, password)

  return (
    <div style={{
      minHeight: '100dvh',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      background: `linear-gradient(160deg, ${BLUED} 0%, ${BLUE} 55%, #2980b9 100%)`,
      padding: '20px 16px',
      fontFamily: "'Inter', system-ui, -apple-system, sans-serif",
      position: 'relative',
      overflow: 'hidden',
    }}>

      {/* Background decoration */}
      <div style={{ position:'absolute', top:-80,  right:-80,  width:320, height:320, borderRadius:'50%', background:'rgba(255,255,255,.06)', pointerEvents:'none' }}/>
      <div style={{ position:'absolute', bottom:-120, left:-60, width:400, height:400, borderRadius:'50%', background:'rgba(255,255,255,.04)', pointerEvents:'none' }}/>
      <div style={{ position:'absolute', top:'30%', left:'8%', width:120, height:120, borderRadius:'50%', background:'rgba(255,255,255,.04)', pointerEvents:'none' }}/>
      <div style={{ position:'absolute', bottom:'20%', right:'6%', width:80, height:80, borderRadius:'50%', background:'rgba(255,255,255,.06)', pointerEvents:'none' }}/>

      {/* Card */}
      <div style={{
        background: 'white',
        borderRadius: 24,
        width: '100%',
        maxWidth: 420,
        boxShadow: '0 32px 80px rgba(0,0,0,.28)',
        overflow: 'hidden',
        position: 'relative',
      }}>

        {/* Card top stripe */}
        <div style={{ height: 5, background: `linear-gradient(90deg, ${BLUED}, ${BLUE}, #56b4d3)` }}/>

        <div style={{ padding: '40px 36px 36px' }}>

          {/* Logo area */}
          <div style={{ textAlign: 'center', marginBottom: 36 }}>
            <img
              src="/kvh-logo.png"
              alt="KVH"
              style={{ height: 52, marginBottom: 18, objectFit: 'contain' }}
              onError={e => {
                e.target.style.display = 'none'
                e.target.nextSibling.style.display = 'flex'
              }}
            />
            {/* Fallback icon if logo missing */}
            <div style={{ width:56, height:56, borderRadius:16, background:`linear-gradient(135deg,${BLUED},${BLUE})`, display:'none', alignItems:'center', justifyContent:'center', margin:'0 auto 18px', boxShadow:`0 8px 24px ${BLUE}44` }}>
              <Cpu size={28} color="white"/>
            </div>

            <div style={{ fontWeight:800, fontSize:22, color:NAVY, letterSpacing:.2, marginBottom:4 }}>
              {t('login.brand')}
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
                  Your password is correct, but this account needs to link Telegram before signing in.
                </div>
              </div>

              <ol style={{ margin:'0 0 24px', paddingLeft:20, fontSize:13.5, color:NAVY, lineHeight:1.9 }}>
                <li>
                  Open Telegram and message{' '}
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
                <ArrowLeft size={14} /> Back to username &amp; password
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

              <button
                type="button"
                onClick={onCancelOtp}
                style={{ width:'100%', padding:'10px', background:'none', border:'none', cursor:'pointer', color:GRAY, fontSize:13, fontWeight:600, display:'flex', alignItems:'center', justifyContent:'center', gap:6 }}>
                <ArrowLeft size={14} /> Back to username &amp; password
              </button>
            </form>
          ) : (
          <form onSubmit={submit}>

            {/* Username field */}
            <div style={{ marginBottom:16 }}>
              <label style={{ display:'block', fontSize:12, fontWeight:700, color:GRAY, marginBottom:7, letterSpacing:.3, textTransform:'uppercase' }}>
                {t('login.username')}
              </label>
              <div style={{
                display:'flex', alignItems:'center',
                border:`1.5px solid ${focusU ? BLUE : BORDER}`,
                borderRadius:12, background: focusU ? BLUEL : '#FAFBFC',
                transition:'all .2s', overflow:'hidden',
              }}>
                <div style={{ padding:'0 14px', color: focusU ? BLUE : FAINT, flexShrink:0, display:'flex' }}>
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>
                  </svg>
                </div>
                <input
                  type="text"
                  value={username}
                  onChange={e => setUsername(e.target.value)}
                  onFocus={() => setFocusU(true)}
                  onBlur={()  => setFocusU(false)}
                  placeholder={t('login.usernamePlaceholder')}
                  autoComplete="username"
                  autoFocus
                  style={{ flex:1, padding:'13px 14px 13px 0', border:'none', outline:'none', fontSize:16, color:NAVY, background:'transparent' }}
                />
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
        </div>

        {/* Card bottom footer */}
        <div style={{
          padding:'14px 36px',
          background:'#F8FAFC',
          borderTop:'1px solid #F1F5F9',
          textAlign:'center',
          color:FAINT, fontSize:11,
        }}>
          {t('login.footer')}
        </div>
      </div>

      <style>{`
        @keyframes kvh-spin { to { transform:rotate(360deg) } }
        * { box-sizing: border-box; }
      `}</style>
    </div>
  )
}
