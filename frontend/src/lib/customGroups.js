/* ──────────────────────────────────────────────────────────────────
   Shared reader for "empty" vehicle groups/folders -- ones a user has
   created ahead of assigning any vehicle to them, from the Live
   Tracking sidebar's "+ Create group" action. Those live in
   localStorage (kvh_custom_groups) since Vehicle.group is just a
   free-text field with no backing "Group" table of its own.

   Live Tracking is both the writer and a reader of this key. Any other
   page that lists group names to pick from (GPS Devices quick-add,
   Vehicles) should also read it here, so a group created on Live
   Tracking shows up everywhere right away instead of only appearing
   once a vehicle has actually been moved into it.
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
