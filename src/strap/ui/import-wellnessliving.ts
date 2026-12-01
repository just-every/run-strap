import { body, field, panel } from './shared'

export function wellnessLivingPanel() {
  return panel('WellnessLiving', body(`<p>In WellnessLiving, open <strong>App Drawer → View All → Clients</strong> and choose <strong>Export → CSV</strong> on All Clients. Upload the file with Client ID, name and email columns to review up to 1,000 client rows (1 MB).</p>
    <p>This imports client identities. Memberships and passes, family links, bookings, attendance, payments and waivers require separate migration.</p>
    <form class="form" method="post" enctype="multipart/form-data" action="/app/action?name=import.preview&amp;returnTo=%2Fapp%2Fimport">
      ${field('wellnessLivingFile', 'WellnessLiving All Clients CSV', '', 'file', 'accept=".csv,text/csv" required')}
      <button class="btn" type="submit">Preview WellnessLiving clients</button>
    </form>`), { icon: 'upload' })
}
