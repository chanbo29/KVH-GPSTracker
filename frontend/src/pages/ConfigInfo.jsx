import { useState } from 'react'
import { CreditCard, Smartphone, Send, Copy, Check, ArrowRight, Cpu, Satellite } from 'lucide-react'
import { C } from '../constants/colors.js'
import Card from '../components/ui/Card.jsx'
import Btn from '../components/ui/Btn.jsx'
import PageHeader from '../components/ui/PageHeader.jsx'
import { useToast } from '../components/ui/UIProvider.jsx'

// Same server defaults used in the GPS Devices page's own SMS-config panel —
// kept here as the reference values for a brand-new device, before it's
// been assigned a device record of its own to remember custom ones.
const DEFAULT_APN      = 'metfone'
const DEFAULT_IP       = '208.122.29.50'
const DEFAULT_PORT     = '443'
const DEFAULT_INTERVAL = '10'

const COMMANDS = [
  ['apn',      `APN,${DEFAULT_APN}#`,                                   'Sets the SIM’s mobile data access point'],
  ['server',   `SERVER,0,${DEFAULT_IP},${DEFAULT_PORT},0#`,             'Points the tracker at this server'],
  ['interval', `TIMER,${DEFAULT_INTERVAL}#`,                            'How often it reports its position, in seconds'],
  ['imei',     'IMEI#',                                                 'Device replies by SMS with its own IMEI'],
]

/* One numbered step: icon badge + title + body, laid out as a left-aligned
   rail rather than boxed cards, since the steps are a strict sequence. */
const Step = ({ n, icon: Icon, title, children }) => (
  <div style={{ display: 'flex', gap: 14, marginBottom: 22 }}>
    <div style={{ flexShrink: 0, display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
      <div style={{ width: 32, height: 32, borderRadius: '50%', background: C.accentL, border: `1.5px solid ${C.accentB}`, display: 'flex', alignItems: 'center', justifyContent: 'center', color: C.accent, fontWeight: 700, fontSize: 13 }}>
        {n}
      </div>
    </div>
    <div style={{ flex: 1, minWidth: 0, paddingTop: 3 }}>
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

  return (
    <div style={{ padding: 24, maxWidth: 680 }}>
      <PageHeader title="GPS Device Configuration" subtitle="How to set up a SIM card and IMEI on a new tracker" />

      <Card style={{ padding: 22, marginBottom: 16 }}>
        <Step n={1} icon={CreditCard} title="Get the SIM ready">
          Use a SIM with both data and SMS enabled, and make sure its PIN lock is turned off —
          a locked SIM will keep the tracker from booting past the login stage.
        </Step>

        <Step n={2} icon={Smartphone} title="Find the IMEI">
          It's the 15-digit number printed on the tracker itself or its box. If it's rubbed off,
          put the SIM in, power the tracker on, and text it the command below from any phone —
          it replies by SMS with its own IMEI.
        </Step>

        <Step n={3} icon={Send} title="Send the config commands by SMS">
          Text each of these, one at a time, to the SIM's own phone number (not from the tracker —
          from your own phone, to the tracker's SIM). Tap one to copy it.
          <div style={{ marginTop: 10, background: C.bg, borderRadius: 10, border: `1px solid ${C.border}`, padding: 10 }}>
            {COMMANDS.map(([key, cmd, note]) => (
              <button key={key} onClick={() => copy(key, cmd)} title="Click to copy"
                style={{ width: '100%', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, background: 'white', border: `1px solid ${C.border}`, borderRadius: 8, padding: '9px 12px', marginBottom: 6, cursor: 'pointer', textAlign: 'left' }}>
                <span>
                  <span style={{ fontFamily: 'monospace', fontSize: 12.5, color: C.navy, fontWeight: 600 }}>{cmd}</span>
                  <span style={{ display: 'block', color: C.faint, fontSize: 11, marginTop: 2 }}>{note}</span>
                </span>
                {copied === key
                  ? <Check size={14} color={C.green} style={{ flexShrink: 0 }} />
                  : <Copy size={14} color={C.faint} style={{ flexShrink: 0 }} />}
              </button>
            ))}
          </div>
        </Step>

        <Step n={4} icon={Satellite} title="Confirm it's connecting">
          After the last SMS, the tracker reconnects to the server on its own — no restart needed.
          Give it a minute or two, then check its status (see step 5); it should flip from
          <b style={{ color: C.muted }}> offline</b> to <b style={{ color: C.muted }}> online</b>.
        </Step>

        <Step n={5} icon={Cpu} title="Register it in the app">
          Go to <b>GPS Devices</b> and fill in the "New device" row with the IMEI, SIM number,
          and protocol (GT06 for most trackers). You can also create its vehicle at the same
          time right there — driver name, vehicle type, number plate, and group.
        </Step>
      </Card>

      {navigate && (
        <Btn variant="primary" onClick={() => navigate('devices')} style={{ padding: '10px 18px' }}>
          Go to GPS Devices <ArrowRight size={14} />
        </Btn>
      )}
    </div>
  )
}
