// The dashboard works without this. It applies filters as soon as one changes.
document.documentElement.classList.add('js');
for (const select of document.querySelectorAll('.filters select')) {
  select.addEventListener('change', () => select.form.requestSubmit());
}
