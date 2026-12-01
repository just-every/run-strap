(() => {
  // Keep requests with the open page, using only the form's command fields.
  const pending = new Map()
  let sending = false
  let retry

  function conflictMessage(status, error) {
    if (status === 401) return 'Your session ended. Sign in again and review the roster.'
    if (error === 'mfa_required' || error === 'mfa_enrollment_required') return 'Verify your account and review the roster.'
    if (status === 403) return 'Your account no longer has access to this check-in.'
    if (error === 'confirmed_booking_required' || status === 404) return 'The booking is no longer confirmed.'
    if (error === 'checkin_booking_moved') return 'The booking moved to another class.'
    if (error === 'checkin_booking_changed') return 'The booking changed. Review the current roster.'
    if (error === 'already_checked_in') return 'This member is already checked in.'
    if (error === 'attendance_needs_correction') return 'Attendance has already been recorded. Review the current roster.'
    if (error === 'waiver_signature_required') return 'The current waiver needs to be signed.'
    if (error === 'membership_frozen') return 'The membership is frozen.'
    return 'The check-in could not be saved. Review the current roster.'
  }

  async function reconcile() {
    if (sending || !pending.size || !navigator.onLine) return
    clearTimeout(retry)
    sending = true
    try {
      for (const [form, input] of pending) {
        if (!navigator.onLine) break
        const response = await fetch('/api/strap/command', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: 'attendance.checkin', input }),
          redirect: 'manual',
          signal: AbortSignal.timeout(15_000),
        })
        if (response.status >= 500 || response.status === 429) break
        const result = await response.json().catch(() => null)
        const error = result?.error
        if (error === 'conflict_refresh_and_retry') break

        const row = form.closest('[data-checkin-row]')
        const message = row.querySelector('[data-checkin-message]')
        if (response.ok) {
          if (result?.id !== input.id || result.attendance !== 'attended' || !result.checkedInAt) break
          message.textContent = 'Checked in'
          const count = row.closest('.roster')?.querySelector('[data-checked-in-count]')
          if (count) count.textContent = String(Number(count.textContent) + 1)
        } else {
          const status = response.type === 'opaqueredirect' ? 401 : response.status
          message.textContent = `Conflict · ${conflictMessage(status, error)}`
        }
        form.parentElement.remove()
        pending.delete(form)
      }
    } catch {
      // The connection may have dropped after the commit. Retry the same request.
    } finally {
      sending = false
      if (pending.size && navigator.onLine) retry = setTimeout(reconcile, 5000)
    }
  }

  for (const control of document.querySelectorAll('[data-queued-checkin]')) {
    const form = control.querySelector('form')
    const row = control.closest('[data-checkin-row]')
    form.addEventListener('submit', event => {
      event.preventDefault()
      if (pending.has(form)) return
      pending.set(form, Object.fromEntries(new FormData(form)))
      for (const field of form.querySelectorAll('button, select')) field.disabled = true
      const alternative = row.querySelector('[data-checkin-alternative] button')
      if (alternative) alternative.disabled = true
      row.querySelector('[data-checkin-current]').hidden = true
      row.querySelector('[data-checkin-message]').textContent = 'Pending · Waiting for server confirmation'
      void reconcile()
    })
  }
  window.addEventListener('online', reconcile)
  window.addEventListener('pageshow', reconcile)
})()
