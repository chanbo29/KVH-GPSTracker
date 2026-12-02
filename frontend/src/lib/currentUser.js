/* ──────────────────────────────────────────────────────────────────
   Tracks the logged-in user as a module-level value (same pattern as
   the mutable i18n dictionary in constants/i18n.js), so the API client
   can see who's logged in without every page having to thread a `user`
   prop down to every call site.

   Only used for the Vehicle Group restriction below -- this mirrors
   the app's existing permission system (page access is also enforced
   purely in the browser, not by the Django API), so it's a UI-level
   restriction for staff convenience, not a hard security boundary.
   ────────────────────────────────────────────────────────────────── */

let currentUser = null

export function setCurrentUser(user) {
  currentUser = user || null
}

export function getCurrentUser() {
  return currentUser
}

/** The group a non-admin user is restricted to, or '' if unrestricted. */
export function restrictedGroup() {
  if (!currentUser || currentUser.role === 'admin') return ''
  return currentUser.vehicle_group || ''
}

/** Filters a list of vehicles down to the current user's assigned group (no-op if unrestricted). */
export function filterVehiclesByGroup(vehicles) {
  const g = restrictedGroup()
  if (!g || !Array.isArray(vehicles)) return vehicles
  return vehicles.filter(v => v.group === g)
}
