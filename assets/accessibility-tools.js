(() => {
  if (document.querySelector('.accessibility-tools')) return;

  const defaults = { size: 0, mode: '', underline: false, readable: false };
  const modes = [
    ['grayscale', 'Grayscale'],
    ['high', 'High Contrast'],
    ['negative', 'Negative Contrast'],
    ['light', 'Light Background']
  ];
  const storageKey = 'website-accessibility-tools';
  const textSelector = 'h1,h2,h3,h4,h5,h6,p,a,button,label,legend,input,select,textarea,li,dt,dd,span,strong,small,summary';
  const originalSizes = new Map();
  const body = document.body;
  let preferences = { ...defaults };

  try {
    const saved = JSON.parse(localStorage.getItem(storageKey));
    if (saved) {
      preferences = {
        size: Number.isInteger(saved.size) ? Math.max(-1, Math.min(3, saved.size)) : 0,
        mode: modes.some(([id]) => id === saved.mode) ? saved.mode : '',
        underline: saved.underline === true,
        readable: saved.readable === true
      };
    }
  } catch {
    // The controls still work when browser storage is unavailable.
  }

  const tools = document.createElement('aside');
  tools.className = 'accessibility-tools';
  tools.setAttribute('aria-label', 'Accessibility tools');
  tools.innerHTML = `
    <div id="accessibility-panel" class="accessibility-panel" role="region" aria-labelledby="accessibility-title" hidden>
      <div class="accessibility-heading">
        <h2 id="accessibility-title">Accessibility tools</h2>
        <button type="button" data-close aria-label="Close accessibility tools">×</button>
      </div>
      <div class="accessibility-options">
        <button type="button" data-size="1">A+ Increase Text</button>
        <button type="button" data-size="-1">A− Decrease Text</button>
        ${modes.map(([id, label]) => `<button type="button" data-mode="${id}" aria-pressed="false">${label}</button>`).join('')}
        <button type="button" data-option="underline" aria-pressed="false">Links Underline</button>
        <button type="button" data-option="readable" aria-pressed="false">Readable Font</button>
        <button type="button" data-reset>Reset settings</button>
      </div>
      <p class="accessibility-status" aria-live="polite" aria-atomic="true"></p>
    </div>
    <button type="button" class="accessibility-toggle" aria-label="Accessibility tools" aria-expanded="false" aria-controls="accessibility-panel">
      <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">
        <circle cx="12" cy="4" r="1.5"></circle>
        <path d="M4 8l8 2 8-2m-8 2v5m0 0-4 6m4-6 4 6"></path>
      </svg>
    </button>`;
  body.append(tools);

  const toggle = tools.querySelector('.accessibility-toggle');
  const panel = tools.querySelector('.accessibility-panel');
  const close = tools.querySelector('[data-close]');
  const status = tools.querySelector('.accessibility-status');
  const sizeButtons = [...tools.querySelectorAll('[data-size]')];
  const modeButtons = [...tools.querySelectorAll('[data-mode]')];
  const optionButtons = [...tools.querySelectorAll('[data-option]')];

  function showPanel(open) {
    panel.hidden = !open;
    toggle.setAttribute('aria-expanded', String(open));
    (open ? close : toggle).focus();
  }

  function resizeText() {
    for (const [element, { value, priority }] of originalSizes) {
      element.style.setProperty('font-size', value, priority);
    }
    originalSizes.clear();
    if (!preferences.size) return;

    // Measure before setting any sizes so nested text scales only once.
    const targets = [...body.querySelectorAll(textSelector)]
      .filter(element => element instanceof HTMLElement && !tools.contains(element));
    const sizes = targets.map(element => Number.parseFloat(getComputedStyle(element).fontSize));
    targets.forEach((element, index) => {
      originalSizes.set(element, {
        value: element.style.getPropertyValue('font-size'),
        priority: element.style.getPropertyPriority('font-size')
      });
      element.style.setProperty('font-size', `${sizes[index] * (1 + preferences.size * 0.15)}px`, 'important');
    });
  }

  let resizeFrame = 0;
  function scheduleResize() {
    if (!preferences.size || resizeFrame) return;
    resizeFrame = requestAnimationFrame(() => {
      resizeFrame = 0;
      resizeText();
    });
  }

  const observer = new MutationObserver(records => {
    if (records.some(record => !tools.contains(record.target))) scheduleResize();
  });

  function applyPreferences() {
    body.dataset.accessibilityMode = preferences.mode;
    body.classList.toggle('accessibility-underline', preferences.underline);
    body.classList.toggle('accessibility-readable', preferences.readable);
    for (const button of modeButtons) {
      button.setAttribute('aria-pressed', String(button.dataset.mode === preferences.mode));
    }
    for (const button of optionButtons) {
      button.setAttribute('aria-pressed', String(preferences[button.dataset.option]));
    }
    for (const button of sizeButtons) {
      const size = preferences.size + Number(button.dataset.size);
      button.setAttribute('aria-disabled', String(size < -1 || size > 3));
    }
    status.textContent = `Text size: ${100 + preferences.size * 15}%`;

    observer.disconnect();
    resizeText();
    if (preferences.size) observer.observe(body, { childList: true, subtree: true });

    try {
      localStorage.setItem(storageKey, JSON.stringify(preferences));
    } catch {
      // Preferences still apply to the current page.
    }
  }

  toggle.addEventListener('click', () => showPanel(panel.hidden));
  close.addEventListener('click', () => showPanel(false));
  tools.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !panel.hidden) {
      event.stopPropagation();
      showPanel(false);
    }
  });
  panel.addEventListener('click', event => {
    const button = event.target.closest('.accessibility-options button');
    if (!button || button.getAttribute('aria-disabled') === 'true') return;
    const { size, mode, option } = button.dataset;

    if (size) preferences.size += Number(size);
    else if (mode) preferences.mode = preferences.mode === mode ? '' : mode;
    else if (option) preferences[option] = !preferences[option];
    else if (button.hasAttribute('data-reset')) preferences = { ...defaults };

    applyPreferences();
  });

  window.addEventListener('resize', scheduleResize);
  applyPreferences();
})();
