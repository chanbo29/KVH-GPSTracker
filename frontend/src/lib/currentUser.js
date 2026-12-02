/* ──────────────────────────────────────────────────────────────────
   Tracks the logged-in user as a module-level value (same pattern as
   the mutable i18n dictionary in constants/i18n.js), so the API client
   can see who's logged in without every page having to thread a `user`
   prop down to every call site.

   Only used for the Vehicle Group restriction below -- this mirrors
   the app's existing permission system (page access is also enforced
   purely in the browser, not by the Django API), so it's a UI-level
   restriction for staff convenience, not a hard security boundary.

   A user can be assigned MORE THAN ONE vehicle group -- the backend
   stores that as a single comma-separated string (Client.vehicle_group),
   so this module is where it gets parsed into a real array.
   ────────────────────────────────────────────────────────────────── */

let currentUser = null

export function setCurrentUser(user) {
  currentUser = user || null
}

export function getCurrentUser() {
  return currentUser
}

/** The groups a non-admin user is restricted to, or [] if unrestricted. */
export function restrictedGroups() {
  if (!currentUser || currentUser.role === 'admin') return []
  const raw = currentUser.vehicle_group || ''
  return raw.split(',').map(s => s.trim()).filter(Boolean)
}

/** Filters a list of vehicles down to the current user's assigned groups (no-op if unrestricted). */
export function filterVehiclesByGroup(vehicles) {
  const groups = restrictedGroups()
  if (!groups.length || !Array.isArray(vehicles)) return vehicles
  return vehicles.filter(v => groups.includes(v.group))
}
