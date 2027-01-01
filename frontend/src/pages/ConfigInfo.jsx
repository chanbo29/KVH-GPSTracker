import { useState } from 'react'
import { CreditCard, Smartphone, Send, Copy, Check, ArrowRight, Cpu, Satellite, Wifi, Clock, Hash, Info, Server, ShieldCheck } from 'lucide-react'
import { C } from '../constants/colors.js'
import Card from '../components/ui/Card.jsx'
import Btn from '../components/ui/Btn.jsx'
import PageHeader from '../components/ui/PageHeader.jsx'
import { useToast } from '../components/ui/UIProvider.jsx'
import { t } from '../constants/i18n.js'

// Same server defaults used in the GPS Devices page's own SMS-config panel —
// kept here as the reference values for a brand-new device, before it's
// been assigned a device record of its own to remember custom ones.
// NOTE: keep this in sync with SMS_DEFAULT in pages/GPSDevices.jsx — both
// point new trackers at wherever the live tcp_server.py currently runs.
const DEFAULT_APN      = 'smart'
const DEFAULT_IP       = '167.99.67.243'
const DEFAULT_PORT     = '5023'
const DEFAULT_INTERVAL = '10'

// Each command gets its own icon + accent so the block reads as four
// distinct settings being pushed to the device, not four identical rows —
// the icon tells you what the line does before you've read the monospace.
function commands() {
  return [
    ['apn',      CreditCard, `APN,${DEFAULT_APN}#`,                       t('configInfo.cmd.apn')],
    ['server',   Wifi,       `SERVER,0,${DEFAULT_IP},${DEFAULT_PORT},0#`, t('configInfo.cmd.server')],
    ['interval', Clock,      `TIMER,${DEFAULT_INTERVAL}#`,                t('configInfo.cmd.interval')],
    ['imei',     Hash,       'IMEI#',                                     t('configInfo.cmd.imei')],
  ]
}

/* One numbered step: icon badge + title + body. A continuous rail runs down
   through the circles within each phase group, so each group still reads as
   one connected sequence rather than a flat list of loose tips. */
const Step = ({ n, icon: Icon, title, last, children }) => (
  <div style={{ display: 'flex', gap: 14 }}>
    <div style={{ flexShrink: 0, display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
      <div style={{ width: 30, height: 30, borderRadius: '50%', background: C.accentL, border: `1.5px solid ${C.accentB}`, display: 'flex', alignItems: 'center', justifyContent: 'center', color: C.accent, fontWeight: 700, fontSize: 12.5, flexShrink: 0 }}>
        {n}
      </div>
      {!last && <div style={{ width: 2, flex: 1, background: C.border, marginTop: 4, marginBottom: 4, minHeight: 16 }} />}
    </div>
    <div style={{ flex: 1, minWidth: 0, paddingTop: 2, paddingBottom: last ? 0 : 20 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 5 }}>
        <Icon size={14} color={C.muted} />
        <div style={{ color: C.navy, fontSize: 13.5, fontWeight: 700 }}>{title}</div>
      </div>
      <div style={{ color: C.muted, fontSize: 12.5, lineHeight: 1.6 }}>{children}</div>
    </div>
  </div>
)

/* A labeled phase group -- breaks the five steps into three short,
   scannable chapters (prep / send / verify) instead of one long card
   where the one step that actually matters (sending the commands) carries
   no more visual weight than "power the tracker on". */
const Phase = ({ eyebrow, title, children }) => (
  <Card style={{ padding: 20, marginBottom: 14 }}>
    <div style={{ marginBottom: 16 }}>
      <div style={{ color: C.accent, fontSize: 10.5, fontWeight: 700, letterSpacing: 0.4, marginBottom: 3 }}>{eyebrow}</div>
      <div style={{ color: C.navy, fontSize: 15, fontWeight: 800 }}>{title}</div>
    </div>
    {children}
  </Card>
)

export default function ConfigInfo({ navigate }) {
  const toast = useToast()
  const [copied, setCopied] = useState('')

  // navigator.clipboard is only available in a secure context (HTTPS or
  // localhost) -- on the VPS's current plain-HTTP origin it's missing/blocked
  // entirely, so the old code's bare try/catch silently did nothing while
  // still claiming success. Fall back to a hidden textarea + execCommand
  // (same fix already used in the GPS Devices quick-add SMS panel).
  const copyText = async text => {
    try {
      await navigator.clipboard.writeText(text)
      return true
    } catch {
      try {
        const ta = document.createElement('textarea')
        ta.value = text
        ta.style.position = 'fixed'
        ta.style.opacity = '0'
        document.body.appendChild(ta)
        ta.select()
        document.execCommand('copy')
        document.body.removeChild(ta)
        return true
      } catch {
        return false
      }
    }
  }

  const copy = async (key, text) => {
    const ok = await copyText(text)
    if (!ok) { toast('Could not copy — select and copy manually', 'error'); return }
    setCopied(key)
    toast('Copied', 'success')
    setTimeout(() => setCopied(c => (c === key ? '' : c)), 1500)
  }

  const copyAll = async () => {
    const text = commands().map(([, , cmd]) => cmd).join('\n')
    const ok = await copyText(text)
    toast(ok ? 'All 4 commands copied' : 'Could not copy — select and copy manually', ok ? 'success' : 'error')
  }

  return (
    <div style={{ padding: 24, maxWidth: 680 }}>
      <PageHeader title={t('configInfo.title')} subtitle={t('configInfo.subtitle')} />

      {/* ── Live endpoint banner — the one fact on this page that changes ── */}
      {/* ── whenever the server migrates, so it gets called out up front  ── */}
      {/* ── instead of being buried inside a monospace command.           ── */}
      <div style={{
        display: 'flex', alignItems: 'center', gap: 12,
        background: C.navy, borderRadius: 12, padding: '14px 18px', marginBottom: 16,
      }}>
        <div style={{ width: 34, height: 34, borderRadius: 9, background: 'rgba(255,255,255,.12)', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
          <Server size={16} color="white" />
        </div>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ color: 'rgba(255,255,255,.6)', fontSize: 10.5, fontWeight: 700, letterSpacing: 0.4, marginBottom: 2 }}>
            {t('configInfo.reportingTo')}
          </div>
          <div style={{ color: 'white', fontSize: 15, fontWeight: 700, fontFamily: 'monospace', letterSpacing: 0.2 }}>
            {DEFAULT_IP}:{DEFAULT_PORT}
          </div>
        </div>
        <ShieldCheck size={18} color="#4ADE80" style={{ flexShrink: 0 }} />
      </div>

      <Phase eyebrow={t('configInfo.phase.prep')} title={t('configInfo.phase.prepTitle')}>
        <Step n={1} icon={CreditCard} title={t('configInfo.step1.title')}>
          {t('configInfo.step1.body')}
        </Step>
        <Step n={2} icon={Smartphone} title={t('configInfo.step2.title')} last>
          {t('configInfo.step2.body')}
        </Step>
      </Phase>

      <Phase eyebrow={t('configInfo.phase.send')} title={t('configInfo.phase.sendTitle')}>
        <Step n={3} icon={Send} title={t('configInfo.step3.title')} last>
          {t('configInfo.step3.body')}

          <div style={{ marginTop: 10, background: C.accentL, border: `1px solid ${C.accentB}`, borderRadius: 10, padding: '8px 12px', display: 'flex', alignItems: 'center', gap: 8 }}>
            <Info size={13} color={C.accent} style={{ flexShrink: 0 }} />
            <span style={{ fontSize: 12, color: C.accent }}>{t('configInfo.smartNote')}</span>
          </div>

          <div style={{ marginTop: 10, background: C.bg, borderRadius: 10, border: `1px solid ${C.border}`, padding: 10 }}>
            {commands().map(([key, Icon, cmd, note]) => {
              const isServer = key === 'server'
              return (
                <button key={key} onClick={() => copy(key, cmd)} title="Click to copy"
                  style={{
                    width: '100%', display: 'flex', alignItems: 'center', gap: 10, background: 'white',
                    border: `1px solid ${isServer ? C.accentB : C.border}`,
                    boxShadow: isServer ? `0 0 0 3px ${C.accentL}` : 'none',
                    borderRadius: 8, padding: '9px 12px', marginBottom: 6, cursor: 'pointer', textAlign: 'left',
                  }}>
                  <div style={{ width: 26, height: 26, borderRadius: 7, background: C.accentL, display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                    <Icon size={13} color={C.accent} />
                  </div>
                  <span style={{ flex: 1, minWidth: 0 }}>
                    <span style={{ display: 'block', fontFamily: 'monospace', fontSize: 12.5, color: C.navy, fontWeight: 600 }}>{cmd}</span>
                    <span style={{ display: 'block', color: C.faint, fontSize: 11, marginTop: 2 }}>{note}</span>
                  </span>
                  {copied === key
                    ? <Check size={14} color={C.green} style={{ flexShrink: 0 }} />
                    : <Copy size={14} color={C.faint} style={{ flexShrink: 0 }} />}
                </button>
              )
            })}
            <button onClick={copyAll}
              style={{ width: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 7, background: 'none', border: 'none', borderTop: `1px solid ${C.border}`, padding: '9px 0 2px', marginTop: 2, cursor: 'pointer', color: C.accent, fontSize: 12, fontWeight: 600 }}>
              <Copy size={12} /> {t('configInfo.copyAll')}
            </button>
          </div>
        </Step>
      </Phase>

      <Phase eyebrow={t('configInfo.phase.verify')} title={t('configInfo.phase.verifyTitle')}>
        <Step n={4} icon={Satellite} title={t('configInfo.step4.title')}>
          {t('configInfo.step4.bodyPre')}
          <b style={{ color: C.muted }}> {t('configInfo.step4.offline')}</b> {t('configInfo.step4.to')}
          <b style={{ color: C.muted }}> {t('configInfo.step4.online')}</b>.
        </Step>

        <Step n={5} icon={Cpu} title={t('configInfo.step5.title')} last>
          {t('configInfo.step5.bodyPre')} <b>{t('configInfo.step5.gpsDevices')}</b> {t('configInfo.step5.bodyMid')}
        </Step>

        {navigate && (
          <div style={{ marginTop: 16, paddingTop: 16, borderTop: `1px solid ${C.border}` }}>
            <Btn variant="primary" onClick={() => navigate('devices')} style={{ padding: '10px 18px' }}>
              {t('configInfo.goToDevices')} <ArrowRight size={14} />
            </Btn>
          </div>
        )}
      </Phase>
    </div>
  )
}
