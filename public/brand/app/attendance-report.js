// A cached history entry keeps the edited form alongside the previous report.
window.addEventListener('pageshow', event => {
  if (event.persisted) document.querySelector('#report-filters form').reset()
})
