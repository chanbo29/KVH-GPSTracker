import { Mail, Phone, Send, Info, Cpu } from 'lucide-react'
import { C } from '../constants/colors.js'
import Card from '../components/ui/Card.jsx'
import PageHeader from '../components/ui/PageHeader.jsx'

/* One contact channel: icon chip + label/value, click-through to the
   right protocol (mailto / tel / t.me) so it's directly actionable,
   not just text to copy. */
const ContactRow = ({ icon: Icon, label, value, href, tint }) => (
  <a href={href} target={href?.startsWith('http') ? '_blank' : undefined} rel="noreferrer"
    style={{
      display: 'flex', alignItems: 'center', gap: 12, padding: '13px 2px',
      borderBottom: `1px solid ${C.border}`, textDecoration: 'none', color: 'inherit',
    }}>
    <div style={{ width: 36, height: 36, borderRadius: 10, flexShrink: 0, background: tint.bg, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
      <Icon size={17} color={tint.fg} />
    </div>
    <div style={{ minWidth: 0 }}>
      <div style={{ color: C.faint, fontSize: 11.5 }}>{label}</div>
      <div style={{ color: C.navy, fontSize: 13.5, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{value}</div>
    </div>
  </a>
)

export default function About() {
  return (
    <div style={{ padding: 24, maxWidth: 640 }}>
      <PageHeader title="About" subtitle="System information and support contact" />

      <Card style={{ padding: 20, marginBottom: 16 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 14 }}>
          <div style={{ width: 40, height: 40, borderRadius: 11, background: C.accentL, display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
            <Cpu size={19} color={C.accent} />
          </div>
          <div>
            <div style={{ color: C.navy, fontSize: 15, fontWeight: 700 }}>KVH GPS Fleet Management System</div>
            <div style={{ color: C.faint, fontSize: 12 }}>Kong Veng Heng</div>
          </div>
        </div>
        <div style={{ color: C.muted, fontSize: 13, lineHeight: 1.6 }}>
          Live vehicle tracking, GPS device management, driver and fleet records,
          fuel and maintenance logs — all in one place for the Kong Veng Heng fleet.
        </div>
      </Card>

      <Card style={{ padding: 20 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 6 }}>
          <Info size={16} color={C.muted} />
          <div style={{ color: C.navy, fontSize: 14, fontWeight: 700 }}>Having a problem?</div>
        </div>
        <div style={{ color: C.faint, fontSize: 12.5, marginBottom: 6 }}>
          Reach out any of these ways and I'll help sort it out.
        </div>

        <ContactRow icon={Mail} label="Email" value="chanbochheng4@gmail.com"
          href="mailto:chanbochheng4@gmail.com" tint={{ bg: C.accentL, fg: C.accent }} />
        <ContactRow icon={Phone} label="Phone" value="066 901 490"
          href="tel:066901490" tint={{ bg: C.greenL, fg: C.green }} />
        <a href="https://t.me/bo010406" target="_blank" rel="noreferrer"
          style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '13px 2px', textDecoration: 'none', color: 'inherit' }}>
          <div style={{ width: 36, height: 36, borderRadius: 10, flexShrink: 0, background: C.blueL, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <Send size={16} color={C.blue} />
          </div>
          <div style={{ minWidth: 0 }}>
            <div style={{ color: C.faint, fontSize: 11.5 }}>Telegram</div>
            <div style={{ color: C.navy, fontSize: 13.5, fontWeight: 600 }}>@bo010406</div>
          </div>
        </a>

        <div style={{ color: C.faint, fontSize: 11.5, marginTop: 14, textAlign: 'center' }}>
          Built and maintained by Chheng Chanbo
        </div>
      </Card>
    </div>
  )
}
