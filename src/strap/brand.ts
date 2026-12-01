import defaults from '../branding.json'
import { profile } from './profile'
import { installedTheme, installationThemeResponse } from '../installation-theme'
import { ink } from '../base/theme-frame'

export const branding = profile.brand ?? defaults
export const themePath = profile.brand ? '/brand/installation.css' : installedTheme

export function installationTheme(request: Request): Response | null {
  if (!profile.brand) return installationThemeResponse(request)
  const color = profile.brand.primaryColor
  if (new URL(request.url).pathname !== themePath || !['GET', 'HEAD'].includes(request.method)) return null
  const css = `@import url('/rer-theme.css');
:root:root {
  --rer-accent: ${color};
  --rer-accent-text: ${ink(color)};
  --rer-focus: ${color};
  --rer-link: ${color};
  --strap-plum: ${color};
  --strap-plum-button: ${color};
  --strap-plum-band: color-mix(in srgb, ${color}, black 30%);
  --strap-plum-glow: color-mix(in srgb, ${color}, white 10%);
  --strap-plum-tint: color-mix(in srgb, ${color}, white 82%);
  --strap-plum-wash: color-mix(in srgb, ${color}, white 93%);
}`
  return new Response(request.method === 'HEAD' ? null : css, {
    headers: { 'content-type': 'text/css; charset=utf-8', 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff' },
  })
}
