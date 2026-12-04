// ============================================================
// Cabinet Designer — newsletter form (home page and news.html)
// ============================================================
// The form posts to the backend through a hidden iframe, so the page never
// sees the reply: what it can say is that a confirmation email is on its
// way (double opt-in — nothing is sent until the address is confirmed).
document.addEventListener('DOMContentLoaded', () => {
  const form = document.getElementById('newsletterForm');
  if (!form) return;
  const iframe = document.getElementById('newsletter_hidden_iframe');
  const button = document.getElementById('newsletterSubmitBtn');
  const input = form.querySelector('input[type="email"]');
  const label = button.textContent;
  let submitted = false;

  form.addEventListener('submit', (e) => {
    const value = input.value.trim();
    if (!value || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) {
      input.style.borderColor = '#e74c3c';
      e.preventDefault();
      return;
    }
    input.style.borderColor = '';
    submitted = true;
    button.disabled = true;
    button.textContent = 'Sending…';
  });

  if (iframe) {
    iframe.addEventListener('load', () => {
      if (!submitted) return; // ignore the initial about:blank load
      submitted = false;
      input.value = '';
      button.disabled = false;
      button.textContent = label;
      const box = form.parentNode.querySelector('.newsletter-content') || form.parentNode;
      let note = box.querySelector('.newsletter-note');
      if (!note) {
        note = document.createElement('p');
        note.className = 'newsletter-note';
        box.appendChild(note);
      }
      note.textContent = 'Almost done: check your inbox and click the link to confirm.';
    });
  }
});
