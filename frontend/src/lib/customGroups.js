/* ──────────────────────────────────────────────────────────────────
   Shared reader/writer for "empty" vehicle groups/folders -- ones a
   user has created ahead of assigning any vehicle to them, from the
   Live Tracking sidebar's "+ Create group" action (or from the
   inline "+ Create new group…" option elsewhere, e.g. Add User).
   Those live in localStorage (kvh_custom_groups) since Vehicle.group
   is just a free-text field with no backing "Group" table of its own.

   Live Tracking is both the writer and a reader of this key. Any other
   page that lists group names to pick from (GPS Devices quick-add,
   Vehicles, Users) should also read it here, and should write back
   through saveCustomGroup when it lets someone type a brand-new group
   name, so a group created on any page shows up everywhere right away
   instead of only appearing once a vehicle has actually been moved
   into it.
   ────────────────────────────────────────────────────────────────── */

const KEY = 'kvh_custom_groups'

export function loadCustomGroups() {
  try {
    const parsed = JSON.parse(localStorage.getItem(KEY) || '[]')
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

/** Adds a group name to the shared custom-group list (no-op if blank or already present). */
export function saveCustomGroup(name) {
  const clean = (name || '').trim()
  if (!clean) return
  const existing = loadCustomGroups()
  if (existing.includes(clean)) return
  try {
    localStorage.setItem(KEY, JSON.stringify([...existing, clean]))
  } catch {}
}
