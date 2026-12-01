import { body, field, form, hidden, panel } from './shared'

export function personalCalendarPanel(subscription: {id: string} | null, link?: {id: string; url: string}) {
  const target = '/app#personal-calendar'
  const controls = subscription
    ? (link?.id === subscription.id
      ? field('calendarUrl', 'Copy this URL into your calendar’s subscription settings', link.url, 'url', 'readonly autocomplete="off" spellcheck="false"') + '<p>Copy the URL now. Anyone with it can read your calendar.</p>'
      : '<p>Your private calendar link is active. To get a new URL, revoke this link and create another.</p>')
      + form('calendar.revoke', target, hidden('id', subscription.id), 'Revoke calendar link', 'quiet')
    : form('calendar.subscribe', target, '', 'Create calendar link')
  return panel('Personal calendar', body('<p>Subscribe by URL in Google Calendar or another calendar app. Updates are one-way from Strap and appear when your calendar refreshes.</p>' + controls), { id: 'personal-calendar', icon: 'calendar' })
}
