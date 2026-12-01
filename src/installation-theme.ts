import { ink } from './base/theme-frame'
import branding from './branding.json'

const stockTheme = '/rer-theme.css'
const customTheme = '/fonts/installation.css'
const accent = branding.primaryColor
const hasCustomAccent = /^#[0-9a-f]{6}$/i.test(accent) && accent.toUpperCase() !== '#6E1041'

export const installedTheme = hasCustomAccent ? customTheme : stockTheme

export function installationThemeResponse(request: Request): Response | null {
  if (!hasCustomAccent || !['GET', 'HEAD'].includes(request.method) || new URL(request.url).pathname !== customTheme) return null
  const foreground = ink(accent)
  const textAccent = foreground === '#000000' ? `color-mix(in srgb, ${accent} 45%, black)` : accent
  const css = `@import url('${stockTheme}');
:root:root {
  --rer-accent: ${accent};
  --rer-accent-text: ${foreground};
  --rer-focus: ${textAccent};
  --rer-link: ${textAccent};
  --strap-plum: ${textAccent};
  --strap-plum-button: ${textAccent};
  --strap-button-hover: color-mix(in srgb, ${accent} 85%, ${foreground === '#000000' ? 'white' : 'black'});
  --strap-plum-wash: color-mix(in srgb, ${accent} 10%, white);
}`
  return new Response(request.method === 'HEAD' ? null : css, {
    headers: { 'content-type': 'text/css; charset=utf-8', 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff' },
  })
}
