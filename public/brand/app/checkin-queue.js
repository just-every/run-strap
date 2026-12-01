(() => {
  // Keep requests with the open page. They contain only the form's command fields.
  const pending = new Map()
  let sending = false
  let retry

  function conflictMessage(status, error) {
    if (status === 401) return 'Your session ended. Sign in again and review the roster.'
    if (status === 403) return 'Your account no longer has access to this check-in.'
    if (error === 'confirmed_booking_required' || status === 404) return 'The booking is no longer confirmed.'
    if (error === 'checkin_booking_moved') return 'The booking moved to another class.'
    if (error === 'already_checked_in') return 'This member is already checked in.'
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
          signal: AbortSignal.timeout(15_000),
        })
        if (response.status >= 500 || response.status === 429) break
        const result = await response.json()
        const { error } = result
        if (error === 'conflict_refresh_and_retry') break

        const message = form.parentElement.querySelector('[data-checkin-message]')
        if (response.ok) {
          if (result?.id !== input.id || !result.checkedInAt) break
          const row = form.closest('[data-checkin-row]')
          row.querySelector('[data-checkin-current]').replaceChildren(message)
          message.textContent = 'Checked in'
          const count = row.closest('.roster')?.querySelector('[data-checked-in-count]')
          if (count) count.textContent = String(Number(count.textContent) + 1)
        } else {
          message.textContent = `Conflict · ${conflictMessage(response.status, error)}`
        }
        form.remove()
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
    form.addEventListener('submit', event => {
      event.preventDefault()
      if (pending.has(form)) return
      pending.set(form, { ...Object.fromEntries(new FormData(form)), queuedBy: control.dataset.actor, expectedClassId: control.dataset.class })
      form.querySelector('button').disabled = true
      const alternative = control.closest('[data-checkin-row]').querySelector('[data-checkin-alternative] button')
      if (alternative) alternative.disabled = true
      control.querySelector('[data-checkin-message]').textContent = 'Pending · Waiting for server confirmation'
      void reconcile()
    })
  }
  window.addEventListener('online', reconcile)
  window.addEventListener('pageshow', reconcile)
})()
