/** Shared in-process signal tracking whether the `./themes` subpath plugin is active. */
let activeThemesRegistrations = 0

export function registerThemesActivation(): () => void {
  activeThemesRegistrations += 1
  return () => {
    activeThemesRegistrations = Math.max(0, activeThemesRegistrations - 1)
  }
}

export function isThemesPluginEnabled(): boolean {
  return activeThemesRegistrations > 0
}
