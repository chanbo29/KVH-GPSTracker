import { useState } from 'react'
import { CreditCard, Smartphone, Send, Copy, Check, ArrowRight, Cpu, Satellite, Wifi, Clock, Hash, Info } from 'lucide-react'
import { C } from '../constants/colors.js'
import Card from '../components/ui/Card.jsx'
import Btn from '../components/ui/Btn.jsx'
import PageHeader from '../components/ui/PageHeader.jsx'
import { useToast } from '../components/ui/UIProvider.jsx'
import { t } from '../constants/i18n.js'

// Same server defaults used in the GPS Devices page's own SMS-config panel —
// kept here as the reference values for a brand-new device, before it's
// been assigned a device record of its own to remember custom ones.
const DEFAULT_APN      = 'smart'
const DEFAULT_IP       = '208.122.29.50'
const DEFAULT_PORT     = '443'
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

/* One numbered step: icon badge + title + body. A continuous rail runs
   down through the circles (rather than four isolated badges) so the
   page reads as one connected procedure, not a list of loose tips. */
const Step = ({ n, icon: Icon, title, last, children }) => (
  <div style={{ display: 'flex', gap: 14 }}>
    <div style={{ flexShrink: 0, display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
      <div style={{ width: 32, height: 32, borderRadius: '50%', background: C.accentL, border: `1.5px solid ${C.accentB}`, display: 'flex', alignItems: 'center', justifyContent: 'center', color: C.accent, fontWeight: 700, fontSize: 13, flexShrink: 0 }}>
        {n}
      </div>
      {!last && <div style={{ width: 2, flex: 1, background: C.border, marginTop: 4, marginBottom: 4, minHeight: 24 }} />}
    </div>
    <div style={{ flex: 1, minWidth: 0, paddingTop: 3, paddingBottom: 26 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 }}>
        <Icon size={15} color={C.muted} />
        <div style={{ color: C.navy, fontSize: 14, fontWeight: 700 }}>{title}</div>
      </div>
      <div style={{ color: C.muted, fontSize: 13, lineHeight: 1.6 }}>{children}</div>
    </div>
  </div>
)

export default function ConfigInfo({ navigate }) {
  const toast = useToast()
  const [copied, setCopied] = useState('')

  const copy = async (key, text) => {
    try { await navigator.clipboard.writeText(text) } catch {}
    setCopied(key)
    toast('Copied', 'success')
    setTimeout(() => setCopied(c => (c === key ? '' : c)), 1500)
  }

  const copyAll = async () => {
    const text = commands().map(([, , cmd]) => cmd).join('\n')
    try { await navigator.clipboard.writeText(text) } catch {}
    toast('All 4 commands copied', 'success')
  }

  return (
    <div style={{ padding: 24, maxWidth: 680 }}>
      <PageHeader title={t('configInfo.title')} subtitle={t('configInfo.subtitle')} />

      <Card style={{ padding: 22, marginBottom: 16 }}>
        <Step n={1} icon={CreditCard} title={t('configInfo.step1.title')}>
          {t('configInfo.step1.body')}
        </Step>

        <Step n={2} icon={Smartphone} title={t('configInfo.step2.title')}>
          {t('configInfo.step2.body')}
        </Step>

        <Step n={3} icon={Send} title={t('configInfo.step3.title')}>
          {t('configInfo.step3.body')}

          <div style={{ marginTop: 10, background: C.accentL, border: `1px solid ${C.accentB}`, borderRadius: 10, padding: '8px 12px', display: 'flex', alignItems: 'center', gap: 8 }}>
            <Info size={13} color={C.accent} style={{ flexShrink: 0 }} />
            <span style={{ fontSize: 12, color: C.accent }}>{t('configInfo.smartNote')}</span>
          </div>

          <div style={{ marginTop: 10, background: C.bg, borderRadius: 10, border: `1px solid ${C.border}`, padding: 10 }}>
            {commands().map(([key, Icon, cmd, note]) => (
              <button key={key} onClick={() => copy(key, cmd)} title="Click to copy"
                style={{ width: '100%', display: 'flex', alignItems: 'center', gap: 10, background: 'white', border: `1px solid ${C.border}`, borderRadius: 8, padding: '9px 12px', marginBottom: 6, cursor: 'pointer', textAlign: 'left' }}>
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
            ))}
            <button onClick={copyAll}
              style={{ width: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 7, background: 'none', border: 'none', borderTop: `1px solid ${C.border}`, padding: '9px 0 2px', marginTop: 2, cursor: 'pointer', color: C.accent, fontSize: 12, fontWeight: 600 }}>
              <Copy size={12} /> {t('configInfo.copyAll')}
            </button>
          </div>
        </Step>

        <Step n={4} icon={Satellite} title={t('configInfo.step4.title')}>
          {t('configInfo.step4.bodyPre')}
          <b style={{ color: C.muted }}> {t('configInfo.step4.offline')}</b> {t('configInfo.step4.to')}
          <b style={{ color: C.muted }}> {t('configInfo.step4.online')}</b>.
        </Step>

        <Step n={5} icon={Cpu} title={t('configInfo.step5.title')} last>
          {t('configInfo.step5.bodyPre')} <b>{t('configInfo.step5.gpsDevices')}</b> {t('configInfo.step5.bodyMid')}
        </Step>
      </Card>

      {navigate && (
        <Btn variant="primary" onClick={() => navigate('devices')} style={{ padding: '10px 18px' }}>
          {t('configInfo.goToDevices')} <ArrowRight size={14} />
        </Btn>
      )}
    </div>
  )
}
